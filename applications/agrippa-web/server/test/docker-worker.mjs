import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';

const root = await mkdtemp(join(tmpdir(), 'agrippa-docker-check-'));
const repository = join(root, 'repository');
const fixture = createBedrockFixture().listen(0, '0.0.0.0');
const id = randomUUID();
const workerName = `agrippa-codex-${id}`;
let gateway;
let origin;

async function startGateway() {
  gateway = spawn(process.execPath, ['server/local.mjs'], {
    env: {
      ...process.env,
      AGRIPPA_RUNTIME: '',
      AGRIPPA_REPO_DIR: repository,
      AGRIPPA_DATA_DIR: join(root, 'data'),
      AGRIPPA_AGENT_PORT: '0',
      AGRIPPA_CODEX_WORKER_IMAGE: process.env.AGRIPPA_CODEX_WORKER_IMAGE || 'agrippa-codex-worker:local',
      AGRIPPA_MODEL_PROVIDER: 'bedrock',
      AGRIPPA_MODEL_PROVIDERS: 'bedrock',
      AGRIPPA_MODEL: 'global.xai.grok-4.7',
      AGRIPPA_BEDROCK_ENDPOINT: `http://host.docker.internal:${fixture.address().port}/openai/v1`,
      AWS_REGION: 'us-east-1',
      AWS_ACCESS_KEY_ID: 'fixture-key',
      AWS_SECRET_ACCESS_KEY: 'fixture-secret',
      AWS_SESSION_TOKEN: '',
      AWS_BEARER_TOKEN_BEDROCK: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [startup] = await once(gateway.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
}

async function stopGateway() {
  if (!gateway || gateway.exitCode !== null) return;
  gateway.kill();
  await once(gateway, 'exit', { signal: AbortSignal.timeout(15_000) });
}

async function request(path, body, signal = AbortSignal.timeout(30_000)) {
  return fetch(`${origin}/api/agent/sessions${path}`, {
    ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    signal,
  });
}

async function turn(prompt) {
  const response = await request(`/${id}/turns`, { requestId: randomUUID(), prompt, followup: true });
  assert.equal(response.status, 200);
  return (await response.text()).trim().split('\n').map(JSON.parse);
}

try {
  await once(fixture, 'listening');
  await mkdir(repository);
  const readme = join(repository, 'README.md');
  await writeFile(readme, 'Fixture repository\n');
  for (const args of [['init', '-q'], ['add', 'README.md'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture']]) {
    execFileSync('git', args, { cwd: repository });
  }
  await startGateway();

  const requestId = randomUUID();
  const browser = new AbortController();
  const modelStarted = once(fixture, 'fixtureRunStarted', { signal: AbortSignal.timeout(20_000) });
  const stream = await request(`/${id}/turns`, { requestId, prompt: 'Please hold for steering.', mode: 'code' }, browser.signal);
  assert.equal(stream.status, 200);
  await Promise.race([
    modelStarted,
    stream.text().then(body => { throw new Error(`Worker stream ended before steering was available.\n${body}`); }),
  ]);
  browser.abort();
  const reopened = await (await request(`/${id}`)).json();
  assert.equal(reopened.running, true);
  assert.equal(reopened.activeRunId, requestId);
  assert(reopened.threadId);
  assert((await (await request('')).json()).sessions.some(chat => chat.id === id && chat.running));
  const port = execFileSync('docker', ['port', workerName, '8080/tcp'], { encoding: 'utf8' }).trim();
  assert.deepEqual(await (await fetch(`http://${port}/ping`)).json(), { status: 'HealthyBusy' });
  const messageId = randomUUID();
  assert.equal((await request(`/${id}/steer`, { requestId, messageId, prompt: 'Change direction and answer the new request.' })).status, 202);
  fixture.finishSteering();

  let chat;
  for (let attempt = 0; attempt < 40; attempt++) {
    chat = await (await request(`/${id}`)).json();
    if (!chat.running) break;
    await delay(250);
  }
  assert.equal(chat.running, false);
  assert(chat.events.some(({ event }) => event?.type === 'steer' && event.itemId === messageId));
  assert(chat.events.some(({ event }) => event?.type === 'message' && event.text.includes('new direction')));
  assert.equal(chat.threadId, reopened.threadId);

  const coding = await turn('Run the native coding fixture.');
  assert(coding.some(event => event.type === 'tool' && event.output?.includes('CODE_TEST_OK')), JSON.stringify(coding));
  const { diff } = await (await request(`/${id}/diff`)).json();
  assert(diff.includes('CODING_FIXTURE_CHANGE'));
  assert.equal(await readFile(readme, 'utf8'), 'Fixture repository\n');

  await stopGateway();
  await startGateway();
  const resumed = await turn('Please answer this follow-up.');
  assert(resumed.some(event => event.type === 'done' && event.status === 'completed'), JSON.stringify(resumed));
  assert.equal((await (await request(`/${id}`)).json()).threadId, reopened.threadId);
  console.log('Docker worker passed disconnect, steer, persisted output, isolated edit and resume.');
} finally {
  await stopGateway();
  fixture.closeAllConnections();
  fixture.close();
  await rm(root, { recursive: true, force: true });
}
