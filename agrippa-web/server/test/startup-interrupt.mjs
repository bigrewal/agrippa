import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

for (const phase of ['initialize', 'turn-start']) {
  const data = await mkdtemp(join(tmpdir(), 'agrippa-startup-stop-'));
  const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env,
    AGRIPPA_CODEX_BIN: resolve('server/test/startup-codex.mjs'), AGRIPPA_AGENT_PORT: '0',
    AGRIPPA_MODEL_PROVIDER: 'xai', AGRIPPA_MODEL: 'grok-4.7', XAI_API_KEY: 'fixture',
    AGRIPPA_DATA_DIR: data, AGRIPPA_TEST_HANG: phase }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const [startup] = await once(gateway.stdout, 'data');
    const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    const session = randomUUID(), requestId = randomUUID();
    const post = (operation, body) => fetch(`${origin}/api/agent/sessions/${session}/${operation}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
    });
    const response = await post('turns', { requestId, prompt: 'Start a task', modelId: 'direct-xai:grok-4.7' });
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const first = await reader.read();
    assert(first.value.includes('Starting Codex'));
    // Wait until the process has reached the deliberately hung stage.
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await post('interrupt', { requestId })).status, 202);
    let events = first.value;
    while (true) { const chunk = await reader.read(); if (chunk.done) break; events += chunk.value; }
    assert.equal(events.trim().split('\n').map(JSON.parse).at(-1).status, 'interrupted', events);
    const saved = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
    assert.equal(saved.running, false);
    assert(saved.events.some(record => record.event?.type === 'done' && record.event.status === 'interrupted'));
  } finally {
    gateway.kill();
    await once(gateway, 'close');
    await rm(data, { recursive: true, force: true });
  }
}
console.log('Passed: cancellation during app-server initialization and turn startup.');
