import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
const base = await mkdtemp(join(tmpdir(), 'agrippa-proposal-test-'));
const repo = join(base, 'repository');
await mkdir(repo);
const dataDir = join(base, 'data');
const path = join(repo, 'README.md');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
const fixture = createBedrockFixture().listen(0, '127.0.0.1');
await once(fixture, 'listening');
let gateway;
let origin;

async function start() {
  gateway = spawn(process.execPath, ['server/local.mjs'], {
    env: {
      ...process.env, AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: dataDir, AGRIPPA_AGENT_PORT: '0',
      NODE_OPTIONS: '--import=' + resolve('server/test/jira-fetch-fixture.mjs'),
      AGRIPPA_JIRA_BASE_URL: 'https://fixture.atlassian.net', AGRIPPA_JIRA_EMAIL: 'fixture@example.invalid',
      AGRIPPA_JIRA_API_TOKEN: 'fixture-token', JIRA_FIXTURE_LOG: join(base, 'jira-writes'),
      AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
      AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`,
      AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture-key', AWS_SECRET_ACCESS_KEY: 'fixture-secret',
      AWS_SESSION_TOKEN: '', AWS_BEARER_TOKEN_BEDROCK: '',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [line] = await Promise.race([
    once(gateway.stdout, 'data'), once(gateway, 'exit').then(() => { throw new Error('Gateway exited before listening.'); }),
  ]);
  origin = line.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, line.toString());
}

async function stop() {
  const exited = once(gateway, 'exit');
  gateway.kill();
  await exited;
  gateway = null;
}

async function send(method, suffix = '', payload, expected = 200) {
  const response = await fetch(origin + '/api/agent/proposals' + suffix, {
    method, signal: AbortSignal.timeout(10_000),
    ...(payload && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

async function waitForStage(id, stage) {
  for (let i = 0; i < 80; i++) {
    const item = (await send('GET')).proposals.find(ticket => ticket.id === id);
    if (item.stage === stage) return item;
    if (item.stage === 'Scope failed') assert.fail(item.scopeError);
    await delay(200);
  }
  assert.fail('Could not reach stage: ' + stage);
}

async function change(ticket, action, args, expected) {
  return (await send('PATCH', '/' + ticket.id, { version: ticket.version, action, ...args }, expected)).proposal;
}

try {
  await writeFile(path, 'PINNED_FIXTURE_CONTENT\n');
  git('init', '-q');
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Pinned snapshot');
  const originalRevision = git('rev-parse', 'HEAD').trim();
  await start();
  const lookup = key => send('POST', '/jira/preview', { key });
  const importIssue = (preview, context, expected) => send('POST', '/jira/import', {
    key: preview.issue.key, version: preview.version, context,
  }, expected);

  await send('POST', '/jira/preview', { key: 'bad' }, 400);
  await send('POST', '/jira/preview', { key: 'ENG-999' }, 404);
  await send('POST', '/jira/preview', { key: 'ENG-429' }, 429);
  await send('POST', '/jira/import', { key: 'ENG-123' }, 400);
  const oldPreview = await lookup('ENG-124');
  await importIssue(oldPreview, '', 409);
  assert.equal((await send('GET')).proposals.length, 0);

  const preview = await lookup('eng-123');
  assert.equal(preview.issue.key, 'ENG-123');
  assert.equal(preview.issue.status, 'To Do');
  assert.equal(preview.issue.description, 'Existing details');
  assert.equal(preview.source.revision, originalRevision);
  assert.equal((await send('GET')).proposals.length, 0);
  // The race should return one created proposal and one pointer to the same proposal.
  const importResponse = () => fetch(origin + '/api/agent/proposals/jira/import', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key: preview.issue.key, version: preview.version, context: 'Run the proposal scope fixture.' }),
  });
  const responses = await Promise.all([importResponse(), importResponse()]);
  assert.deepEqual(responses.map(item => item.status).sort(), [200, 201]);
  const results = await Promise.all(responses.map(item => item.json()));
  const imported = results[0].proposal;
  assert.equal(imported.id, results[1].proposal.id);
  assert.equal(imported.jiraIssue.url, 'https://fixture.atlassian.net/browse/ENG-123');
  assert.equal(imported.context, 'Run the proposal scope fixture.');
  assert.equal((await lookup('ENG-123')).existing.id, imported.id);
  assert.equal((await send('GET')).proposals.length, 1);
  await assert.rejects(readFile(join(base, 'jira-writes')), { code: 'ENOENT' });
  const created = (await send('POST', '', { title: 'Proposal fixture', description: 'Run the proposal scope fixture.' }, 201)).proposal;
  assert.equal(created.stage, 'Submitted');
  await change(created, 'implement', { target: 'local' }, 409);
  assert.equal(created.revision, originalRevision);
  await stop();
  await writeFile(path, 'NEW_HEAD_CONTENT\n');
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Move HEAD');
  await start();
  assert.notEqual((await send('GET')).revision, originalRevision);
  const evidence = once(fixture, 'fixtureScopeEvidence');
  const running = await change(created, 'scope', {}, 202);
  await change(created, 'scope', {}, 409);
  assert.equal(running.stage, 'Scoping');
  const reviewed = await waitForStage(created.id, 'In review');
  assert.match((await evidence)[0], /PINNED_FIXTURE_CONTENT/);
  assert.deepEqual(reviewed.files, ['README.md']);
  const fields = { scope: reviewed.scope, criteria: reviewed.criteria, risk: reviewed.risk };
  await change(running, 'approve', fields, 409);
  const revision = await change(reviewed, 'revise', { ...fields, notes: 'Describe the existing marker.' });
  assert.equal(revision.stage, 'Needs revision');
  const resubmitted = await change(revision, 'submit', fields);
  const approved = await change(resubmitted, 'approve', { ...fields, scope: 'Run the native coding fixture.' });
  assert.equal(approved.stage, 'Ready to build');
  await writeFile(join(repo, 'scratch.txt'), 'Uncommitted local file.');
  const launch = await change(approved, 'implement', { target: 'local' }, 202);
  const id = launch.implementation.sessionId;
  assert.equal((await change(approved, 'implement', { target: 'local' }, 200)).implementation.sessionId, id);
  const chatUrl = origin + '/api/agent/sessions/' + id;
  let chat;
  for (let i = 0; i < 80; i++) {
    chat = await (await fetch(chatUrl)).json();
    if (!chat.running) break;
    await delay(200);
  }
  assert.equal(chat.implementationStatus, 'completed', JSON.stringify(chat.events));
  assert.equal(chat.proposal.id, approved.id);
  assert.equal(chat.revision, originalRevision);
  assert.match(chat.events[0].prompt, /Approved implementation scope/);
  const output = await readFile(join(dataDir, 'chats', id, 'workspace', 'README.md'), 'utf8');
  assert.match(output, /PINNED_FIXTURE_CONTENT/);
  assert.match(output, /CODING_FIXTURE_CHANGE/);
  assert.doesNotMatch(output, /NEW_HEAD_CONTENT/);
  assert.equal(await readFile(path, 'utf8'), 'NEW_HEAD_CONTENT\n');
  await assert.rejects(readFile(join(dataDir, 'chats', id, 'workspace', 'scratch.txt')), { code: 'ENOENT' });
  const diff = await (await fetch(chatUrl + '/diff')).json();
  assert.match(diff.diff, /\+CODING_FIXTURE_CHANGE/);
  const apply = await fetch(chatUrl + '/apply', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: diff.version }),
  });
  assert.equal(apply.status, 409);
  assert.match((await apply.json()).error, /approved commit/);
  assert.equal((await send('GET')).proposals.find(item => item.id === approved.id).implementation.status, 'completed');

  const importedAfterRestart = await lookup('ENG-123');
  assert.equal(importedAfterRestart.existing.id, imported.id);
  assert.equal((await importIssue(importedAfterRestart, 'Different context', 200)).proposal.context, imported.context);
  await change(importedAfterRestart.existing, 'scope', {}, 202);
  assert.deepEqual((await waitForStage(imported.id, 'In review')).files, ['README.md']);
  await assert.rejects(readFile(join(base, 'jira-writes')), { code: 'ENOENT' });

  const second = (await send('POST', '', { title: 'Cancellation fixture', description: 'Please hold this run.' }, 201)).proposal;
  const started = once(fixture, 'fixtureRunStarted');
  const waiting = await change(second, 'scope', {}, 202);
  await started;
  assert.equal((await change(waiting, 'cancel')).stage, 'Submitted');

  const third = (await send('POST', '', { title: 'Restart fixture', description: 'Please hold this run.' }, 201)).proposal;
  const restarting = once(fixture, 'fixtureRunStarted');
  await change(third, 'scope', {}, 202);
  await restarting;
  await stop();
  await start();
  const recovered = (await send('GET')).proposals;
  assert.equal(recovered.find(item => item.id === created.id).implementation.sessionId, id);
  assert.equal(recovered.find(item => item.id === created.id).implementation.status, 'completed');
  assert.equal(recovered.find(item => item.id === second.id).stage, 'Submitted');
  assert.equal(recovered.find(item => item.id === third.id).stage, 'Scope failed');
  console.log('Passed: Jira import recovery and Codex scoping, persisted proposals, pinned revision, Codex evidence, approved pinned coding, stale writes, cancellation and restart recovery.');
} finally {
  if (gateway && gateway.exitCode === null) await stop();
  fixture.closeAllConnections();
  fixture.close();
  await rm(base, { recursive: true, force: true });
}
