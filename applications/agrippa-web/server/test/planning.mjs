import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-planning-'));
const repo = join(root, 'repo');
const log = join(root, 'jira-writes');
await mkdir(repo);
await writeFile(join(repo, 'README.md'), 'Planning fixture.\n');
for (const args of [['init','-q'],['add','README.md'],['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','Planning']]) execFileSync('git', args, { cwd: repo });
const fixture = createBedrockFixture().listen(0, '127.0.0.1');
await once(fixture, 'listening');
let gateway, api;

async function start() {
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
    ...process.env,
    NODE_OPTIONS: '--import=' + resolve('server/test/jira-fetch-fixture.mjs'),
    AGRIPPA_JIRA_BASE_URL: 'https://fixture.atlassian.net',
    AGRIPPA_JIRA_EMAIL: 'fixture@example.invalid',
    AGRIPPA_JIRA_API_TOKEN: 'fixture-token',
    JIRA_FIXTURE_LOG: log,
    AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0',
    AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
    AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`, AWS_REGION: 'us-east-1',
    AWS_ACCESS_KEY_ID: 'fixture-key', AWS_SECRET_ACCESS_KEY: 'fixture-secret', AWS_SESSION_TOKEN: '', AWS_BEARER_TOKEN_BEDROCK: '',
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await Promise.race([once(gateway.stdout, 'data'), once(gateway, 'exit').then(() => { throw new Error('Gateway failed to start.'); })]);
  const origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, String(output));
  api = origin + '/api/agent/plans';
}
async function stop() {
  const done = once(gateway, 'exit');
  gateway.kill();
  await done;
  gateway = null;
}
async function send(method, suffix, data, expected = 200) {
  const response = await fetch(api + suffix, {
    method, ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(20_000),
  });
  const json = await response.json();
  assert.equal(response.status, expected, JSON.stringify(json));
  return json;
}
async function finished(id) {
  for (let i = 0; i < 250; i++) {
    const { plan } = await send('GET', '/' + id);
    if (!plan.job) return plan;
    await delay(160);
  }
  assert.fail('Timed out waiting for planning job');
}
async function run(plan, op) {
  await send('POST', `/${plan.id}/${op}`, { version: plan.version }, 202);
  return finished(plan.id);
}

const issue = (key, skills, estimate = null, assignee = null) => ({ key, skills, estimate, assignee });
const input = {
  name: 'Release sprint', start: '2026-09-07', end: '2026-09-11', hoursPerDay: 8,
  members: [
    { id: 'alex', name: 'Alex', skills: ['platform'], leave: ['2026-09-07', '2026-09-09'], capacity: 100 },
    { id: 'devon', name: 'Devon', skills: ['release'], leave: [], capacity: 40 },
  ],
  issues: [issue('PLAN-1', ['platform']), issue('PLAN-2', ['unmatched'], 1, 'devon'), issue('PLAN-3', ['unknown'], 1), issue('PLAN-4', [], 1)],
  dependencies: [{ before: 'PLAN-1', after: 'PLAN-2' }, { before: 'PLAN-3', after: 'PLAN-4' }],
};
try {
  await start();
  const search = await send('POST', '/jira-search', { query: 'Find work for the release dashboard' });
  assert.deepEqual(search.issues.map(item => item.key), ['PLAN-1', 'PLAN-2']);
  await send('POST', '', { ...input, dependencies: [...input.dependencies, { before: 'PLAN-2', after: 'PLAN-1' }] }, 400);
  let { plan } = await send('POST', '', input, 201);
  const draft = plan;
  await send('GET', `/${plan.id}/jira-preview`, null, 409);
  plan = await run(plan, 'schedule');
  assert.equal(plan.error, null);
  const { assignments, unscheduled, capacityDays, usedDays } = plan.result;
  assert.equal(capacityDays, 5);
  assert.equal(usedDays, 3);
  const first = assignments.find(item => item.key === 'PLAN-1');
  const second = assignments.find(item => item.key === 'PLAN-2');
  assert.equal(first.owner, 'Alex');
  assert.equal(first.estimateSource, 'Jira');
  assert.equal(second.owner, 'Devon');
  assert.equal(second.estimateSource, 'Manual');
  assert(!first.dates.includes('2026-09-07') && !first.dates.includes('2026-09-09'));
  assert(first.dates.at(-1) < second.dates[0]);
  assert.match(unscheduled.find(item => item.key === 'PLAN-3').reason, /required skills/);
  assert.match(unscheduled.find(item => item.key === 'PLAN-4').reason, /PLAN-3/);
  await send('PATCH', '/' + plan.id, { input, version: draft.version }, 409);

  const explanationInput = once(fixture, 'fixtureScheduleExplanation');
  plan = await run(plan, 'explain');
  assert.deepEqual((await explanationInput)[0].result, plan.result);
  assert.match(plan.explanation, /3 person-days for 2 issues/);

  const { review } = await send('GET', `/${plan.id}/jira-preview`);
  assert.deepEqual(review.add, ['PLAN-1', 'PLAN-2']);
  assert.deepEqual(review.remove, []);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
  await send('POST', `/${plan.id}/publish`, { version: draft.version }, 409);
  plan = await run(plan, 'publish');
  assert.deepEqual(plan.publication.failed, ['PLAN-2']);
  plan = await run(plan, 'publish');
  assert.deepEqual(plan.publication.failed, []);
  assert.equal((await readFile(log, 'utf8')).trim().split('\n').length, 2);

  const edited = { ...input, dependencies: [], issues: [issue('PLAN-2', [], 1, 'devon')] };
  ({ plan } = await send('PATCH', '/' + plan.id, { input: edited, version: plan.version }));
  assert.equal(plan.result, null);
  plan = await run(plan, 'schedule');
  const nextReview = (await send('GET', `/${plan.id}/jira-preview`)).review;
  assert.equal(nextReview.label, review.label);
  assert.deepEqual(nextReview.remove, ['PLAN-1']);
  plan = await run(plan, 'publish');
  assert.match(await readFile(log, 'utf8'), /"key":"PLAN-1","remove"/);
  await stop();
  await start();
  const saved = (await send('GET', '/' + plan.id)).plan;
  assert.deepEqual(saved.result, plan.result);
  assert.equal(saved.publication.label, review.label);
  console.log('Passed: release Codex on simulated Bedrock, Jira search and reviewed label writes, constrained OR-Tools scheduling, explanation, version checks, retry and persistence.');
} finally {
  if (gateway && gateway.exitCode === null) await stop();
  fixture.closeAllConnections();
  fixture.close();
  await rm(root, { recursive: true, force: true });
}
