import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-jira-analytics-'));
const repo = join(root, 'repo');
const log = join(root, 'jira-requests');
await mkdir(repo);
await writeFile(join(repo, 'README.md'), 'Analytics fixture.\n');
for (const args of [['init','-q'],['add','README.md'],['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-qm','Analytics']]) {
  execFileSync('git', args, { cwd: repo });
}
const fixture = createBedrockFixture().listen(0, '127.0.0.1');
await once(fixture, 'listening');
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
  ...process.env,
  NODE_OPTIONS: '--import=' + resolve('server/test/jira-analytics-fixture.mjs'),
  AGRIPPA_JIRA_BASE_URL: 'https://fixture.atlassian.net', AGRIPPA_JIRA_EMAIL: 'fixture@example.invalid',
  AGRIPPA_JIRA_API_TOKEN: 'fixture-token', AGRIPPA_JIRA_SPRINT_FIELD: '', AGRIPPA_JIRA_TEAM_FIELD: '', JIRA_FIXTURE_LOG: log,
  AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0',
  AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
  AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`, AWS_REGION: 'us-east-1',
  AWS_ACCESS_KEY_ID: 'fixture-key', AWS_SECRET_ACCESS_KEY: 'fixture-secret', AWS_SESSION_TOKEN: '', AWS_BEARER_TOKEN_BEDROCK: '',
}, stdio: ['ignore', 'pipe', 'inherit'] });

let api;
async function send(path, data, expected = 200) {
  const response = await fetch(api + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(65_000),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

try {
  const [output] = await Promise.race([once(gateway.stdout, 'data'), once(gateway, 'exit').then(() => { throw new Error('Gateway failed to start.'); })]);
  const origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, String(output));
  api = origin + '/api/agent/jira/analytics';
  await send('/sprints', { project: 'ENG" OR project = "OTHER' }, 400);
  await send('/reports', { project: 'ENG', sprintId: '24 OR 1' }, 400);
  const { sprints } = await send('/sprints', { project: 'eng' });
  assert.deepEqual(sprints, [{ id: '25', name: 'Sprint 25' }, { id: '24', name: 'Sprint 24' }]);
  const report = await send('/reports', { project: 'ENG' }, 201);
  assert.deepEqual(report.summary, { total: 6, comparable: 2, withinTolerance: 1, assessable: 4, compliant: 1, variance: 2 / 28 });
  assert.deepEqual(report.coverage, {
    missingEstimate: 1, zeroEstimate: 1, complete: 2, none: 1, partial: 1, unverified: 1, unavailable: 1, missingChildren: 1, subtasks: 1,
  });
  assert.deepEqual(report.groups.map(({ label, total }) => [label, total]), [['Sprint 24', 2], ['Sprint 25', 4]]);
  assert.equal(report.rows[0].loggedSeconds, 20 * 3600);
  assert.equal(report.rows[0].children.length, 2);
  assert.equal(report.rows[1].breakdown, 'noncompliant');
  assert.equal(report.rows[2].loggedSeconds, 5 * 3600);
  assert.equal(report.rows[3].breakdown, 'unavailable');
  assert.equal(report.rows[4].breakdown, 'notApplicable');
  assert(!JSON.stringify(report).includes('Private fixture worklog'));

  const initialRequests = await readFile(log, 'utf8');
  const settings = { groupBy: 'team', tolerance: 25, maxTaskHours: 12 };
  const grouped = await send(`/reports/${report.id}`, settings);
  assert.equal(grouped.summary.withinTolerance, 2);
  assert.equal(grouped.summary.compliant, 1);
  assert.equal(grouped.groups[0].label, 'Platform team');
  const explanationInput = once(fixture, 'fixtureAnalyticsExplanation');
  const toolsInput = once(fixture, 'fixtureToolDeclarations');
  const { explanation } = await send(`/reports/${report.id}/explain`, { ...settings, summary: { comparable: 9001 } });
  assert.match(explanation, /2 of 6 issues have comparable worklogs/);
  const [input] = await explanationInput;
  assert.deepEqual(input.summary, grouped.summary);
  assert.deepEqual(input.settings, settings);
  assert(input.evidence.some(row => row.key === 'ENG-1'));
  assert.doesNotMatch(JSON.stringify(input), /Private fixture|Platform team|https:|fixture-token/);
  const [tools] = await toolsInput;
  assert.doesNotMatch(JSON.stringify(tools), /exec_command|jira_search|web_search/);
  assert.equal(await readFile(log, 'utf8'), initialRequests);
  await send('/reports/00000000-0000-0000-0000-000000000000', {}, 404);

  const single = await send('/reports', { project: 'ENG', sprintId: '24' }, 201);
  assert.deepEqual(single.rows.map(row => row.key), ['ENG-1', 'ENG-2', 'ENG-5']);
  assert(single.groups.length === 1 && single.groups[0].label === 'Sprint 24');
  assert.deepEqual((await send(`/reports/${report.id}`, {})).summary, report.summary);
  const empty = await send('/reports', { project: 'EMPTY' }, 201);
  assert.equal(empty.summary.total, 0);
  const capped = await send('/reports', { project: 'BIG' }, 201);
  assert.equal(capped.summary.total, 60);
  assert.equal(capped.capped, true);
  const requestsBeforeExample = await readFile(log, 'utf8');
  const example = await send('/reports', { example: true }, 201);
  assert.equal(example.example, true);
  assert.equal(example.rows.length, 6);
  assert.equal(await readFile(log, 'utf8'), requestsBeforeExample);
  const requests = requestsBeforeExample.trim().split('\n').map(JSON.parse);
  assert(requests.some(request => request.nextPageToken));
  assert(requests.some(request => request.path.includes('ENG-1/worklog?startAt=1')));
  assert(requests.every(request => request.method === 'GET' || request.path === '/rest/api/3/search/jql'));
  console.log('Passed: Jira fixture pagination, coverage, sprint scope, weighted metrics, immutable report snapshots and release Codex explanation over simulated Bedrock.');
} finally {
  if (gateway.exitCode === null) {
    const exited = once(gateway, 'exit');
    gateway.kill();
    await exited;
  }
  fixture.closeAllConnections();
  fixture.close();
  await rm(root, { recursive: true, force: true });
}
