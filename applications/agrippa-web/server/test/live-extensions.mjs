// Opt-in test against the configured xAI account and a disposable repository.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const provider = process.env.AGRIPPA_TEST_PROVIDER || 'xai';
assert(['xai', 'anthropic'].includes(provider), 'AGRIPPA_TEST_PROVIDER must be xai or anthropic.');
const model = provider === 'xai' ? 'grok-4.7' : 'claude-sonnet-5.5';
const modelId = `direct-${provider}:${model}`;
const root = await mkdtemp(join(tmpdir(), 'agrippa-live-extensions-'));
const repository = join(root, 'repo');
await mkdir(repository);
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q');
function pngChunk(type, data) {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}
const header = Buffer.alloc(13); header.writeUInt32BE(128, 0); header.writeUInt32BE(64, 4); header[8] = 8; header[9] = 2;
const pixels = Buffer.alloc(64 * (1 + 128 * 3));
for (let row = 0; row < 64; row++) {
  for (let column = 0; column < 128; column++) {
    pixels[row * 385 + 1 + column * 3 + (column < 64 ? 0 : 2)] = 255;
  }
}
const imageBytes = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0)),
]);
await writeFile(join(repository, 'fixture.png'), imageBytes);
git('add', '.'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env, AGRIPPA_REPO_DIR: repository,
  AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_ENABLE_MULTI_AGENT: process.env.AGRIPPA_TEST_MULTIAGENT === '1' || process.env.AGRIPPA_TEST_CHILD_TOOL === '1' ? undefined : '0', AGRIPPA_MODEL_PROVIDER: provider, AGRIPPA_MODEL_PROVIDERS: provider, AGRIPPA_MODEL: model }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
gateway.stderr.on('data', chunk => { logs += chunk; });
try {
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const id = randomUUID();
  async function turn(prompt, followup = false, images = [], goal = false) {
    const response = await fetch(`${origin}/api/agent/sessions/${id}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: randomUUID(), prompt, images, goal, followup, modelId, mode: 'code', repositoryPath: repository }), signal: AbortSignal.timeout(150000) });
    assert.equal(response.status, 200, await response.clone().text());
    const events = (await response.text()).trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).status, 'completed', JSON.stringify(events));
    return events;
  }
  let started = false;
  if (!process.env.AGRIPPA_TEST_SECTION || process.env.AGRIPPA_TEST_SECTION === 'attachment') {
    const attached = await turn('Describe the colours and their positions in the attached image. The image is supplied directly in this message.', started, [{ name: 'fixture.png', url: `data:image/png;base64,${imageBytes.toString('base64')}` }]);
    started = true;
    assert(attached.some(event => event.type === 'message' && /red/i.test(event.text) && /blue/i.test(event.text)), JSON.stringify(attached));
  }
  if (!process.env.AGRIPPA_TEST_SECTION || process.env.AGRIPPA_TEST_SECTION === 'image') {
    const image = await turn('Please use the view_image tool to inspect fixture.png and report what you see.', started);
    started = true;
    assert(image.some(event => event.type === 'tool' && event.tool === 'View image'), JSON.stringify(image));
  }
  if (!process.env.AGRIPPA_TEST_SECTION || process.env.AGRIPPA_TEST_SECTION === 'search') {
    const search = await turn('Search the web for the official example.com website and tell me its title.', started);
    started = true;
    assert(search.some(event => event.type === 'tool' && event.tool === 'Search web'), JSON.stringify(search));
  }
  if (process.env.AGRIPPA_TEST_MULTIAGENT === '1') {
    const agents = await turn('Use spawn_agent to ask a subagent to calculate 19 plus 23. Wait for its response and report it.', started);
    assert(agents.some(event => event.type === 'tool' && event.tool === 'Agent'), JSON.stringify(agents));
    assert(agents.some(event => event.type === 'message' && /\b42\b/.test(event.text)), JSON.stringify(agents));
  }
  if (process.env.AGRIPPA_TEST_GOAL === '1') {
    const result = await turn('This is a simple goal: report the word READY, then mark the goal complete with the goal tool.', started, [], true);
    assert(result.some(event => event.type === 'goal' && event.goal?.status === 'active'), JSON.stringify(result));
    assert(result.some(event => event.type === 'goal' && event.goal?.status === 'complete'), JSON.stringify(result));
  }
  if (process.env.AGRIPPA_TEST_CHILD_TOOL === '1') {
    const agents = await turn('Use spawn_agent to delegate this task to a child: call the draft_jira_ticket tool to create a draft with summary "Investigate fixture", project key ENG, issue type Task, and a short description with acceptance criteria. Wait for the child and report its result. Do not call the ticket tool yourself.', started);
    assert(agents.some(event => event.type === 'tool' && event.tool === 'Agent'), JSON.stringify(agents));
    assert(agents.some(event => event.type === 'jira_draft' && event.draft.summary === 'Investigate fixture'), JSON.stringify(agents));
  }
  console.log(`Passed live extension section: ${process.env.AGRIPPA_TEST_SECTION || 'all'}${process.env.AGRIPPA_TEST_MULTIAGENT === '1' ? ', plus subagent activity' : ''}.`);
} catch (error) { console.error(logs.slice(-12000)); throw error; }
finally { gateway.kill(); await once(gateway, 'close'); await rm(root, { recursive: true, force: true }); }
