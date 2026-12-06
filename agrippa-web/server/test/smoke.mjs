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

  gateway = spawn(process.execPath, ['server/local.mjs'], {
    env: {
      ...process.env,
      AGRIPPA_REPO_DIR: repository,
      AGRIPPA_AGENT_PORT: '0',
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
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().trim().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const session = randomUUID();
  const catalog = await (await fetch(`${origin}/api/agent/status`)).json();
  const model = catalog.models.find(choice => choice.id === catalog.defaultModelId);
  assert(model.efforts.includes('low'));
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

  const followup = await turn('This is a follow-up.', true, randomUUID(), null);
  assert.equal(sentEfforts.get('This is a follow-up.'), model.defaultEffort);
  assert(followup.some(event => event.type === 'message' && event.text.includes('saw the prior answer')), JSON.stringify(followup));
  assert.equal(followup.at(-1).status, 'completed');
  assert(followup.some(event => event.type === 'thinking_delta' && event.text.includes('Inspecting the fixture.')), JSON.stringify(followup));

  const requestId = randomUUID();
  const modelStarted = once(fixture, 'fixtureRunStarted', { signal: AbortSignal.timeout(20_000) });
  const running = turn('Please hold this run.', true, requestId);
  await Promise.race([modelStarted, running.then(events => assert.fail(JSON.stringify(events)))]);
  assert.equal((await post('interrupt', { requestId })).status, 202);
  assert.equal((await running).at(-1).status, 'interrupted');

  const unsupported = await post('turns', { requestId: randomUUID(), prompt: 'Invalid effort', modelId: model.id, effort: 'unsupported' });
  assert.equal(unsupported.status, 400);

  const closed = await fetch(`${origin}/api/agent/sessions/${session}`, { method: 'DELETE' });
  assert.equal(closed.status, 204);
  const expired = await post('turns', { requestId: randomUUID(), prompt: 'Follow-up after close', followup: true });
  assert.equal(expired.status, 410);

  const blocked = await fetch(`${origin}/api/agent/status`, { headers: { Origin: 'https://example.invalid' } });
  assert.equal(blocked.status, 403);
  console.log('Passed: pinned Git reads, streaming, effort selection, follow-up context, cancellation, session cleanup, and off-origin rejection.');
} finally {
  fixture.closeAllConnections();
  fixture.close();
  if (gateway && gateway.exitCode === null) {
    gateway.kill();
    await once(gateway, 'close');
  }
  await rm(repository, { recursive: true, force: true });
}
