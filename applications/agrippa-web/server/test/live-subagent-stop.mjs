// Opt-in integration test: stop an active subagent command via Agrippa.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-agent-stop-'));
const repo = join(root, 'repo');
await mkdir(repo);
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
git('init', '-q');
await writeFile(join(repo, 'README.md'), 'Disposable test repository.\n');
git('add', 'README.md');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env,
  AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0',
  AGRIPPA_ENABLE_MULTI_AGENT: '1', AGRIPPA_MODEL_PROVIDER: 'xai', AGRIPPA_MODEL_PROVIDERS: 'xai', AGRIPPA_MODEL: 'grok-4.7',
}, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
gateway.stderr.on('data', chunk => { logs += chunk; });
try {
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const sessionId = randomUUID(), requestId = randomUUID();
  const post = (operation, body) => fetch(`${origin}/api/agent/sessions/${sessionId}/${operation}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
  });
  const started = join(root, 'started'), completed = join(root, 'completed');
  const response = await post('turns', { requestId, mode: 'code', repositoryPath: repo, modelId: 'direct-xai:grok-4.7',
    prompt: `Use spawn_agent to delegate this exact command to a child agent, then wait for the child: touch '${started}'; sleep 20; touch '${completed}'. This is a cancellation test. The child must run the command itself.` });
  assert.equal(response.status, 200);
  let stream = '';
  const reading = (async () => { for await (const chunk of response.body) stream += new TextDecoder().decode(chunk); })();
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (await access(started).then(() => true, () => false)) break;
    if (stream.includes('"type":"done"')) throw new Error(`Run finished before the child started: ${stream}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await access(started);
  assert(stream.includes('"tool":"Agent"'), `No subagent activity: ${stream}`);
  const result = await post('interrupt', { requestId });
  assert.equal(result.status, 202, await result.clone().text());
  await reading;
  const events = stream.trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).status, 'interrupted', JSON.stringify(events.at(-1)));
  await new Promise(resolve => setTimeout(resolve, 21000));
  await assert.rejects(access(completed), { code: 'ENOENT' }, 'Subagent command continued after stop.');
  console.log('Passed: stopping an active subagent command.');
} catch (error) { console.error(logs.slice(-10000)); throw error; }
finally { gateway.kill(); await once(gateway, 'close'); await rm(root, { recursive: true, force: true }); }
