import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-image-input-'));
const repository = join(root, 'repo'); await mkdir(repository);
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q'); await writeFile(join(repository, 'README.md'), 'fixture\n'); git('add', '.');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
function chunk(type, data) {
  const name = Buffer.from(type), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length); checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, checksum]);
}
const header = Buffer.alloc(13); header.writeUInt32BE(32, 0); header.writeUInt32BE(32, 4); header[8] = 8; header[9] = 2;
const pixels = Buffer.alloc(32 * 97, 255); for (let row = 0; row < 32; row++) pixels[row * 97] = 0;
const image = { name: 'fixture.png', url: `data:image/png;base64,${Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]).toString('base64')}` };
const fixture = createBedrockFixture().listen(0, '127.0.0.1'); await once(fixture, 'listening');
const inputs = []; fixture.on('fixtureModelInput', value => { inputs.push(value); });
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env, AGRIPPA_REPO_DIR: repository,
  AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
  AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`, AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_SESSION_TOKEN: '', AWS_BEARER_TOKEN_BEDROCK: '' }, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const [startup] = await once(gateway.stdout, 'data'); const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  const id = randomUUID();
  const post = payload => fetch(`${origin}/api/agent/sessions/${id}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
  const requestId = randomUUID();
  const response = await post({ requestId, prompt: 'Describe this image', images: [image], modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7', mode: 'code', repositoryPath: repository });
  assert.equal(response.status, 200, await response.clone().text());
  const events = (await response.text()).trim().split('\n').map(JSON.parse); assert.equal(events.at(-1).status, 'completed', JSON.stringify(events));
  assert(JSON.stringify(inputs[0]).includes(image.url), 'Codex did not forward the image to the model');
  const saved = await (await fetch(`${origin}/api/agent/sessions/${id}`)).json();
  assert.deepEqual(saved.events.find(record => record.requestId === requestId && record.prompt)?.images, [image]);
  const editId = randomUUID();
  const edit = await post({ requestId: editId, editOf: requestId, prompt: 'Explain this image again', followup: true, modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7' });
  assert.equal(edit.status, 200, await edit.clone().text());
  assert.equal((await edit.text()).trim().split('\n').map(JSON.parse).at(-1).status, 'completed');
  assert(JSON.stringify(inputs.at(-1)).includes(image.url), 'Editing the message dropped its image');
  const edited = await (await fetch(`${origin}/api/agent/sessions/${id}`)).json();
  assert.deepEqual(edited.events.find(record => record.requestId === editId && record.prompt)?.images, [image]);
  const bad = await post({ requestId: randomUUID(), prompt: 'bad', images: [{ name:'x.png', url:'data:image/png;base64,aGVsbG8=' }], modelId:'amazon-bedrock-runtime:global.xai.grok-4.7' });
  assert.equal(bad.status, 400);
  console.log('Passed: image input through Codex, persistence and invalid-image rejection.');
} finally { gateway.kill(); await once(gateway, 'close'); fixture.closeAllConnections(); fixture.close(); await rm(root, { recursive:true, force:true }); }
