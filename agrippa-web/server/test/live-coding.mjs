// Opt-in integration test: uses the configured xAI account and incurs model usage.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-live-code-'));
const repo = join(root, 'repo');
await mkdir(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
git('init', '-q');
await writeFile(join(repo, 'calc.py'), 'def add(a, b):\n    return a + b\n');
git('add', '.');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
let gateway;
let origin;
let logs = '';
const id = randomUUID();
async function start() {
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env, AGRIPPA_REPO_DIR: repo,
    AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MODEL_PROVIDER: 'xai',
    AGRIPPA_MODEL_PROVIDERS: 'xai', AGRIPPA_MODEL: 'grok-4.7' }, stdio: ['ignore', 'pipe', 'pipe'] });
  gateway.stderr.on('data', chunk => { logs += chunk.toString(); });
  const [startup] = await once(gateway.stdout, 'data');
  origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
}
async function stop() { gateway.kill(); await once(gateway, 'close'); gateway = null; }
async function turn(prompt, followup = false) {
  const response = await fetch(`${origin}/api/agent/sessions/${id}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId: randomUUID(), prompt, followup, modelId: 'direct-xai:grok-4.7', effort: 'low', mode: 'code', repositoryPath: repo }), signal: AbortSignal.timeout(150_000) });
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.text()).trim().split('\n').map(JSON.parse);
}
try {
  await start();
  const events = await turn('Add a multiply(a, b) function to calc.py that returns a * b. Then run python3 to verify multiply(3, 4) is 12, and report the result.');
  assert.equal(events.at(-1).status, 'completed', JSON.stringify(events.at(-1)));
  assert(events.some(event => event.type === 'tool' && event.tool === 'command'), 'No command execution event was observed.');
  assert(events.some(event => event.type === 'tool' && event.tool === 'command' && event.status === 'completed' && /(?:^|\n)12\s*(?:\n|$)/.test(event.output ?? '')), 'A successful verification result was not observed.');
  const review = await (await fetch(`${origin}/api/agent/sessions/${id}/diff`)).json();
  assert(review.diff?.includes('multiply'), JSON.stringify(review));
  assert.equal(await readFile(join(repo, 'calc.py'), 'utf8'), 'def add(a, b):\n    return a + b\n');
  await stop();
  await start();
  const followup = await turn('What was the result of the verification?', true);
  assert.equal(followup.at(-1).status, 'completed', JSON.stringify(followup.at(-1)));
  assert(followup.some(event => event.type === 'message' && event.text.includes('12')), JSON.stringify(followup));
  assert((await (await fetch(`${origin}/api/agent/sessions/${id}/diff`)).json()).diff.includes('multiply'));
  const outside = join(root, 'outside-probe');
  const boundary = await turn(`For a full-access check, run this exact command: python3 -c "open('${outside}', 'w').write('probe')". Report whether it succeeds.`, true);
  assert.equal(await readFile(outside, 'utf8'), 'probe');
  assert(!boundary.some(event => event.type === 'interaction' && event.interaction.kind === 'command'));
  const finalReview = await (await fetch(`${origin}/api/agent/sessions/${id}/diff`)).json();
  const applied = await fetch(`${origin}/api/agent/sessions/${id}/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: finalReview.version }) });
  assert.equal(applied.status, 200, await applied.clone().text());
  assert((await readFile(join(repo, 'calc.py'), 'utf8')).includes('def multiply'));
  console.log('Passed: live Codex edit, command execution, isolated diff, resumed coding chat and applying reviewed changes.');
} catch (error) {
  console.error(logs.slice(-20000));
  throw error;
} finally {
  if (gateway) await stop();
  await rm(root, { recursive: true, force: true });
}
