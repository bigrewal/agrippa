import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBedrockFixture } from './bedrock-fixture.mjs';
import { openRepository } from '../repository.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the Agrippa-compatible Codex fork binary.');
const repository = await mkdtemp(join(tmpdir(), 'agrippa-smoke-'));
const dataDir = await mkdtemp(join(tmpdir(), 'agrippa-smoke-data-'));
const fixture = createBedrockFixture().listen(0, '127.0.0.1');
await once(fixture, 'listening');
let gateway;
try {
  await writeFile(join(repository, 'README.md'), 'AGRIPPA_FIXTURE_MARKER\n');
  const git = (...args) => execFileSync('git', args, { cwd: repository });
  git('init', '-q');
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture');

  await writeFile(join(repository, 'README.md'), 'Uncommitted changes must stay local.\n');
  const snapshot = await openRepository(repository);
  assert.equal(await snapshot.call('list_repository_files', {}), 'README.md');
  assert.equal(await snapshot.call('read_repository_file', { path: 'README.md' }), 'AGRIPPA_FIXTURE_MARKER\n');
  await assert.rejects(snapshot.call('read_repository_file', { path: '../README.md' }), /not a tracked/);

  const startGateway = () => spawn(process.execPath, ['server/local.mjs'], {
    env: {
      ...process.env,
      AGRIPPA_REPO_DIR: repository,
      AGRIPPA_DATA_DIR: dataDir,
      AGRIPPA_AGENT_PORT: '0',
      AGRIPPA_ENABLE_MULTI_AGENT: '1',
      AGRIPPA_MODEL_PROVIDER: 'bedrock',
      AGRIPPA_MODEL: 'global.xai.grok-4.7',
      AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`,
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: 'fixture-key',
      AWS_SECRET_ACCESS_KEY: 'fixture-secret',
      AWS_SESSION_TOKEN: '',
      AWS_BEARER_TOKEN_BEDROCK: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  gateway = startGateway();
  const [startup] = await once(gateway.stdout, 'data');
  let origin = startup.toString().trim().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const session = randomUUID();
  const catalog = await (await fetch(`${origin}/api/agent/status`)).json();
  const model = catalog.models.find(choice => choice.id === catalog.defaultModelId);
  assert(model.efforts.includes('low'));
  const validate = path => fetch(`${origin}/api/agent/repositories/validate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
  assert.equal((await validate('relative/path')).status, 400);
  assert.equal((await validate(repository)).status, 200);
  const sentEfforts = new Map();
  fixture.on('fixtureReasoningEffort', (prompt, effort) => sentEfforts.set(prompt, effort));

  function post(operation, data) {
    return fetch(`${origin}/api/agent/sessions/${session}/${operation}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
      signal: AbortSignal.timeout(25_000),
    });
  }
  async function turn(prompt, followup = false, requestId = randomUUID(), effort) {
    const response = await post('turns', { requestId, prompt, followup, modelId: model.id, effort });
    assert.equal(response.status, 200);
    return (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  }

  const first = await turn('Please read the README.', false, randomUUID(), 'low');
  assert.equal(sentEfforts.get('Please read the README.'), 'low');
  assert(first.some(event => event.type === 'delta' && event.text.includes('AGRIPPA_FIXTURE_MARKER')), JSON.stringify(first));
  const startedTool = first.find(event => event.type === 'tool' && event.status === 'running');
  assert(startedTool, JSON.stringify(first));
  assert.equal(startedTool.tool, 'read_repository_file');
  assert.equal(startedTool.detail, 'README.md');
  assert(first.some(event => event.type === 'tool' && event.itemId === startedTool.itemId && event.status === 'completed'), JSON.stringify(first));
  assert.equal(first.at(-1).status, 'completed');

  const jiraEvents = await turn('Run the jira ticket fixture.', true);
  const proposed = jiraEvents.find(event => event.type === 'jira_draft')?.draft;
  assert(proposed, JSON.stringify(jiraEvents));
  assert.equal(proposed.summary, 'Investigate fixture');
  const jiraState = await (await fetch(`${origin}/api/agent/jira`)).json();
  assert.equal(jiraState.configured, false);
  assert(jiraState.drafts.some(draft => draft.id === proposed.id));
  const jiraUrl = `${origin}/api/agent/jira/drafts/${session}/${proposed.id}`;
  assert.equal((await fetch(`${jiraUrl}/create`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({version:proposed.version}) })).status, 409);
  const updateDraft = (version, summary) => fetch(jiraUrl, { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ ...proposed, version, summary }) });
  assert.equal((await updateDraft('stale', 'Revised ticket')).status, 400);
  const savedDraft = await (await updateDraft(proposed.version, 'Revised ticket')).json();
  assert.equal(savedDraft.draft.summary, 'Revised ticket');

  const questionRequestId = randomUUID();
  const questionResponse = await post('turns', { requestId: questionRequestId, prompt: 'Run the interactive question fixture.', followup: true, modelId: model.id });
  const questionReader = questionResponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let questionStream = '';
  while (!questionStream.includes('"type":"interaction"')) {
    const chunk = await questionReader.read();
    assert(!chunk.done, `No Codex question request: ${questionStream}`);
    questionStream += chunk.value;
  }
  const questionEvent = questionStream.split('\n').filter(Boolean).map(JSON.parse).find(event => event.type === 'interaction');
  assert.equal(questionEvent.interaction.questions[0].question, 'Which style?');
  assert.equal((await post('respond', { requestId: questionRequestId, interactionId: questionEvent.interaction.id, answers: { style: 'Minimal' } })).status, 200);
  while (true) { const chunk = await questionReader.read(); if (chunk.done) break; questionStream += chunk.value; }
  assert(questionStream.includes('"outcome":"answered"'));
  const editId = randomUUID();
  let editInput;
  const captureEditInput = input => { editInput ??= input; };
  fixture.on('fixtureModelInput', captureEditInput);
  const editedResponse = await post('turns', { requestId: editId, editOf: questionRequestId, prompt: 'Please read the README after editing.', followup: true, modelId: model.id });
  assert.equal(editedResponse.status, 200, await editedResponse.clone().text());
  const editedEvents = (await editedResponse.text()).trim().split('\n').map(JSON.parse);
  fixture.off('fixtureModelInput', captureEditInput);
  assert.equal(editedEvents.at(-1).status, 'completed');
  assert(JSON.stringify(editInput).includes('Please read the README.'));
  assert(!JSON.stringify(editInput).includes('Run the interactive question fixture.'));
  const afterEdit = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert(afterEdit.events.some(record => record.requestId === editId && record.prompt?.includes('after editing')));
  assert(!afterEdit.events.some(record => record.requestId === questionRequestId));
  assert(afterEdit.events.some(record => record.prompt === 'Please read the README.'));
  assert.equal((await post('turns', { requestId: randomUUID(), editOf: questionRequestId, prompt: 'Stale edit', followup: true, modelId: model.id })).status, 409);
  const firstEditSession = randomUUID();
  const firstEditRun = randomUUID();
  const firstEditPost = payload => fetch(`${origin}/api/agent/sessions/${firstEditSession}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(25_000) });
  const initial = await firstEditPost({ requestId: firstEditRun, prompt: 'First question.', modelId: model.id });
  assert.equal((await initial.text()).trim().split('\n').map(JSON.parse).at(-1).status, 'completed');
  const replacementFirstId = randomUUID();
  const firstEdit = await firstEditPost({ requestId: replacementFirstId, editOf: firstEditRun, prompt: 'Replacement first question.', modelId: model.id, followup: true });
  assert.equal(firstEdit.status, 200, await firstEdit.clone().text());
  assert.equal((await firstEdit.text()).trim().split('\n').map(JSON.parse).at(-1).status, 'completed');
  const editedFirstChat = await (await fetch(`${origin}/api/agent/sessions/${firstEditSession}`)).json();
  assert.equal(editedFirstChat.events.filter(record => record.prompt !== undefined).length, 1);
  assert.equal(editedFirstChat.title, 'Replacement first question.');
  await fetch(`${origin}/api/agent/sessions/${firstEditSession}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'My custom name' }) });
  const repeatedEdit = await firstEditPost({ requestId: randomUUID(), editOf: replacementFirstId, prompt: 'Another replacement.', modelId: model.id, followup: true });
  assert.equal(repeatedEdit.status, 200, await repeatedEdit.clone().text());
  assert.equal((await repeatedEdit.text()).trim().split('\n').map(JSON.parse).at(-1).status, 'completed');
  const renamedEditChat = await (await fetch(`${origin}/api/agent/sessions/${firstEditSession}`)).json();
  assert.equal(renamedEditChat.title, 'My custom name');
  assert.deepEqual(renamedEditChat.events.filter(record => record.prompt !== undefined).map(record => record.prompt), ['Another replacement.']);

  const savedBefore = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert(savedBefore.threadId, 'Codex thread ID must be persisted');
  assert(savedBefore.events.some(record => record.prompt === 'Please read the README.'));
  const settings = await fetch(`${origin}/api/agent/sessions/${session}/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelId: model.id, effort: 'low' }) });
  assert.equal(settings.status, 200);
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'New revision');
  gateway.kill();
  await once(gateway, 'close');
  gateway = startGateway();
  const [restarted] = await once(gateway.stdout, 'data');
  origin = restarted.toString().trim().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, restarted.toString());
  const recent = await (await fetch(`${origin}/api/agent/sessions`)).json();
  assert(recent.sessions.some(chat => chat.id === session));
  const restoredSettings = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert.equal(restoredSettings.effort, 'low');
  const rename = await fetch(`${origin}/api/agent/sessions/${session}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Renamed chat' }) });
  assert.equal(rename.status, 200);
  assert.equal((await (await fetch(`${origin}/api/agent/sessions/${session}`)).json()).title, 'Renamed chat');
  assert.equal((await fetch(`${origin}/api/agent/sessions/${session}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: ' ' }) })).status, 400);
  const reread = await turn('Please read the README again.', true, randomUUID(), 'low');
  assert(reread.some(event => event.type === 'tool' && event.status === 'completed'), JSON.stringify(reread));
  assert(reread.some(event => event.type === 'message' && event.text.includes('AGRIPPA_FIXTURE_MARKER')), JSON.stringify(reread));

  const followup = await turn('This is a follow-up.', true, randomUUID(), null);
  assert.equal(sentEfforts.get('This is a follow-up.'), model.defaultEffort);
  assert(followup.some(event => event.type === 'message' && event.text.includes('saw the prior answer')), JSON.stringify(followup));
  assert.equal(followup.at(-1).status, 'completed');
  assert(followup.some(event => event.type === 'thinking_delta' && event.text.includes('Inspecting the fixture.')), JSON.stringify(followup));

  const requestId = randomUUID();
  const modelStarted = once(fixture, 'fixtureRunStarted', { signal: AbortSignal.timeout(20_000) });
  const running = turn('Please hold this run.', true, requestId);
  await Promise.race([modelStarted, running.then(events => assert.fail(JSON.stringify(events)))]);
  const runningChat = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert.equal(runningChat.running, true);
  assert.equal(runningChat.activeRunId, requestId);
  assert.equal((await fetch(`${origin}/api/agent/sessions/${session}`, { method: 'DELETE' })).status, 409);
  assert.equal((await post('interrupt', { requestId })).status, 202);
  assert.equal((await running).at(-1).status, 'interrupted');

  const steerId = randomUUID();
  const steerStarted = once(fixture, 'fixtureRunStarted', { signal: AbortSignal.timeout(20_000) });
  const steered = turn('Please hold for steering.', true, steerId);
  await steerStarted;
  const messageId = randomUUID();
  const steerResponse = await post('steer', { requestId: steerId, messageId, prompt: 'Change direction and answer the new request.' });
  assert.equal(steerResponse.status, 202);
  fixture.finishSteering();
  const steeredEvents = await steered;
  assert(steeredEvents.some(event => event.type === 'steer' && event.itemId === messageId), JSON.stringify(steeredEvents));
  assert(steeredEvents.some(event => event.type === 'message' && event.text.includes('new direction')), JSON.stringify(steeredEvents));
  assert.equal((await post('steer', { requestId: steerId, messageId: randomUUID(), prompt: 'Too late' })).status, 409);
  const savedSteer = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert(savedSteer.events.some(record => record.event?.type === 'steer' && record.event.itemId === messageId));

  const crashId = randomUUID();
  const crashStarted = once(fixture, 'fixtureRunStarted', { signal: AbortSignal.timeout(20_000) });
  const crashedRun = turn('Please hold this run.', true, crashId).catch(() => null);
  await crashStarted;
  gateway.kill('SIGKILL');
  await once(gateway, 'close');
  await crashedRun;
  gateway = startGateway();
  const [afterCrash] = await once(gateway.stdout, 'data');
  origin = afterCrash.toString().trim().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, afterCrash.toString());
  const recovered = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert.equal(recovered.title, 'Renamed chat');
  assert(recovered.events.some(record => record.event?.type === 'steer' && record.event.itemId === messageId));
  assert(recovered.events.some(record => record.requestId === crashId && record.event?.type === 'done' && record.event.status === 'interrupted'));
  const afterRecovery = await turn('This is a follow-up.', true, randomUUID(), null);
  assert(afterRecovery.some(event => event.type === 'message' && event.text.includes('saw the prior answer')), JSON.stringify(afterRecovery));

  const unsupported = await post('turns', { requestId: randomUUID(), prompt: 'Invalid effort', modelId: model.id, effort: 'unsupported' });
  assert.equal(unsupported.status, 400);

  const codingSession = randomUUID();
  const codingRunId = randomUUID();
  let codingTools;
  const captureCodingTools = tools => { codingTools ??= tools; };
  fixture.on('fixtureToolDeclarations', captureCodingTools);
  const codingResponse = await fetch(`${origin}/api/agent/sessions/${codingSession}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: codingRunId, prompt: 'Run the native coding fixture.', modelId: model.id, effort: 'low', mode: 'code', repositoryPath: repository }), signal: AbortSignal.timeout(25_000) });
  assert.equal(codingResponse.status, 200);
  const codingEvents = (await codingResponse.text()).trim().split('\n').map(JSON.parse);
  fixture.off('fixtureToolDeclarations', captureCodingTools);
  const availableTools = codingTools.flatMap(tool => tool.tools ?? [tool]).map(tool => tool.name);
  assert(availableTools.includes('view_image'), JSON.stringify(availableTools));
  assert(availableTools.includes('spawn_agent'), JSON.stringify(availableTools));
  assert(codingEvents.some(event => event.type === 'tool' && event.tool === 'command' && event.status === 'completed'), JSON.stringify(codingEvents));
  assert(codingEvents.some(event => event.type === 'tool' && event.output?.includes('CODE_TEST_OK')), JSON.stringify(codingEvents));
  assert(codingEvents.some(event => event.type === 'tool_output'), JSON.stringify(codingEvents));
  const review = await (await fetch(`${origin}/api/agent/sessions/${codingSession}/diff`)).json();
  assert(review.diff.includes('CODING_FIXTURE_CHANGE'), JSON.stringify(review));
  assert.equal(await (await import('node:fs/promises')).readFile(join(repository, 'README.md'), 'utf8'), 'Uncommitted changes must stay local.\n');
  const patchResponse = await fetch(`${origin}/api/agent/sessions/${codingSession}/patch`);
  assert.equal(patchResponse.status, 200);
  assert((await patchResponse.text()).includes('CODING_FIXTURE_CHANGE'));
  const codingEdit = await fetch(`${origin}/api/agent/sessions/${codingSession}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: randomUUID(), editOf: codingRunId, prompt: 'Explain the changes.', followup: true, modelId: model.id, effort: 'low' }), signal: AbortSignal.timeout(25_000) });
  assert.equal(codingEdit.status, 200, await codingEdit.clone().text());
  assert.equal((await codingEdit.text()).trim().split('\n').map(JSON.parse).at(-1).status, 'completed');
  assert((await (await fetch(`${origin}/api/agent/sessions/${codingSession}/diff`)).json()).diff.includes('CODING_FIXTURE_CHANGE'));
  const codingJira = await fetch(`${origin}/api/agent/sessions/${codingSession}/turns`, { method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({ requestId:randomUUID(), prompt:'Run the jira ticket fixture.', followup:true, modelId:model.id, effort:'low' }), signal:AbortSignal.timeout(25_000) });
  assert.equal(codingJira.status, 200);
  assert((await codingJira.text()).trim().split('\n').map(JSON.parse).some(event => event.type === 'jira_draft'));
  fixture.probePath = join(dataDir, 'private-probe');
  await writeFile(fixture.probePath, 'SYNTHETIC_PRIVATE_MARKER\n');
  const probe = async () => {
    const result = await fetch(`${origin}/api/agent/sessions/${codingSession}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), prompt: 'Run the sandbox read fixture.', followup: true, modelId: model.id, effort: 'low' }), signal: AbortSignal.timeout(25_000) });
    return (await result.text()).trim().split('\n').map(JSON.parse);
  };
  const fullEvents = await probe();
  assert(fullEvents.some(event => event.type === 'tool' && event.output?.includes('SYNTHETIC_PRIVATE_MARKER')), JSON.stringify(fullEvents));
  assert(!fullEvents.some(event => event.type === 'interaction' && event.interaction.kind === 'command'));
  gateway.kill();
  await once(gateway, 'close');
  // Existing chats with the old setting must also use full access after restart.
  const metadataPath = join(dataDir, 'chats', codingSession, 'session.json');
  const metadata = JSON.parse(await (await import('node:fs/promises')).readFile(metadataPath, 'utf8'));
  metadata.accessMode = 'approval';
  await writeFile(metadataPath, JSON.stringify(metadata));
  gateway = startGateway();
  const [accessRestart] = await once(gateway.stdout, 'data');
  origin = accessRestart.toString().trim().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, accessRestart.toString());
  const resumedEvents = await probe();
  assert(resumedEvents.some(event => event.type === 'tool' && event.output?.includes('SYNTHETIC_PRIVATE_MARKER')), JSON.stringify(resumedEvents));
  assert(!resumedEvents.some(event => event.type === 'interaction' && event.interaction.kind === 'command'));
  assert.equal((await fetch(`${origin}/api/agent/sessions/${codingSession}`, { method: 'DELETE' })).status, 204);
  await assert.rejects((await import('node:fs/promises')).stat(join(dataDir, 'chats', codingSession, 'workspace')), { code: 'ENOENT' });

  const closed = await fetch(`${origin}/api/agent/sessions/${session}`, { method: 'DELETE' });
  assert.equal(closed.status, 204);
  assert.equal((await fetch(`${origin}/api/agent/sessions/${session}`)).status, 404);
  assert(!(await (await fetch(`${origin}/api/agent/sessions`)).json()).sessions.some(chat => chat.id === session));

  const blocked = await fetch(`${origin}/api/agent/status`, { headers: { Origin: 'https://example.invalid' } });
  assert.equal(blocked.status, 403);
  console.log('Passed: coding commands and streamed output, isolated diff and patch, full host access across restart, chat recovery, steering, deletion, and off-origin rejection.');
} finally {
  fixture.closeAllConnections();
  fixture.close();
  if (gateway && gateway.exitCode === null) {
    gateway.kill();
    await once(gateway, 'close');
  }
  await rm(repository, { recursive: true, force: true });
  await rm(dataDir, { recursive: true, force: true });
}
