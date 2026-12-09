import { createServer } from 'node:http';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve, basename } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { CodexConnection } from './codex.mjs';
import { loadProviders } from './provider.mjs';
import { openRepository, repositoryTools } from './repository.mjs';
import { SessionStore } from './session-store.mjs';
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
const workspace = join(dataRoot, 'workspace');
const sessions = new Map();
const deleting = new Set();
const MAX_SESSIONS = 12;
const IDLE_MS = 30 * 60_000;
const TURN_MS = 3 * 60_000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

let snapshot;
try {
  if (!binary) throw new Error('Set AGRIPPA_CODEX_BIN to the Agrippa-compatible Codex fork binary.');
  await access(binary);
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  snapshot = await openRepository(repository);
  await Promise.all(providers.map(loadCatalog));
} catch (error) {
  await rm(root, { recursive: true, force: true });
  throw error;
}

function choiceId(provider, model) {
  return `${provider.id}:${model}`;
}

async function prepareCodexHome(provider, model, configuredProviders = [provider], persistentHome) {
  const codexHome = persistentHome || await mkdtemp(join(root, 'session-'));
  await mkdir(codexHome, { recursive: true, mode: 0o700 });
  const modelProvider = provider.id;
  await writeFile(join(codexHome, 'config.toml'), `
model = ${JSON.stringify(model)}
model_provider = ${JSON.stringify(modelProvider)}
approval_policy = "never"
default_permissions = "agrippa-read"
web_search = "disabled"

[permissions.agrippa-read.filesystem]
":minimal" = "read"
${JSON.stringify(workspace)} = "read"

[shell_environment_policy]
inherit = "none"

[features]
shell_tool = false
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
    binary, cwd: workspace, codexHome, environment: provider.environment,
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
  const codexHome = await prepareCodexHome(provider, model, providers, join(store.dir(id), 'codex'));
  const environment = { ...provider.environment };
  for (const configured of providers) {
    for (const key of ['XAI_API_KEY', 'ANTHROPIC_API_KEY']) {
      if (configured.environment[key]) environment[key] = configured.environment[key];
    }
  }
  session.connection = new CodexConnection({
    binary, cwd: workspace, codexHome, environment,
    onEvent: (method, params) => handleEvent(session, method, params),
    onToolCall: ({ threadId, turnId, tool, arguments: args }) => {
      const run = session.run;
      if (!run || run.cancelled || session.threadId !== threadId || run.turnId !== turnId) {
        throw new Error('Repository tools require an active turn.');
      }
      if (++run.toolCalls > 40) throw new Error('This turn has reached the repository tool limit.');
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
  const instructions = 'Answer questions about the configured Git snapshot. Use the repository tools to list and read files and cite paths. Keep workspace actions read-only.';
  const result = session.threadId
    ? await session.connection.request('thread/resume', { threadId: session.threadId, cwd: workspace, modelProvider, model, developerInstructions: instructions, excludeTurns: true })
    : await session.connection.request('thread/start', { cwd: workspace, modelProvider, model, ephemeral: false,
      dynamicTools: repositoryTools, environments: [], developerInstructions: instructions });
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
  const turnId = params.turnId ?? params.turn?.id;
  if (run.turnId && run.turnId !== turnId) return;
  if (method === 'turn/started') {
    run.turnId = turnId;
    run.emit({ type: 'status', message: 'Reading and reasoning…' });
    void interrupt(session, run);
  } else if ((method === 'item/started' || method === 'item/completed') && params.item?.type === 'userMessage') {
    const pending = run.steers.get(params.item.clientId);
    if (pending && !pending.emitted) { pending.emitted = true; run.emit({ type: 'steer', itemId: params.item.clientId, text: pending.text }); }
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
    emit(event) {
      store.append(id, { requestId, event });
      if (!response.destroyed && !response.writableEnded) response.write(JSON.stringify(event) + '\n');
    },
    finish(status, message) {
      if (session.run !== run) return;
      clearTimeout(timeout);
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
    run.finish('failed', 'The agent timed out. Start a new chat to try again.');
    if (sessions.get(id) === session) sessions.delete(id);
    session.connection?.stop();
  }, TURN_MS);
  response.on('close', () => {
    if (session.run !== run) return;
    run.cancelled = true;
    void interrupt(session, run);
  });
  run.emit({ type: 'status', message: 'Starting Codex…' });
  void (async () => {
    try {
      if (!session.connection) await startSession(session, id);
      if (session.run !== run || run.cancelled) {
        run.finish('interrupted');
        return;
      }
      const result = await session.connection.request('turn/start', {
        threadId: session.threadId,
        model: choice.model,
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
    return json(response, 200, { repository: basename(repository), revision: snapshot.revision, defaultModelId, models });
  }
  if (request.method === 'GET' && request.url === '/api/agent/sessions') {
    const chats = store.list().map(chat => sessions.get(chat.id)?.run ? chat : store.recover(chat));
    return json(response, 200, { sessions: chats.map(({ id, title, updatedAt, modelId, homeModelId, effort }) => ({ id, title, updatedAt, modelId, homeModelId, effort })) });
  }
  const match = /^\/api\/agent\/sessions\/([^/]+)(?:\/(turns|interrupt|steer|settings))?$/.exec(request.url || '');
  if (!match || !uuid.test(match[1])) {
    return json(response, 404, { error: 'Unknown agent endpoint.' });
  }
  const [, id, operation] = match;
  if (deleting.has(id)) return json(response, 409, { error: 'This chat is being deleted.' });
  let session = sessions.get(id);
  if (request.method === 'GET' && !operation) {
    let metadata = store.get(id);
    if (!metadata) return json(response, 404, { error: 'Chat not found.' });
    if (!session?.run) metadata = store.recover(metadata);
    return json(response, 200, { ...metadata, events: store.events(id), running: !!session?.run });
  }
  if (request.method === 'DELETE' && !operation) {
    if (!store.get(id)) return json(response, 404, { error: 'Chat not found.' });
    if (session?.run || session?.pendingSteers) return json(response, 409, { error: 'Wait for the active run to finish before deleting this chat.' });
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
  if (typeof data?.requestId !== 'string' || !uuid.test(data.requestId)) return json(response, 400, { error: 'Invalid run identifier.' });
  session = sessions.get(id);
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
    if (sessions.size >= MAX_SESSIONS) return json(response, 429, { error: 'The local agent has reached its session limit.' });
    let metadata = store.get(id);
    if (metadata) {
      metadata = store.recover(metadata);
      if (!metadata.threadId) return json(response, 409, { error: 'This chat did not establish a resumable Codex thread. Its transcript is still available; start a new chat to continue.' });
      const home = choices.get(metadata.homeModelId);
      if (!home || !canRoute(home, choice)) return json(response, 409, { error: 'This saved chat cannot use that model with the current provider configuration.' });
      let pinned;
      try { pinned = await openRepository(repository, metadata.revision); }
      catch { return json(response, 409, { error: 'The repository revision for this chat is no longer available.' }); }
      session = { modelId: metadata.modelId, homeModelId: metadata.homeModelId, threadId: metadata.threadId, metadata, snapshot: pinned, run: null, touched: Date.now() };
    } else {
      if (data.followup) return json(response, 410, { error: 'This chat was not found.' });
      const now = new Date().toISOString();
      metadata = { id, title: data.prompt.trim().slice(0, 80), createdAt: now, updatedAt: now,
        modelId, homeModelId: modelId, effort: data.effort ?? null, revision: snapshot.revision, threadId: null, activeRunId: null };
      store.save(metadata);
      session = { modelId, homeModelId: modelId, metadata, snapshot, run: null, touched: Date.now() };
    }
    sessions.set(id, session);
  }
  const defaultEffort = choice.efforts.includes(choice.defaultEffort) ? choice.defaultEffort : null;
  session.metadata.activeRunId = data.requestId;
  session.metadata.effort = effort;
  session.metadata.updatedAt = new Date().toISOString();
  store.save(session.metadata);
  store.append(id, { requestId: data.requestId, prompt: data.prompt.trim(), modelId, effort: effort ?? defaultEffort });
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
