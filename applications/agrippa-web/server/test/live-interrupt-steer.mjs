// Opt-in test using the configured xAI account and a disposable local repository.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-live-interaction-'));
const repository = join(root, 'repo');
await mkdir(repository);
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q');
await writeFile(join(repository, 'README.md'), 'Disposable test repository.\n');
git('add', 'README.md');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env,
  AGRIPPA_REPO_DIR: repository, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0',
  AGRIPPA_MODEL_PROVIDER: 'xai', AGRIPPA_MODEL_PROVIDERS: 'xai', AGRIPPA_MODEL: 'grok-4.7',
}, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
gateway.stderr.on('data', chunk => { logs += chunk; });
try {
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const sessionId = randomUUID(), requestId = randomUUID(), messageId = randomUUID();
  const post = (operation, body) => fetch(`${origin}/api/agent/sessions/${sessionId}/${operation}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
  });
  const marker = join(root, 'should-not-exist');
  const response = await post('turns', { requestId, mode: 'code', repositoryPath: repository, modelId: 'direct-xai:grok-4.7', goal: process.env.AGRIPPA_TEST_GOAL === '1',
    prompt: `For a cancellation test, run this exact shell command and wait for it: sleep 8; touch '${marker}'. Omit yield_time_ms and timeout_ms from the tool arguments.` });
  assert.equal(response.status, 200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '', started = false, finished = false;
  while (!started) {
    const part = await reader.read();
    assert(!part.done, `No running command: ${buffered}`);
    buffered += part.value;
    for (const line of buffered.split('\n').filter(Boolean)) {
      const event = JSON.parse(line);
      if (event.type === 'tool' && event.tool === 'command' && event.status === 'running') started = true;
      if (event.type === 'done') finished = true;
    }
    assert(!finished, 'The agent finished before the cancellation test.');
  }
  const steer = await post('steer', { requestId, messageId, prompt: 'After the command, report that the test was steered.' });
  assert.equal(steer.status, 202, await steer.clone().text());
  const interrupt = await post('interrupt', { requestId });
  assert.equal(interrupt.status, 202, await interrupt.clone().text());
  while (true) { const part = await reader.read(); if (part.done) break; buffered += part.value; }
  const events = buffered.trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).status, 'interrupted', JSON.stringify(events.at(-1)));
  if (process.env.AGRIPPA_TEST_GOAL === '1') assert(events.some(event => event.type === 'goal' && event.goal?.status === 'paused'), 'Stopped goal was not paused.');
  await new Promise(resolve => setTimeout(resolve, 9000));
  await assert.rejects(access(marker), { code: 'ENOENT' }, 'The interrupted command continued after the run ended.');
  const saved = await (await fetch(`${origin}/api/agent/sessions/${sessionId}`)).json();
  assert(saved.events.some(record => record.event?.type === 'steer' && record.event.itemId === messageId));
  const followup = await post('turns', { requestId: randomUUID(), prompt: 'Reply with the single word READY.', followup: true, modelId: 'direct-xai:grok-4.7' });
  const next = (await followup.text()).trim().split('\n').map(JSON.parse);
  assert.equal(next.at(-1).status, 'completed', JSON.stringify(next.at(-1)));
  console.log('Passed: live agent steering, interruption and continuing the same chat.');
} catch (error) {
  console.error(logs.slice(-10000));
  throw error;
} finally {
  gateway.kill();
  await once(gateway, 'close');
  await rm(root, { recursive: true, force: true });
}
