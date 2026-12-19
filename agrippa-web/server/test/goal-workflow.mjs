// End-to-end goal controls with the real Codex app-server and simulated Bedrock.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-goal-'));
const repository = join(root, 'repo'); await mkdir(repository);
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q'); await writeFile(join(repository, 'README.md'), 'Goal fixture.\n');
git('add', 'README.md'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
const fixture = createBedrockFixture().listen(0, '127.0.0.1'); await once(fixture, 'listening');
let gateway;
const start = async () => {
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env, AGRIPPA_REPO_DIR: repository,
    AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
    AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`, AWS_REGION:'us-east-1', AWS_ACCESS_KEY_ID:'fixture', AWS_SECRET_ACCESS_KEY:'fixture', AWS_SESSION_TOKEN:'', AWS_BEARER_TOKEN_BEDROCK:'' }, stdio:['ignore','pipe','pipe'] });
  gateway.stderr.resume();
  const [output] = await once(gateway.stdout, 'data');
  const origin = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin); return origin;
};
try {
  let origin = await start();
  const session = randomUUID(), modelId = 'amazon-bedrock-runtime:global.xai.grok-4.7';
  const post = (op, data) => fetch(`${origin}/api/agent/sessions/${session}/${op}`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data), signal:AbortSignal.timeout(30000) });
  const id = randomUUID();
  const response = await post('turns', { requestId:id, prompt:'Please hold this run.', goal:true, mode:'code', repositoryPath:repository, modelId });
  assert.equal(response.status,200);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader(); let buffered = '';
  while (!buffered.includes('"type":"goal"')) { const chunk = await reader.read(); assert(!chunk.done, buffered); buffered += chunk.value; }
  assert.equal((await post('interrupt',{requestId:id})).status,202);
  while (!(await reader.read()).done) {}
  let chat = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert.equal(chat.goal?.status,'paused');
  assert.equal(chat.goal?.objective,'Please hold this run.');
  const resumeId = randomUUID();
  const resumed = await post('turns', { requestId:resumeId, prompt:'Continue working toward the existing goal.', resumeGoal:true, followup:true, modelId });
  assert.equal(resumed.status,200);
  const resumeReader = resumed.body.pipeThrough(new TextDecoderStream()).getReader(); let resumeText = '';
  while (!resumeText.includes('"status":"active"')) { const chunk = await resumeReader.read(); assert(!chunk.done, resumeText); resumeText += chunk.value; }
  assert.equal((await post('interrupt',{requestId:resumeId})).status,202);
  while (!(await resumeReader.read()).done) {}
  chat = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert.equal(chat.goal?.status,'paused');
  assert.equal(chat.goal?.objective,'Please hold this run.');
  gateway.kill(); await once(gateway,'close');
  origin = await start();
  assert.equal((await post('goal',{action:'clear'})).status,200);
  chat = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert.equal(chat.goal,null);
  console.log('Passed: real Codex goal pause, resume and clear after gateway restart with simulated Bedrock.');
} finally {
  if (gateway) { gateway.kill(); await once(gateway, 'close'); }
  fixture.close(); await rm(root,{recursive:true,force:true});
}
