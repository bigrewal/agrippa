import { createServer } from 'node:http';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { CodexConnection } from './codex.mjs';
import { loadProviders } from './provider.mjs';
import { openRepository, repositoryTools } from './repository.mjs';
import { SessionStore } from './session-store.mjs';
import { applyWorkspaceDiff, createCodingWorkspace, diffVersion, repositoryRoot, workspaceDiff } from './coding-workspace.mjs';
import { createIssue, jiraConfig, jiraDraftTool, JiraDrafts } from './jira.mjs';
const env = process.env;
const repository = resolve(env.AGRIPPA_REPO_DIR || '.');
const binary = env.AGRIPPA_CODEX_BIN;
const port = Number(env.AGRIPPA_AGENT_PORT || 8781);
const providers = await loadProviders(env);
const choices = new Map();
const defaultModelId = choiceId(providers[0], providers[0].model);
const root = await mkdtemp(join(tmpdir(), 'agrippa-'));
const dataRoot = resolve(env.AGRIPPA_DATA_DIR || join(homedir(), '.agrippa', 'web', createHash('sha256').update(repository).digest('hex').slice(0, 20)));
const store = new SessionStore(join(dataRoot, 'chats'));
const jira = jiraConfig(env);
const jiraDrafts = new JiraDrafts(store, { projectKey: env.AGRIPPA_JIRA_PROJECT, issueType: env.AGRIPPA_JIRA_ISSUE_TYPE });
const workspace = join(dataRoot, 'workspace');
const sessions = new Map();
const deleting = new Set();
const creating = new Set();
const applying = new Set();
const editing = new Set();
const jiraBusy = new Set();
const MAX_SESSIONS = 12;
const IDLE_MS = 30 * 60_000;
const TURN_MS = 3 * 60_000;
const CODING_TURN_MS = 15 * 60_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

let snapshot;
try {
  if (!binary) throw new Error('Set AGRIPPA_CODEX_BIN to the Agrippa-compatible Codex fork binary.');
  await access(binary);
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  snapshot = await openRepository(repository);
  for (const chat of store.list()) for (const draft of jiraDrafts.list(chat.id)) {
    if (draft.state === 'creating') jiraDrafts.transition(draft, { state: 'uncertain', error: 'The gateway stopped before Jira confirmed the result. Check Jira before trying again.' });
  }
  await Promise.all(providers.map(loadCatalog));
} catch (error) {
  await rm(root, { recursive: true, force: true });
  throw error;
}

function choiceId(provider, model) {
  return `${provider.id}:${model}`;
}

function withoutJiraEnvironment(environment) {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => !key.startsWith('AGRIPPA_JIRA_')));
}

async function prepareCodexHome(provider, model, configuredProviders = [provider], persistentHome, coding = false, cwd) {
  const codexHome = persistentHome || await mkdtemp(join(root, 'session-'));
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  const modelProvider = provider.id;
  const toolRoots = process.platform === 'darwin' ? ['/Library/Developer/CommandLineTools', '/opt/homebrew', '/usr/local'].filter(existsSync).map(path => `${JSON.stringify(path)} = "read"`).join('\n') : '';
  const permissions = coding ? `default_permissions = "agrippa-code"\n[permissions.agrippa-code.filesystem]\n":minimal" = "read"\n":workspace_roots" = "write"\n${toolRoots}` : `default_permissions = "agrippa-read"\n[permissions.agrippa-read.filesystem]\n":minimal" = "read"\n${JSON.stringify(workspace)} = "read"`;
  await writeFile(join(codexHome, 'config.toml'), `
model = ${JSON.stringify(model)}
model_provider = ${JSON.stringify(modelProvider)}
approval_policy = "on-request"
web_search = "disabled"

${permissions}

[shell_environment_policy]
inherit = "none"
${coding ? `\n[shell_environment_policy.set]\nTMPDIR = ${JSON.stringify(join(cwd, `.agrippa-tmp-${basename(dirname(cwd))}`))}\n` : ''}

[features]
default_mode_request_user_input = true
shell_tool = ${coding}
view_image = false
multi_agent_v2 = false
apps = false
plugins = false
goals = false

[agents]
enabled = false

[analytics]
enabled = false

${configuredProviders.map(item => item.overrides).filter(Boolean).join('\n')}
`);
  return codexHome;
}

async function loadCatalog(provider) {
  const codexHome = await prepareCodexHome(provider, provider.model);
  const connection = new CodexConnection({
    binary, cwd: workspace, codexHome, environment: withoutJiraEnvironment(provider.environment),
    onEvent() {},
    onClose: () => { void rm(codexHome, { recursive: true, force: true }).catch(console.error); },
  });
  const items = [];
  try {
    await connection.initialize();
    let cursor;
    do {
      const page = await connection.request('model/list', { modelProvider: provider.id, cursor, limit: 100 });
      items.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    for (const item of items) {
      choices.set(choiceId(provider, item.model), {
        provider, model: item.model, label: item.displayName,
        efforts: item.supportedReasoningEfforts.map(option => option.reasoningEffort),
        defaultEffort: item.defaultReasoningEffort,
      });
    }
  } finally {
    connection.stop();
  }
  const id = choiceId(provider, provider.model);
  if (!choices.has(id)) {
    // Keep explicitly configured models usable even if the fork has no effort metadata for them.
    choices.set(id, { provider, model: provider.model, label: provider.model, efforts: [], defaultEffort: null });
  }
}

async function startSession(session, id) {
  const { provider, model } = choices.get(session.homeModelId);
  const modelProvider = provider.id;
  const coding = session.metadata.mode === 'code';
  const cwd = coding ? join(store.dir(id), 'workspace') : workspace;
  if (coding && !session.metadata.baseline) {
    session.metadata.baseline = await createCodingWorkspace(session.metadata.repositoryPath, cwd, store.dir(id), session.metadata.revision, `.agrippa-tmp-${id}`);
    store.save(session.metadata);
  } else if (coding) {
    try { await access(join(cwd, '.git')); } catch { throw new Error('This coding workspace is missing. Its changes cannot be recovered automatically.'); }
  }
  const codexHome = await prepareCodexHome(provider, model, providers, join(store.dir(id), 'codex'), coding, cwd);
  const environment = withoutJiraEnvironment(provider.environment);
  for (const configured of providers) {
    for (const key of ['XAI_API_KEY', 'ANTHROPIC_API_KEY']) {
      if (configured.environment[key]) environment[key] = configured.environment[key];
    }
  }
  session.connection = new CodexConnection({
    binary, cwd, codexHome, environment,
    onEvent: (method, params) => handleEvent(session, method, params),
    onServerRequest: (rpcId, method, params) => handleServerRequest(session, rpcId, method, params),
    onToolCall: ({ threadId, turnId, tool, arguments: args }) => {
      const run = session.run;
      if (!run || run.cancelled || session.threadId !== threadId || run.turnId !== turnId) {
        throw new Error('Repository tools require an active turn.');
      }
      if (++run.toolCalls > 40) throw new Error('This turn has reached the repository tool limit.');
      if (tool === 'draft_jira_ticket') {
        const draft = jiraDrafts.create(id, run.requestId, args);
        run.emit({ type: 'jira_draft', draft });
        return `Ticket draft saved for user review (draft ${draft.id}). No Jira issue has been created. The user can review, edit and create it in Agrippa.`;
      }
      run.emit({ type: 'status', message: 'Inspecting the repository…' });
      return session.snapshot.call(tool, args);
    },
    onClose: () => {
      session.run?.finish('failed', 'Codex app server disconnected.');
      session.connection = null;
      if (!session.pendingSteers && sessions.get(id) === session) sessions.delete(id);
    },
  });
  await session.connection.initialize();
  const instructions = coding
    ? 'Work in the isolated repository workspace. Inspect files, implement the user’s request, and run appropriate checks. Do not commit, push, or modify the original repository. Explain your changes and test results.'
    : 'Answer questions about the configured Git snapshot. Use the repository tools to list and read files and cite paths. Keep workspace actions read-only.';
  const jiraInstructions = ' When the user asks to create or draft a Jira ticket, investigate relevant repository context when useful, then use draft_jira_ticket. It creates only a draft for user review, not a Jira issue. Never claim that an issue was created until the user creates it in Agrippa.';
  const result = session.threadId
    ? await session.connection.request('thread/resume', { threadId: session.threadId, cwd, modelProvider, model, approvalPolicy: 'on-request', developerInstructions: instructions + jiraInstructions, excludeTurns: true, ...(coding ? { environments: [{ environmentId: 'local', cwd }] } : {}) })
    : await session.connection.request('thread/start', { cwd, modelProvider, model, approvalPolicy: 'on-request', ephemeral: false,
      dynamicTools: coding ? [jiraDraftTool] : [...repositoryTools, jiraDraftTool],
      ...(coding ? { environments: [{ environmentId: 'local', cwd }] } : { environments: [] }), developerInstructions: instructions + jiraInstructions });
  if (result.modelProvider !== modelProvider || result.model !== model) {
    throw new Error('The Codex worker did not select the configured provider and model.');
  }
  session.threadId = result.thread.id;
  session.metadata.threadId = session.threadId;
  store.save(session.metadata);
}

function handleEvent(session, method, params) {
  const run = session.run;
  if (!run || params?.threadId !== session.threadId) return;
  if (method === 'serverRequest/resolved') {
    const pending = [...run.interactions.values()].find(item => item.rpcId === params.requestId);
    if (pending) { run.interactions.delete(pending.id); pending.resolve(undefined); run.emit({ type: 'interaction_resolved', interactionId: pending.id, outcome: 'expired' }); }
    return;
  }
  const turnId = params.turnId ?? params.turn?.id;
  if (run.turnId && run.turnId !== turnId) return;
  if (method === 'turn/started') {
    run.turnId = turnId;
    run.emit({ type: 'status', message: 'Reading and reasoning…' });
    void interrupt(session, run);
  } else if ((method === 'item/started' || method === 'item/completed') && params.item?.type === 'userMessage') {
    const pending = run.steers.get(params.item.clientId);
    if (pending && !pending.emitted) { pending.emitted = true; run.emit({ type: 'steer', itemId: params.item.clientId, text: pending.text }); }
  } else if ((method === 'item/started' || method === 'item/completed') && ['commandExecution', 'fileChange'].includes(params.item?.type)) {
    const item = params.item;
    const command = item.type === 'commandExecution';
    const output = command && typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput.slice(0, 65_536) : undefined;
    run.emit({ type: 'tool', itemId: item.id, tool: command ? 'command' : 'file_change',
      detail: command ? item.command : (item.changes ?? []).map(change => change.path).join(', '),
      status: method === 'item/started' ? 'running' : item.status === 'completed' && (!command || item.exitCode == null || item.exitCode === 0) ? 'completed' : 'failed',
      ...(command && item.exitCode != null ? { exitCode: item.exitCode } : {}),
      ...(output !== undefined ? { output } : {}) });
  } else if (method === 'item/commandExecution/outputDelta') {
    const used = run.outputBytes.get(params.itemId) ?? 0;
    const delta = params.delta.slice(0, Math.max(0, 65_536 - used));
    if (delta) { run.outputBytes.set(params.itemId, used + delta.length); run.emit({ type: 'tool_output', itemId: params.itemId, text: delta }); }
  } else if ((method === 'item/started' || method === 'item/completed') && params.item?.type === 'dynamicToolCall') {
    const item = params.item;
    const detail = item.tool === 'read_repository_file' ? item.arguments?.path : item.arguments?.prefix;
    run.emit({ type: 'tool', itemId: item.id, tool: item.tool,
      detail: typeof detail === 'string' ? detail : '',
      status: method === 'item/started' ? 'running' : item.success === true ? 'completed' : 'failed' });
  } else if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
    const kind = method === 'item/reasoning/summaryTextDelta' ? 'summary' : 'content';
    const index = kind === 'summary' ? params.summaryIndex : params.contentIndex;
    run.emit({ type: 'thinking_delta', itemId: params.itemId, kind, index, text: params.delta });
  } else if (method === 'item/completed' && params.item?.type === 'reasoning') {
    run.emit({ type: 'thinking_done', itemId: params.item.id,
      summary: params.item.summary ?? [], content: params.item.content ?? [] });
  } else if (method === 'item/agentMessage/delta') {
    run.emit({ type: 'delta', itemId: params.itemId, text: params.delta });
  } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
    run.emit({ type: 'message', itemId: params.item.id, text: params.item.text });
  } else if (method === 'turn/completed') {
    const detail = params.turn.error?.message;
    const message = detail?.includes('failed to load AWS credentials')
      ? 'AWS credentials are unavailable. Configure AWS access and restart the local agent API.'
      : detail;
    run.finish(params.turn.status, message);
  }
}

function handleServerRequest(session, rpcId, method, params) {
  const run = session.run;
  if (!run || run.cancelled || params?.threadId !== session.threadId || (run.turnId && params?.turnId !== run.turnId)) throw new Error('No matching active turn.');
  const kinds = { 'item/commandExecution/requestApproval': 'command', 'item/fileChange/requestApproval': 'file', 'item/tool/requestUserInput': 'question' };
  const kind = kinds[method];
  if (!kind) throw new Error('This request type is not supported by Agrippa.');
  if (run.interactions.size >= 10) throw new Error('Too many pending requests.');
  const id = randomUUID();
  const interaction = { id, kind, itemId: params.itemId,
    ...(kind === 'question' ? { questions: params.questions, isBlocking: params.isBlocking !== false } : {
      reason: params.reason, command: params.command, cwd: params.cwd, grantRoot: params.grantRoot,
      networkApprovalContext: params.networkApprovalContext, additionalPermissions: params.additionalPermissions,
      decisions: Array.isArray(params.availableDecisions) ? params.availableDecisions.filter(value => ['accept', 'decline', 'cancel'].includes(value)) : ['accept', 'decline', 'cancel'],
    }) };
  if (kind === 'question' && (!Array.isArray(params.questions) || !params.questions.length)) throw new Error('The question request is invalid.');
  return new Promise((resolve, reject) => {
    run.interactions.set(id, { id, rpcId, kind, interaction, resolve, reject });
    run.emit({ type: 'interaction', interaction });
  });
}

async function interrupt(session, run) {
  if (!run.cancelled || !run.turnId || run.interrupting || session.run !== run) return;
  run.interrupting = true;
  try {
    await session.connection.request('turn/interrupt', { threadId: session.threadId, turnId: run.turnId });
  } catch {
    if (session.run === run) {
      run.finish('failed', 'Could not stop the run. The agent process was closed.');
      session.connection.stop();
    }
  }
}

function streamTurn(response, id, session, prompt, requestId, effort, choice, modelId) {
  response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  const run = {
    requestId,
    toolCalls: 0,
    steers: new Map(),
    interactions: new Map(),
    outputBytes: new Map(),
    emit(event) {
      store.append(id, { requestId, event });
      if (!response.destroyed && !response.writableEnded) response.write(JSON.stringify(event) + '\n');
    },
    finish(status, message) {
      if (session.run !== run) return;
      clearTimeout(timeout);
      for (const pending of run.interactions.values()) {
        run.emit({ type: 'interaction_resolved', interactionId: pending.id, outcome: 'expired' });
        pending.reject(new Error('The turn has ended.'));
      }
      run.interactions.clear();
      run.emit({ type: 'done', status, message });
      session.metadata.activeRunId = null;
      session.metadata.updatedAt = new Date().toISOString();
      store.save(session.metadata);
      response.end();
      session.run = null;
      session.touched = Date.now();
    },
  };
  session.run = run;
  const timeout = setTimeout(() => {
    run.finish('failed', 'The agent timed out. You can continue this chat.');
    if (sessions.get(id) === session) sessions.delete(id);
    session.connection?.stop();
  }, session.metadata.mode === 'code' ? CODING_TURN_MS : TURN_MS);
  run.emit({ type: 'status', message: 'Starting Codex…' });
  void (async () => {
    try {
      if (!session.connection) {
        if (session.metadata.mode === 'code' && !session.metadata.baseline) run.emit({ type: 'status', message: 'Preparing the isolated workspace…' });
        await startSession(session, id);
      }
      if (session.run !== run || run.cancelled) {
        run.finish('interrupted');
        return;
      }
      const result = await session.connection.request('turn/start', {
        threadId: session.threadId,
        model: choice.model,
        ...(session.metadata.mode === 'code'
          ? { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }
          : { approvalPolicy: 'on-request', permissions: session.metadata.mode === 'code' ? 'agrippa-code' : 'agrippa-read' }),
        ...(effort ? { effort } : {}),
        input: [{ type: 'text', text: prompt, text_elements: [] }],
      });
      session.modelId = modelId;
      session.metadata.modelId = modelId;
      store.save(session.metadata);
      run.turnId = result.turn.id;
      await interrupt(session, run);
    } catch (error) {
      run.finish('failed', error.message);
      if (sessions.get(id) === session) sessions.delete(id);
      session.connection?.stop();
    }
  })();
}

// Codex's current cross-provider router exposes its bundled native catalogs as
// additional routes; Bedrock can only be selected when it is the home provider.
const nativeRoutes = new Map([
  ['direct-xai', new Set(['grok-4.7'])],
  ['direct-anthropic', new Set(['claude-sonnet-5.5', 'claude-opus-5.5'])],
]);
function canRoute(home, target) {
  if (home.provider === target.provider) return true;
  if (!nativeRoutes.get(target.provider.id)?.has(target.model)) return false;
  // A home native provider claims its own slugs before considering other routes.
  return !nativeRoutes.get(home.provider.id)?.has(target.model);
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  response.end(JSON.stringify(value));
}

async function body(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] || '')) return null;
  request.setEncoding('utf8');
  let text = '';
  // Drain the request after reaching the limit so the connection remains usable.
  let oversized = false;
  for await (const chunk of request) {
    if (!oversized) text += chunk;
    oversized ||= Buffer.byteLength(text) > 40_000;
  }
  try { return oversized ? null : JSON.parse(text); } catch { return null; }
}

const server = createServer(async (request, response) => {
  const host = request.headers.host || '';
  const origin = request.headers.origin;
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)
    || (origin && origin !== `http://${host}`)
    || request.headers['sec-fetch-site'] === 'cross-site') {
    return json(response, 403, { error: 'The local agent API accepts only same-origin requests.' });
  }
  if (request.method === 'GET' && request.url === '/api/agent/status') {
    const models = providers.flatMap(enabledProvider => [...choices.entries()]
      .filter(([, choice]) => choice.provider === enabledProvider)
      .map(([id, { provider, ...choice }]) => ({ id, ...choice, provider: provider.label,
        switchableFrom: [...choices.entries()].filter(([, home]) => canRoute(home, { provider, ...choice })).map(([homeId]) => homeId) })));
    return json(response, 200, { repository: basename(repository), repositoryPath: repository, revision: snapshot.revision, defaultModelId, models });
  }
  if (request.method === 'GET' && request.url === '/api/agent/sessions') {
    const chats = store.list().map(chat => sessions.get(chat.id)?.run ? chat : store.recover(chat));
    return json(response, 200, { sessions: chats.map(({ id, title, updatedAt, modelId, homeModelId, effort, mode, repositoryPath }) => ({ id, title, updatedAt, modelId, homeModelId, effort, mode: mode || 'ask', repositoryPath })) });
  }
  if (request.method === 'GET' && request.url === '/api/agent/jira') {
    const drafts = store.list().flatMap(chat => jiraDrafts.list(chat.id).map(draft => ({ ...draft, chatTitle: chat.title })));
    return json(response, 200, { configured: !!jira, site: jira?.base ?? null, drafts: drafts.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) });
  }
  const jiraMatch = /^\/api\/agent\/jira\/drafts\/([^/]+)\/([^/]+)(?:\/(create|resolve))?$/.exec(request.url || '');
  if (jiraMatch) {
    const [, chatId, draftId, action] = jiraMatch;
    if (!uuid.test(chatId) || !uuid.test(draftId) || !store.get(chatId)) return json(response, 404, { error: 'Draft not found.' });
    if (jiraBusy.has(chatId) || deleting.has(chatId) || editing.has(chatId)) return json(response, 409, { error: 'This chat is busy. Please try again.' });
    if ((request.method === 'PATCH' && !action) || (request.method === 'POST' && (action === 'create' || action === 'resolve'))) {
      const data = await body(request);
      if (jiraBusy.has(chatId) || deleting.has(chatId) || editing.has(chatId) || sessions.get(chatId)?.run) return json(response, 409, { error: 'Wait for the active run to finish before reviewing this ticket.' });
      jiraBusy.add(chatId);
      try {
        const draft = jiraDrafts.get(chatId, draftId);
        if (!draft) return json(response, 404, { error: 'Draft not found.' });
        if (request.method === 'PATCH') return json(response, 200, { draft: jiraDrafts.update(chatId, draftId, data, data?.version) });
        if (action === 'resolve') {
          if (draft.state !== 'uncertain' || data?.version !== draft.version) return json(response, 409, { error: 'This draft no longer needs reconciliation.' });
          if (data.resolution === 'not-created') return json(response, 200, { draft: jiraDrafts.transition(draft, { state: 'draft', error: null }) });
          if (data.resolution === 'created' && jira && typeof data.issueKey === 'string' && /^[A-Z][A-Z0-9_]*-\d+$/i.test(data.issueKey) && data.issueKey.toUpperCase().startsWith(`${draft.projectKey}-`)) {
            const key = data.issueKey.toUpperCase();
            return json(response, 200, { draft: jiraDrafts.transition(draft, { state: 'created', issue: { key, url: `${jira.base}/browse/${encodeURIComponent(key)}` }, error: null }) });
          }
          return json(response, 400, { error: 'Enter a valid issue key in the draft’s Jira project.' });
        }
        if (draft.state !== 'draft') return json(response, 409, { error: 'This draft has already been submitted or needs reconciliation.' });
        if (data?.version !== draft.version) return json(response, 409, { error: 'The draft changed since it was reviewed. Review it again.' });
        if (!jira) return json(response, 409, { error: 'Jira is not configured on the gateway.' });
        if (!draft.projectKey) return json(response, 400, { error: 'Enter a Jira project key before creating the ticket.' });
        const creatingDraft = jiraDrafts.transition(draft, { state: 'creating', error: null });
        let issue;
        try {
          issue = await createIssue(jira, creatingDraft);
        } catch (error) {
          const state = error.uncertain ? 'uncertain' : 'draft';
          const updated = jiraDrafts.transition(creatingDraft, { state, error: error.message });
          return json(response, error.uncertain ? 502 : 400, { error: error.message, draft: updated });
        }
        try { return json(response, 200, { draft: jiraDrafts.transition(creatingDraft, { state: 'created', issue, createdIssueAt: new Date().toISOString() }) }); }
        catch { return json(response, 500, { error: 'Jira created the ticket but Agrippa could not save the result. Check Jira before trying again.' }); }
      } catch (error) { return json(response, 400, { error: error.message }); }
      finally { jiraBusy.delete(chatId); }
    }
    return json(response, 404, { error: 'Unknown Jira endpoint.' });
  }
  if (request.method === 'POST' && request.url === '/api/agent/repositories/validate') {
    const data = await body(request);
    try {
      const path = await repositoryRoot(data?.path);
      await openRepository(path);
      return json(response, 200, { path });
    } catch (error) { return json(response, 400, { error: error.message }); }
  }
  const match = /^\/api\/agent\/sessions\/([^/]+)(?:\/(turns|interrupt|steer|settings|diff|patch|apply|respond))?$/.exec(request.url || '');
  if (!match || !uuid.test(match[1])) {
    return json(response, 404, { error: 'Unknown agent endpoint.' });
  }
  const [, id, operation] = match;
  if (deleting.has(id)) return json(response, 409, { error: 'This chat is being deleted.' });
  if (applying.has(id)) return json(response, 409, { error: 'Changes are being applied. Please wait.' });
  if (editing.has(id)) return json(response, 409, { error: 'This chat is being edited. Please wait.' });
  let session = sessions.get(id);
  if (request.method === 'GET' && (operation === 'diff' || operation === 'patch')) {
    const metadata = store.get(id);
    if (!metadata) return json(response, 404, { error: 'Chat not found.' });
    if (metadata.mode !== 'code' || !metadata.baseline) return json(response, 409, { error: 'This chat has no coding workspace yet.' });
    try {
      const diff = await workspaceDiff(join(store.dir(id), 'workspace'), metadata.baseline);
      if (operation === 'diff') return json(response, 200, { diff, version: diffVersion(diff) });
      response.writeHead(200, { 'Content-Type': 'text/x-diff; charset=utf-8', 'Content-Disposition': 'attachment; filename="agrippa-changes.patch"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return response.end(diff);
    } catch (error) { return json(response, 500, { error: error.message }); }
  }
  if (request.method === 'GET' && !operation) {
    let metadata = store.get(id);
    if (!metadata) return json(response, 404, { error: 'Chat not found.' });
    if (!session?.run) metadata = store.recover(metadata);
    return json(response, 200, { ...metadata, events: store.events(id), running: !!session?.run });
  }
  if (request.method === 'DELETE' && !operation) {
    if (!store.get(id)) return json(response, 404, { error: 'Chat not found.' });
    if (session?.run || session?.pendingSteers || jiraBusy.has(id)) return json(response, 409, { error: 'Wait for the active operation to finish before deleting this chat.' });
    deleting.add(id);
    try {
      sessions.delete(id);
      if (session?.connection) await session.connection.stopAndWait();
      store.delete(id);
      return response.writeHead(204).end();
    } catch (error) {
      console.error('Could not delete chat:', error.message);
      return json(response, 500, { error: 'Could not delete this chat. Please try again.' });
    } finally { deleting.delete(id); }
  }
  if (request.method === 'PATCH' && !operation) {
    const data = await body(request);
    if (deleting.has(id)) return json(response, 409, { error: 'This chat is being deleted.' });
    if (typeof data?.title !== 'string' || !data.title.trim() || data.title.trim().length > 120) return json(response, 400, { error: 'Enter a chat name of 1 to 120 characters.' });
    const metadata = store.get(id);
    if (!metadata) return json(response, 404, { error: 'Chat not found.' });
    metadata.title = data.title.trim();
    store.save(metadata);
    if (session) session.metadata = metadata;
    return json(response, 200, { title: metadata.title });
  }
  if (request.method === 'PATCH' && operation === 'settings') {
    const data = await body(request);
    if (deleting.has(id)) return json(response, 409, { error: 'This chat is being deleted.' });
    session = sessions.get(id);
    if (session?.run) return json(response, 409, { error: 'Wait until the current run finishes.' });
    const metadata = store.get(id);
    if (!metadata) return json(response, 404, { error: 'Chat not found.' });
    const choice = choices.get(data?.modelId);
    const home = choices.get(metadata.homeModelId);
    if (!choice || !home || !canRoute(home, choice)) return json(response, 400, { error: 'This model is not available in this chat.' });
    if (data.effort !== null && !choice.efforts.includes(data.effort)) return json(response, 400, { error: 'This model does not support the selected reasoning effort.' });
    metadata.modelId = data.modelId;
    metadata.effort = data.effort;
    store.save(metadata);
    if (session) { session.modelId = data.modelId; session.metadata = metadata; }
    return json(response, 200, { ok: true });
  }
  if (request.method !== 'POST' || !operation) {
    return json(response, 404, { error: 'Unknown agent endpoint.' });
  }
  let data;
  try { data = await body(request); } catch { return; }
  if (deleting.has(id)) return json(response, 409, { error: 'This chat is being deleted.' });
  if (applying.has(id)) return json(response, 409, { error: 'Changes are being applied. Please wait.' });
  if (editing.has(id)) return json(response, 409, { error: 'This chat is being edited. Please wait.' });
  if (jiraBusy.has(id)) return json(response, 409, { error: 'A Jira operation is in progress. Please wait.' });
  if (operation === 'apply') {
    const metadata = store.get(id);
    if (!metadata) return json(response, 404, { error: 'Chat not found.' });
    if (metadata.mode !== 'code' || !metadata.baseline) return json(response, 409, { error: 'This chat has no coding workspace yet.' });
    if (sessions.get(id)?.run || sessions.get(id)?.pendingSteers || creating.has(id)) return json(response, 409, { error: 'Wait for the current run to finish before applying changes.' });
    if (typeof data?.version !== 'string' || !/^[0-9a-f]{64}$/.test(data.version)) return json(response, 400, { error: 'Review the changes before applying them.' });
    applying.add(id);
    try {
      metadata.baseline = await applyWorkspaceDiff(metadata.repositoryPath, join(store.dir(id), 'workspace'), metadata.baseline, data.version);
      store.save(metadata);
      if (session) session.metadata = metadata;
      return json(response, 200, { ok: true });
    } catch (error) { return json(response, 409, { error: error.message }); }
    finally { applying.delete(id); }
  }
  if (typeof data?.requestId !== 'string' || !uuid.test(data.requestId)) return json(response, 400, { error: 'Invalid run identifier.' });
  session = sessions.get(id);
  if (operation === 'respond') {
    const run = session?.run;
    const pending = run?.interactions.get(data.interactionId);
    if (!run || run.requestId !== data.requestId || run.cancelled || !pending) return json(response, 409, { error: 'This request is no longer active.' });
    let result, summary;
    if (pending.kind === 'question') {
      if (!data.answers || typeof data.answers !== 'object' || Array.isArray(data.answers)) return json(response, 400, { error: 'Provide answers to the questions.' });
      const answers = Object.create(null);
      summary = [];
      for (const question of pending.interaction.questions) {
        const answer = Object.hasOwn(data.answers, question.id) ? data.answers[question.id] : undefined;
        if (answer === undefined) continue;
        if (typeof answer !== 'string' || !answer.trim() || answer.length > 8000) return json(response, 400, { error: 'An answer is invalid.' });
        answers[question.id] = { answers: [answer.trim()] };
        summary.push({ question: question.question, answer: question.isSecret ? 'Hidden' : answer.trim() });
      }
      if (Object.keys(data.answers).some(key => !pending.interaction.questions.some(q => q.id === key))) return json(response, 400, { error: 'Unknown question.' });
      result = { answers };
    } else {
      if (!pending.interaction.decisions.includes(data.decision)) return json(response, 400, { error: 'That decision is not available.' });
      result = { decision: data.decision };
    }
    run.interactions.delete(pending.id);
    run.emit({ type: 'interaction_resolved', interactionId: pending.id, outcome: pending.kind === 'question' ? 'answered' : data.decision, ...(summary ? { summary } : {}) });
    pending.resolve(result);
    return json(response, 200, { ok: true });
  }
  if (operation === 'interrupt') {
    if (session?.run?.requestId !== data.requestId) return json(response, 404, { error: 'The run is no longer active.' });
    session.run.cancelled = true;
    void interrupt(session, session.run);
    return json(response, 202, { status: 'interrupting' });
  }
  if (operation === 'steer') {
    const run = session?.run;
    if (!run || run.requestId !== data.requestId || run.cancelled) return json(response, 409, { error: 'The run is no longer active. Send this as a new message.' });
    if (!run.turnId || !session.threadId) return json(response, 409, { error: 'The agent is still starting. Try again in a moment.' });
    if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 8_000 || typeof data.messageId !== 'string' || !uuid.test(data.messageId)) return json(response, 400, { error: 'Enter a guidance message of 1 to 8,000 characters.' });
    if (run.steers.has(data.messageId)) return json(response, 409, { error: 'This guidance was already submitted.' });
    const entry = { text: data.prompt.trim(), emitted: false };
    run.steers.set(data.messageId, entry);
    session.pendingSteers = (session.pendingSteers ?? 0) + 1;
    try {
      await session.connection.request('turn/steer', { threadId: session.threadId, expectedTurnId: run.turnId,
        clientUserMessageId: data.messageId, input: [{ type: 'text', text: entry.text, text_elements: [] }] });
      if (!entry.emitted) { entry.emitted = true; run.emit({ type: 'steer', itemId: data.messageId, text: entry.text }); }
      return json(response, 202, { status: 'accepted' });
    } catch {
      if (!entry.emitted) run.steers.delete(data.messageId);
      return json(response, 409, { error: 'The agent could not accept guidance. The run may have finished; send it as a new message.' });
    } finally {
      session.pendingSteers--;
      if (!session.pendingSteers && !session.connection && !session.run && sessions.get(id) === session) sessions.delete(id);
    }
  }
  if (typeof data.prompt !== 'string' || !data.prompt.trim() || data.prompt.length > 8_000) {
    return json(response, 400, { error: 'Enter a prompt of 1 to 8,000 characters.' });
  }
  if (session?.run || session?.pendingSteers) return json(response, 409, { error: 'This session already has an active turn.' });
  if (data.editOf !== undefined && (typeof data.editOf !== 'string' || !uuid.test(data.editOf) || !store.get(id))) return json(response, 400, { error: 'This message cannot be edited.' });
  const modelId = data.modelId ?? session?.modelId ?? defaultModelId;
  const choice = choices.get(modelId);
  if (!choice) return json(response, 400, { error: 'Choose a model enabled on the local gateway.' });
  if (session && !canRoute(choices.get(session.homeModelId), choice)) {
    return json(response, 409, { error: 'This model cannot be selected in this chat. Start a new chat to use it.' });
  }
  const effort = data.effort ?? null;
  if (effort !== null && !choice.efforts.includes(effort)) {
    return json(response, 400, { error: 'This model does not support the selected reasoning effort.' });
  }
  if (!session) {
    if (creating.has(id)) return json(response, 409, { error: 'This chat is already starting.' });
    creating.add(id);
    try {
    if (sessions.size >= MAX_SESSIONS) return json(response, 429, { error: 'The local agent has reached its session limit.' });
    let metadata = store.get(id);
    if (metadata) {
      metadata = store.recover(metadata);
      if (!metadata.threadId) return json(response, 409, { error: 'This chat did not establish a resumable Codex thread. Its transcript is still available; start a new chat to continue.' });
      const home = choices.get(metadata.homeModelId);
      if (!home || !canRoute(home, choice)) return json(response, 409, { error: 'This saved chat cannot use that model with the current provider configuration.' });
      let pinned;
      try { if (metadata.mode !== 'code') pinned = await openRepository(repository, metadata.revision); }
      catch { return json(response, 409, { error: 'The repository revision for this chat is no longer available.' }); }
      session = { modelId: metadata.modelId, homeModelId: metadata.homeModelId, threadId: metadata.threadId, metadata, snapshot: pinned, run: null, touched: Date.now() };
    } else {
      if (data.followup) return json(response, 410, { error: 'This chat was not found.' });
      const mode = data.mode ?? 'ask';
      if (mode !== 'ask' && mode !== 'code') return json(response, 400, { error: 'Choose Ask or Code mode.' });
      let selectedRepository = repository;
      let revision = snapshot.revision;
      if (mode === 'code') {
        try {
          selectedRepository = await repositoryRoot(data.repositoryPath || repository);
          revision = (await openRepository(selectedRepository)).revision;
        } catch (error) { return json(response, 400, { error: error.message }); }
      }
      const now = new Date().toISOString();
      metadata = { id, title: data.prompt.trim().slice(0, 80), createdAt: now, updatedAt: now,
        modelId, homeModelId: modelId, effort: data.effort ?? null, mode, repositoryPath: selectedRepository, revision, threadId: null, activeRunId: null };
      store.save(metadata);
      session = { modelId, homeModelId: modelId, metadata, snapshot, run: null, touched: Date.now() };
    }
    sessions.set(id, session);
    } finally { creating.delete(id); }
  }
  const defaultEffort = choice.efforts.includes(choice.defaultEffort) ? choice.defaultEffort : null;
  if (data.editOf) {
    editing.add(id);
    try {
      const events = store.events(id);
      const latest = events.findLast(record => record.prompt !== undefined);
      if (!latest || latest.requestId !== data.editOf || !events.some(record => record.requestId === data.editOf && record.event?.type === 'done' && record.event.status === 'completed')) throw new Error('Only the latest successfully completed turn can be edited.');
      if (events.some(record => record.requestId === data.requestId)) throw new Error('This request was already submitted.');
      if (events.some(record => record.requestId === data.editOf && record.event?.type === 'steer')) throw new Error('This turn contains guidance and cannot be edited yet.');
      if (!session.connection) await startSession(session, id);
      const history = await session.connection.request('thread/read', { threadId: session.threadId, includeTurns: true });
      const lastTurn = history.thread?.turns?.at(-1);
      if (!lastTurn?.id || lastTurn.status === 'inProgress') throw new Error('Codex could not identify the completed turn to edit.');
      const priorInput = lastTurn.items?.find(item => item.type === 'userMessage')?.content?.filter(part => part.type === 'text').map(part => part.text).join('');
      if (priorInput !== latest.prompt) throw new Error('The saved message does not match the latest Codex turn. Its history has been left unchanged.');
      const fork = await session.connection.request('thread/fork', { threadId: session.threadId, beforeTurnId: lastTurn.id, excludeTurns: true });
      if (!fork.thread?.id || fork.thread.id === session.threadId) throw new Error('Codex could not fork this conversation.');
      // A prompt record becomes visible only after the atomic metadata update.
      store.append(id, { requestId: data.requestId, editTransaction: data.requestId, prompt: data.prompt.trim(), modelId, effort: effort ?? defaultEffort });
      const title = events.filter(record => record.prompt !== undefined).length === 1 && session.metadata.title === latest.prompt.slice(0, 80)
        ? data.prompt.trim().slice(0, 80) : session.metadata.title;
      const metadata = { ...session.metadata, title, threadId: fork.thread.id, activeRunId: data.requestId, effort, updatedAt: new Date().toISOString(), edits: [...(session.metadata.edits ?? []), { previousRequestId: data.editOf, requestId: data.requestId }] };
      store.save(metadata);
      session.metadata = metadata;
      session.threadId = fork.thread.id;
    } catch (error) {
      return json(response, 409, { error: error.message || 'Could not edit this message.' });
    } finally { editing.delete(id); }
  } else {
    session.metadata.activeRunId = data.requestId;
    session.metadata.effort = effort;
    session.metadata.updatedAt = new Date().toISOString();
    store.save(session.metadata);
    store.append(id, { requestId: data.requestId, prompt: data.prompt.trim(), modelId, effort: effort ?? defaultEffort });
  }
  streamTurn(response, id, session, data.prompt.trim(), data.requestId, effort ?? defaultEffort, choice, modelId);
});

setInterval(() => {
  for (const [id, session] of sessions) {
    if (session.run || Date.now() - session.touched < IDLE_MS) continue;
    sessions.delete(id);
    session.connection?.stop();
  }
}, 60_000).unref();

server.listen(port, '127.0.0.1', () => console.log(`Agrippa agent API on http://127.0.0.1:${server.address().port}`));
async function shutdown() {
  server.close();
  for (const session of sessions.values()) session.connection?.stop();
  await rm(root, { recursive: true, force: true });
  process.exit(0);
}
server.once('error', async error => {
  console.error(error.message);
  process.exitCode = 1;
  await rm(root, { recursive: true, force: true });
});
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
