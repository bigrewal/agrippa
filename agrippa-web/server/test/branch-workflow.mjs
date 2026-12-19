import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'agrippa-branch-'));
const repository = join(root, 'repo');
await mkdir(repository);
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q');
await writeFile(join(repository, 'file.txt'), 'main\n');
git('add', 'file.txt');
const commit = message => git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
commit('Initial');
const initialBranch = execFileSync('git', ['branch', '--show-current'], { cwd: repository }).toString().trim();
git('checkout', '-qb', 'feature/example');
await writeFile(join(repository, 'file.txt'), 'feature\n');
git('add', 'file.txt'); commit('Feature');
git('checkout', '-q', initialBranch);
await writeFile(join(repository, 'local.txt'), 'uncommitted\n');
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env, AGRIPPA_CODEX_BIN: resolve('server/test/interactive-codex.mjs'),
  AGRIPPA_REPO_DIR: repository, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MODEL_PROVIDER: 'xai', XAI_API_KEY: 'fixture' }, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [start] = await once(gateway.stdout, 'data');
  const origin = start.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  const post = (url, data) => fetch(`${origin}/api/agent/${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(15000) });
  const catalog = await (await post('repositories/branches', { path: repository })).json();
  assert.equal(catalog.current, initialBranch);
  assert(catalog.branches.some(branch => branch.name === 'feature/example'));
  const session = randomUUID(), requestId = randomUUID();
  const run = await post(`sessions/${session}/turns`, { requestId, prompt: 'question', mode: 'code', repositoryPath: repository, branch: 'feature/example', modelId: 'direct-xai:grok-4.7' });
  assert.equal(run.status, 200);
  const reader = run.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (!text.includes('"type":"interaction"')) { const part = await reader.read(); assert(!part.done); text += part.value; }
  const interaction = text.trim().split('\n').map(JSON.parse).find(event => event.type === 'interaction').interaction;
  assert.equal((await post(`sessions/${session}/respond`, { requestId, interactionId: interaction.id, answers: {} })).status, 200);
  while (!(await reader.read()).done) {}
  const workspace = join(root, 'data', 'chats', session, 'workspace');
  assert.equal(await readFile(join(workspace, 'file.txt'), 'utf8'), 'feature\n');
  await assert.rejects(readFile(join(workspace, 'local.txt')), { code: 'ENOENT' });
  await writeFile(join(workspace, 'file.txt'), 'feature and agent\n');
  const diff = await (await fetch(`${origin}/api/agent/sessions/${session}/diff`)).json();
  assert.equal((await post(`sessions/${session}/apply`, { version: diff.version })).status, 409);
  assert.equal(await readFile(join(repository, 'file.txt'), 'utf8'), 'main\n');
  git('checkout', '-q', 'feature/example');
  assert.equal((await post(`sessions/${session}/apply`, { version: diff.version })).status, 200);
  assert.equal(await readFile(join(repository, 'file.txt'), 'utf8'), 'feature and agent\n');
  const bad = await post(`sessions/${randomUUID()}/turns`, { requestId:randomUUID(), prompt:'hello', mode:'code', repositoryPath:repository, branch:'--upload-pack=bad', modelId:'direct-xai:grok-4.7' });
  assert.equal(bad.status,400);
  console.log('Passed: branch discovery, committed snapshots and branch-specific apply protection.');
} finally { gateway.kill(); await once(gateway, 'close'); await rm(root, { recursive:true, force:true }); }
