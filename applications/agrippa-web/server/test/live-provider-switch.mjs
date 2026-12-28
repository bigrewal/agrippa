// Opt-in live test; uses a disposable repository and configured direct providers.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-live-switch-'));
const repository = join(root, 'repo');
await mkdir(repository);
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q');
await writeFile(join(repository, 'README.md'), 'Disposable provider switching fixture.\n');
git('add', 'README.md');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env, AGRIPPA_REPO_DIR: repository,
  AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MODEL_PROVIDER: 'xai', AGRIPPA_MODEL_PROVIDERS: 'xai,anthropic' }, stdio: ['ignore', 'pipe', 'pipe'] });
let errors = '';
gateway.stderr.on('data', chunk => { errors += chunk; });
try {
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, 'Gateway did not start.');
  const session = randomUUID();
  async function turn(modelId, prompt, followup) {
    const response = await fetch(`${origin}/api/agent/sessions/${session}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), prompt, followup, modelId, mode: 'code', repositoryPath: repository }), signal: AbortSignal.timeout(90000) });
    assert.equal(response.status, 200, await response.clone().text());
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).status, 'completed', JSON.stringify(events.at(-1)));
    return events.filter(event => event.type === 'message').map(event => event.text).join('\n');
  }
  await turn('direct-xai:grok-4.7', 'Remember the codeword ORCHID-MOON for this conversation. Reply READY.', false);
  assert.match(await turn('direct-anthropic:claude-sonnet-5.5', 'Repeat the codeword from my first message, and nothing else.', true), /ORCHID-MOON/i);
  assert.match(await turn('direct-xai:grok-4.7', 'Repeat the same codeword again, and nothing else.', true), /ORCHID-MOON/i);
  console.log('Passed: live Grok → Claude → Grok switching with conversation context.');
} catch (error) {
  console.error('Live provider test failed; check the configured providers and credentials.');
  throw error;
} finally {
  gateway.kill();
  await once(gateway, 'close');
  await rm(root, { recursive: true, force: true });
}
