import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = await mkdtemp(join(tmpdir(), 'agrippa-model-switch-'));
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
  ...process.env, AGRIPPA_CODEX_BIN: resolve('server/test/fake-codex.mjs'), AGRIPPA_AGENT_PORT: '0',
  AGRIPPA_MODEL_PROVIDER: 'xai', AGRIPPA_MODEL_PROVIDERS: 'xai,anthropic,bedrock',
  AGRIPPA_MODEL: 'grok-4.7', XAI_API_KEY: 'fixture-xai', ANTHROPIC_API_KEY: 'fixture-anthropic',
  AGRIPPA_DATA_DIR: dataDir,
}, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const catalog = await (await fetch(`${origin}/api/agent/status`)).json();
  const xai = 'direct-xai:grok-4.7';
  const claude = 'direct-anthropic:claude-sonnet-5.5';
  const bedrock = 'amazon-bedrock-runtime:global.xai.grok-4.7';
  assert(catalog.models.find(model => model.id === claude).switchableFrom.includes(xai));
  assert(!catalog.models.find(model => model.id === bedrock).switchableFrom.includes(xai));
  const session = randomUUID();
  const turn = modelId => fetch(`${origin}/api/agent/sessions/${session}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: randomUUID(), prompt: 'Hello', modelId, effort: 'low' }) });
  for (const [model, expected] of [[xai, 'direct-xai|grok-4.7|low|1'], [claude, 'direct-anthropic|claude-sonnet-5.5|low|2'], [xai, 'direct-xai|grok-4.7|low|3']]) {
    const response = await turn(model);
    assert.equal(response.status, 200);
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert(events.some(event => event.type === 'message' && event.text === expected), JSON.stringify(events));
    assert.equal(events.at(-1).status, 'completed');
  }
  assert.equal((await turn(bedrock)).status, 409);
  console.log('Passed: provider configuration, same-thread model switches, effort, and unsupported route rejection.');
} finally {
  gateway.kill();
  await once(gateway, 'close');
  await rm(dataDir, { recursive: true, force: true });
}
