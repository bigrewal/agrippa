import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';
import { agentCoreFixture, fixtureArn, fixtureRevision } from './agentcore-fixture.mjs';
import { fixtureGitHubRepository, fixtureGitHubToken, fixtureProvisioningToken, hostedGitHubFixture, privateGitHubRepository, secondaryGitHubRepository } from './hosted-github-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
await access('dist/index.html');
const root = await mkdtemp(join(tmpdir(), 'agrippa-aws-dev-'));
const testPublishing = process.argv.includes('--ticket-pr');
const testAmendments = process.argv.includes('--ticket-amendments');
const testTicket = testPublishing || testAmendments || process.argv.includes('--ticket-to-code');
const testJiraWork = process.argv.includes('--jira-work');
const testCodeIndex = process.argv.includes('--code-index');
const testPlanning = process.argv.includes('--planning');
const testReviewed = process.argv.includes('--reviewed-workflows');
const testGreenfield = process.argv.includes('--greenfield');
const testKnowledgeChat = process.argv.includes('--knowledge-chat');
const testAtlassianChat = process.argv.includes('--atlassian-chat');
const testToolCatalog = process.argv.includes('--tool-catalog');
const testCodeSense = testToolCatalog || process.argv.includes('--codesense');
const needsWorker = testTicket || testJiraWork || testCodeIndex || testKnowledgeChat || testAtlassianChat || testToolCatalog;
const withAtlassian = needsWorker || testPlanning || testReviewed;
const issueFixturePath = join(root, 'jira-issue.json');
const planningFixturePath = join(root, 'planning-jira.json');
const testWorker = needsWorker || testCodeSense || testGreenfield || process.argv.includes('--agentcore');
const codeSenseLog = join(root, 'codesense.log');
const codeSenseRepository = testToolCatalog ? fixtureGitHubRepository : 'team/fixture';
const model = createBedrockFixture().listen(0, testWorker ? '0.0.0.0' : '127.0.0.1');
const fixtureAccessKey = 'fixture-task-access-key';
const fixtureSessionToken = 'fixture-task-session-token';
const taskCredentials = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
    AccessKeyId: fixtureAccessKey, SecretAccessKey: 'fixture-task-secret-key',
    Token: fixtureSessionToken, Expiration: new Date(Date.now() + 3600_000).toISOString(),
  }));
}).listen(0, '127.0.0.1');
await Promise.all([once(model, 'listening'), once(taskCredentials, 'listening')]);
const alb = 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/agrippa/0123456789abcdef';
const issuer = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_fixture';
const client = 'fixtureclient';
const publicOrigin = 'https://agrippa.example.com';
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const kid = randomUUID();
const fixtureKey = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
const signed = (sub, header = {}, profile = {}) => {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const message = encode({ kid, alg: 'ES256', signer: alb, client, iss: issuer, exp: Math.floor(Date.now() / 1000) + 900, ...header }) + '.' + encode({ ...profile, sub });
  return message + '.' + sign('sha256', Buffer.from(message), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
};
let gateway, origin;
let worker;
let github;
let mcp;
let mcpCalls = 0;
const toolDeclarations = [];
const modelRequests = [];
const fixtureEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AWS_')));
model.on('fixtureToolDeclarations', tools => toolDeclarations.push(tools));
model.on('request', req => modelRequests.push(req.headers));

async function start(codeSenseSubjects = 'codesense-owner,browser-pilot,tool-owner', indexSubjects = ['index-owner', 'browser-pilot']) {
  const imports = ['server/test/alb-keys-fixture.mjs', ...(withAtlassian ? ['server/test/atlassian-fixture.mjs'] : []),
    ...(testCodeSense ? ['server/test/codesense-http-fixture.mjs'] : []),
    ...(testToolCatalog || testReviewed ? ['server/test/hosted-jama-fixture.mjs'] : [])];
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
    ...fixtureEnvironment, NODE_OPTIONS: imports.map(path => '--import=' + JSON.stringify(resolve(path))).join(' '),
    AGRIPPA_FIXTURE_ALB_KEY: JSON.stringify(fixtureKey), AGRIPPA_RUNTIME: 'aws-dev',
    AGRIPPA_PUBLIC_ORIGIN: publicOrigin, AGRIPPA_ALB_ARN: alb, AGRIPPA_COGNITO_ISSUER: issuer,
    AGRIPPA_COGNITO_CLIENT_ID: client, AGRIPPA_COGNITO_DOMAIN: 'https://agrippa.auth.us-east-1.amazoncognito.com',
    AGRIPPA_AGENT_PORT: '0', AGRIPPA_DATA_DIR: root, AGRIPPA_REPO_DIR: join(root, 'missing'),
    AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
    AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${model.address().port}/openai/v1`,
    AWS_REGION: 'us-east-1', AWS_EC2_METADATA_DISABLED: 'true',
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null', AWS_CONFIG_FILE: '/dev/null',
    AWS_CONTAINER_CREDENTIALS_FULL_URI: `http://127.0.0.1:${taskCredentials.address().port}/credentials`,
    ...(worker && {
      AGRIPPA_AGENTCORE_RUNTIME_ARN: fixtureArn, AGRIPPA_AGENTCORE_REPOSITORY: github ? fixtureGitHubRepository : testCodeSense ? codeSenseRepository : 'fixture',
      AGRIPPA_AGENTCORE_REVISION: github?.revision ?? fixtureRevision,
      AWS_ENDPOINT_URL_BEDROCK_AGENTCORE: worker.endpoint,
    }),
    ...(testCodeSense && {
      CODESENSE_ENABLED: 'true', CODESENSE_API_URL: 'https://codesense.fixture.test/stage', CODESENSE_REGION: 'eu-west-2',
      CODESENSE_API_KEY: 'fixture-usage-plan-key', CODESENSE_REPO_NAME: 'indexed-fixture', CODESENSE_FIXTURE_LOG: codeSenseLog,
      AGRIPPA_CODESENSE_REPOSITORY: codeSenseRepository, AGRIPPA_CODESENSE_ALLOWED_SUBJECTS: codeSenseSubjects,
    }),
    ...(github && {
      AGRIPPA_GITHUB_PUBLISH_BASE: 'main', AGRIPPA_GITHUB_TOKEN: fixtureGitHubToken, AGRIPPA_GITHUB_TEST: '1',
      AGRIPPA_GITHUB_TEST_API: github.endpoint, AGRIPPA_GITHUB_TEST_REMOTE: github.remote,
    }),
    ...(testJiraWork && {
      AGRIPPA_WORKSPACE_REPOSITORIES_JSON: JSON.stringify([
        { repository: secondaryGitHubRepository, subjects: ['jira-work-owner', 'browser-pilot'] },
        { repository: 'tester/hidden-fixture', subjects: ['different-owner'] },
      ]),
      AGRIPPA_GITHUB_TEST_REPOSITORIES_JSON: JSON.stringify({ [secondaryGitHubRepository]: github.secondaryRemote }),
    }),
    ...(testCodeIndex && {
      AGRIPPA_CODE_INDEX_ENABLED: '1',
      AGRIPPA_CODE_INDEX_POLL_SECONDS: '1',
      AGRIPPA_WORKSPACE_REPOSITORIES_JSON: JSON.stringify([
        { repository: secondaryGitHubRepository, subjects: indexSubjects },
        { repository: privateGitHubRepository, subjects: ['index-admin'] },
      ]),
      AGRIPPA_GITHUB_TEST_REPOSITORIES_JSON: JSON.stringify({
        [secondaryGitHubRepository]: github.secondaryRemote,
        [privateGitHubRepository]: github.privateRemote,
      }),
    }),
    ...(testToolCatalog && {
      AGRIPPA_JAMA_SECRET_JSON: JSON.stringify({
        baseUrl: 'https://jama.fixture.test', read: { clientId: 'fixture-reader', clientSecret: 'fixture-jama-key' },
        projects: [{ id: 7, name: 'Engineering' }],
      }),
      AGRIPPA_HOSTED_MCP_TEST: '1',
      AGRIPPA_HOSTED_MCP_SECRET_JSON: JSON.stringify([{
        name: 'handbook', url: `http://127.0.0.1:${mcp.address().port}/mcp`,
        token: 'fixture-mcp-key', subjects: ['tool-owner', 'browser-pilot'], tools: ['lookup'],
      }]),
    }),
    ...(testReviewed && {
      ATLASSIAN_FIXTURE_REVIEWED: '1',
      AGRIPPA_SEMANTIC_SEARCH_ENABLED: '1',
      AWS_ENDPOINT_URL_BEDROCK_RUNTIME: `http://127.0.0.1:${model.address().port}`,
      AGRIPPA_JAMA_SECRET_JSON: JSON.stringify({
        baseUrl: 'https://jama.fixture.test',
        read: { clientId: 'fixture-reader', clientSecret: 'fixture-jama-key' },
        write: { clientId: 'fixture-writer', clientSecret: 'fixture-jama-write-key' },
        reviewSubjects: ['review-owner', 'browser-pilot'],
        projects: [{ id: 7, name: 'Engineering' }],
      }),
    }),
    ...(testGreenfield && { AGRIPPA_GREENFIELD_SECRET_JSON: JSON.stringify({
      organization: 'tester', token: fixtureProvisioningToken, subjects: ['project-owner', 'browser-pilot'],
      templates: [{ id: 'service', label: 'Service starter', repository: 'tester/template', team: 'platform' }],
    }) }),
    ...(withAtlassian && {
      ATLASSIAN_OAUTH_SECRET_JSON: JSON.stringify({ clientId: 'fixture-atlassian-client', clientSecret: 'fixture-atlassian-secret' }),
      ATLASSIAN_CALLBACK_URL: publicOrigin + '/api/agent/atlassian/callback', ATLASSIAN_FIXTURE_LOG: join(root, 'atlassian.log'),
      ...(testKnowledgeChat && { ATLASSIAN_FIXTURE_CHAT_KNOWLEDGE: '1' }),
      ...(testAtlassianChat && { ATLASSIAN_FIXTURE_AUTO_CHAT: '1' }),
      ...(testToolCatalog && { ATLASSIAN_FIXTURE_TOOL_DRAFT: '1' }),
      ...(testAmendments && { ATLASSIAN_FIXTURE_ISSUE_PATH: issueFixturePath }),
      ...(testJiraWork && { ATLASSIAN_FIXTURE_JIRA_WORK: '1' }),
      ...(testCodeIndex && { ATLASSIAN_FIXTURE_CODE_INDEX: '1' }),
      ...(testPlanning && { ATLASSIAN_FIXTURE_PLANNING_STATE: planningFixturePath, AGRIPPA_JIRA_STORY_POINTS_FIELD: 'customfield_10016' }),
    }),
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await Promise.race([once(gateway.stdout, 'data'), once(gateway, 'close').then(() => { throw new Error('Gateway failed to start.'); })]);
  origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, String(output));
}
async function stop() {
  const terminated = once(gateway, 'exit');
  gateway.kill();
  await terminated;
  gateway = null;
}

function raw(path, { jwt, data, method = 'GET', headers = {}, signal = AbortSignal.timeout(30_000) } = {}) {
  return new Promise((resolve, reject) => {
    const http = request(origin + path, {
      method, headers: {
        host: 'agrippa.example.com',
        ...(method !== 'GET' && { origin: publicOrigin }),
        ...(jwt && { 'x-amzn-oidc-data': jwt }),
        ...(data !== undefined && { 'content-type': 'application/json' }), ...headers,
      }, signal,
    }, async res => {
      const chunks = [];
      try {
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() });
      } catch (error) { reject(error); }
    });
    http.on('error', reject);
    http.end(typeof data === 'string' || Buffer.isBuffer(data) ? data : data && JSON.stringify(data));
  });
}

async function call(path, jwt, status = 200, options = {}) {
  const res = await raw(path, { jwt, ...options });
  assert.equal(res.status, status, res.text.slice(0, 500));
  return res;
}
const api = '/api/agent';
const eq = (response, expected) => assert.deepEqual(JSON.parse(response.text), expected);
const parse = response => JSON.parse(response.text);

async function connectJira(jwt, account = 'alice', siteId = 'engineering') {
  const base = api + '/atlassian';
  const method = 'POST';
  const { authorizationUrl } = parse(await call(base + '/connect', jwt, 200, { method, data: {} }));
  const state = new URL(authorizationUrl).searchParams.get('state');
  const connected = await call(base + '/callback?' + new URLSearchParams({ code: account, state }), jwt, 303);
  assert.equal(connected.headers.location, '/knowledge?atlassian=select-site');
  await call(base + '/select-site', jwt, 200, { method, data: { siteId } });
}

async function verifyTicketToCode() {
  const owner = signed('ticket-owner'), other = signed('other-user');
  await connectJira(owner);
  await connectJira(other, 'bob');
  const proposals = api + '/proposals';
  const jiraRequest = { method: 'POST', data: { key: 'ENG-41' } };
  await call(proposals + '/jira/preview', other, 404, jiraRequest);
  const preview = parse(await call(proposals + '/jira/preview', owner, 200, jiraRequest));
  assert.equal(preview.source.revision, github?.revision ?? fixtureRevision);
  const imported = parse(await call(proposals + '/jira/import', owner, 201, {
    method: 'POST', data: { key: preview.issue.key, version: preview.version },
  })).proposal;
  const route = proposals + '/' + imported.id;
  const update = (jwt, version, action, status = 200) => call(route, jwt, status, { method: 'PATCH', data: { version, ...action } }).then(parse);
  const implement = { action: 'implement', target: 'agentcore' };
  await update(other, imported.version, { action: 'scope' }, 404);
  await update(owner, imported.version, implement, 409);
  const evidence = once(model, 'fixtureScopeEvidence', { signal: AbortSignal.timeout(25_000) });
  const { proposal: scoping } = await update(owner, imported.version, { action: 'scope' }, 202);
  assert.equal(scoping.stage, 'Scoping');
  const readTicket = async jwt => (await call(proposals, jwt).then(parse)).proposals.find(ticket => ticket.id === imported.id);
  assert.equal(await readTicket(other), undefined);
  const [contents] = await evidence;
  assert.match(contents, /AgentCore worker fixture/);
  let ticket;
  for (let attempt = 0; attempt < 60; attempt++) {
    ticket = await readTicket(owner);
    if (ticket.stage !== 'Scoping') break;
    await delay(150);
  }
  assert.equal(ticket.stage, 'In review', JSON.stringify(ticket));
  assert.deepEqual(ticket.files, ['README.md']);
  assert(!worker.calls.some(item => item.operation === 'open'), 'Scoping must not start the coding process.');
  const approval = { action: 'approve', scope: 'Update the README. Please hold for steering.', criteria: ticket.criteria, risk: ticket.risk };
  await update(owner, scoping.version, approval, 409);
  const { proposal: approved } = await update(owner, ticket.version, approval);
  assert.equal(approved.stage, 'Ready to build');

  const modelStarted = once(model, 'fixtureRunStarted', { signal: AbortSignal.timeout(25_000) });
  const { proposal: running } = await update(owner, approved.version, implement, 202);
  assert.equal(running.implementation.status, 'running');
  const sessionId = running.implementation.sessionId;
  const { proposal: repeated } = await update(owner, approved.version, implement);
  assert.equal(repeated.implementation.sessionId, sessionId);
  await modelStarted;
  const chat = api + '/sessions/' + sessionId;
  const reopened = parse(await call(chat, owner));
  assert.equal(reopened.proposal.id, imported.id);
  assert.equal(reopened.running, true);
  assert(reopened.events.some(record => record.prompt?.includes(approval.scope)));
  if (github) {
    assert.deepEqual(reopened.github, { repository: fixtureGitHubRepository, branch: 'main', revision: github.revision });
    const request = { method: 'POST', data: { version: 'a'.repeat(64), title: 'ENG-41: Worker marker', body: 'Reviewed.' } };
    await call(chat + '/publish', owner, 409, request);
    assert.equal(github.drafts.length, 0);
  }
  const guidance = { method: 'POST', data: {
    requestId: reopened.activeRunId, messageId: randomUUID(), prompt: 'Change direction and run the native coding fixture.',
  } };
  await call(chat + '/steer', other, 404, guidance);
  await call(chat + '/steer', owner, 202, guidance);
  model.finishSteering();
  for (let attempt = 0; attempt < 60; attempt++) {
    ticket = await readTicket(owner);
    if (ticket.implementation.status !== 'running') break;
    await delay(150);
  }
  assert.equal(ticket.implementation.status, 'completed', JSON.stringify(ticket));
  const complete = parse(await call(chat, owner));
  assert.equal(complete.threadId, reopened.threadId);
  assert(complete.events.some(record => record.event?.type === 'steer' && record.event.itemId === guidance.data.messageId));
  assert(complete.events.some(record => record.event?.type === 'tool' && record.event.output?.includes('CODE_TEST_OK')));
  const review = parse(await call(chat + '/diff', owner));
  assert.match(review.diff, /CODING_FIXTURE_CHANGE/);
  assert.match((await call(chat + '/patch', owner)).text, /CODING_FIXTURE_CHANGE/);
  await call(chat + '/patch', other, 404);
  if (github) await verifyTicketPR({ owner, other, chat, readTicket, review });
  if (testAmendments) await verifyAmendments({ owner, other, chat, imported, readTicket, update, threadId: reopened.threadId });
  console.log('Hosted Jira fixture passed: private import, pinned scope and approval, one linked live implementation, guidance and reviewable patch.');
}

async function verifyAmendments({ owner, other, chat, imported, readTicket, update, threadId }) {
  const route = api + '/proposals/' + imported.id + '/jira-amendment/';
  const send = (operation, jwt, input, status = 200) => call(route + operation, jwt, status, { method: 'POST', data: input }).then(parse);
  const jiraState = async () => JSON.parse(await readFile(issueFixturePath, 'utf8'));
  const changeJira = async patch => writeFile(issueFixturePath, JSON.stringify({ ...await jiraState(), ...patch }));
  let ticket = await readTicket(owner);
  assert.equal((await call(api + '/jira', owner).then(parse)).writable, true);
  await send('preview', other, { version: ticket.version, instruction: '' }, 404);
  const captured = once(model, 'fixtureAmendmentInput', { signal: AbortSignal.timeout(10_000) });
  const preview = () => send('preview', owner, { version: ticket.version, instruction: 'Clarify the visible sync outcome.' });
  const approve = (review, status) => send('approve', owner, {
    version: review.ticketVersion, sourceVersion: review.sourceVersion, ...review.draft,
    requirements: 'Show the latest completed sync and its outcome.',
  }, status);
  const first = await preview();
  const [modelInput, tools] = await captured;
  assert.deepEqual(Object.keys(modelInput).sort(), ['description', 'requestedChange', 'summary']);
  assert(!tools.includes('read_repository_file') && !tools.includes('exec_command'));
  assert.match(first.draft.criteria, /shows Complete/);
  assert.equal((await jiraState()).writes, 0);
  await changeJira({ fields: { ...(await jiraState()).fields, summary: 'Updated outside Agrippa' } });
  await approve(first, 409);
  assert.equal((await jiraState()).writes, 0);

  await changeJira({ denyWrite: true });
  await approve(await preview(), 403);
  ticket = await readTicket(owner);
  assert(!ticket.pendingJiraEdit);
  assert.equal((await jiraState()).writes, 0);
  await changeJira({ denyWrite: false, loseResponse: true });
  await approve(await preview(), 502);
  ticket = await readTicket(owner);
  assert(ticket.pendingJiraEdit);
  assert.equal(ticket.stage, 'Ready to build');
  await update(owner, ticket.version, { action: 'rerun-implementation' }, 409);

  await stop();
  await start();
  const { proposal: amended } = await send('retry', owner, { version: ticket.version });
  assert.equal(amended.title, 'Show sync completion');
  assert.equal(amended.stage, 'Needs revision');
  assert.deepEqual(amended.files, []);
  const state = await jiraState();
  assert.equal(state.writes, 1);
  assert.doesNotMatch(JSON.stringify(state.fields), /README\.md|AGRIPPA_FIXTURE|risks/);
  assert.match(JSON.stringify(state.fields), /Show the latest completed sync and its outcome/);
  assert.equal(amended.implementation.sessionId, ticket.implementation.sessionId);

  await update(owner, amended.version, { action: 'scope' }, 202);
  for (let attempt = 0; attempt < 60; attempt++) {
    ticket = await readTicket(owner);
    if (ticket.stage !== 'Scoping') break;
    await delay(150);
  }
  assert.equal(ticket.stage, 'In review', JSON.stringify(ticket));
  assert.deepEqual(ticket.files, ['README.md']);
  await update(owner, ticket.version, { action: 'rerun-implementation' }, 202);
  for (let attempt = 0; attempt < 60; attempt++) {
    ticket = await readTicket(owner);
    if (ticket.implementation.status !== 'running') break;
    await delay(150);
  }
  assert.equal(ticket.implementation.status, 'completed', JSON.stringify(ticket));
  const restored = await call(chat, owner).then(parse);
  assert.equal(restored.threadId, threadId);
  assert(restored.events.some(record => record.prompt?.includes('Show the latest completed sync and its outcome.')));
  assert(restored.events.some(record => record.event?.type === 'tool' && record.event.output?.includes('AMENDMENT_TEST_OK')));
  assert.match((await call(chat + '/diff', owner).then(parse)).diff, /AMENDED_REQUIREMENTS_CHANGE/);
  assert.equal((await jiraState()).writes, 1);
  console.log('Jira amendment fixture passed: product-only draft, stale and denied edits, one confirmed update after restart, rescope and rerun in the same coding session.');
}

async function verifyTicketPR({ owner, other, chat, readTicket, review }) {
  const input = { version: review.version, title: 'ENG-41: Worker marker', body: 'Jira: https://fixture.atlassian.net/browse/ENG-41' };
  const publish = (jwt, data = input, status = 200) => call(chat + '/publish', jwt, status, { method: 'POST', data }).then(parse);
  await publish(other, input, 404);
  await publish(owner, { ...input, version: '0'.repeat(64) }, 409);
  await call(api + '/sessions/' + randomUUID() + '/publish', owner, 404, { method: 'POST', data: input });
  github.setWriteAccess(false);
  await publish(owner, input, 403);
  github.setWriteAccess(true);
  github.setBaseMoved(true);
  assert.match((await publish(owner, input, 409)).error, /base branch moved/);
  assert.deepEqual(github.remoteGit('for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/main');
  assert.equal(github.drafts.length, 0);
  github.setBaseMoved(false);

  github.setRejectPush(true);
  await publish(owner, input, 502);
  const prepared = (await call(chat, owner).then(parse)).publication;
  assert.equal(prepared.status, 'prepared');
  assert.equal(github.remoteGit('for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/main');
  github.setRejectPush(false);
  const accepted = once(github.server, 'draftAccepted', { signal: AbortSignal.timeout(20_000) });
  const first = publish(owner, input, 502);
  await Promise.race([accepted, first.then(() => { throw new Error('No draft reached GitHub.'); })]);
  await publish(owner, input, 409);
  github.loseResponse();
  await first;
  const saved = await call(chat, owner).then(parse);
  assert(!JSON.stringify(saved).includes(fixtureGitHubToken));
  assert.equal(saved.publication.status, 'pushed');
  assert.equal(saved.publication.commit, prepared.commit);
  assert.equal(saved.publication.branch, prepared.branch);
  assert.equal(github.drafts[0].title, input.title);
  assert.equal(github.drafts[0].body, input.body);
  assert.equal(github.remoteGit('rev-parse', 'main'), github.revision);
  assert.equal(github.remoteGit('diff', '--binary', github.revision, saved.publication.commit), review.diff.trimEnd());
  await call(chat, owner, 409, { method: 'DELETE' });
  await publish(owner, { ...input, body: 'Different review' }, 409);

  await stop();
  await start();
  const diffCalls = worker.calls.filter(item => item.operation === 'diff').length;
  github.setBaseMoved(true);
  const { publication } = await publish(owner);
  assert.equal(worker.calls.filter(item => item.operation === 'diff').length, diffCalls);
  assert.deepEqual(publication.pullRequest, { number: 1, url: `https://github.com/${fixtureGitHubRepository}/pull/1`, draft: true });
  assert.deepEqual((await readTicket(owner)).implementation.pullRequest, publication.pullRequest);
  assert.deepEqual((await publish(owner)).publication, publication);
  await publish(owner, { ...input, title: 'Try to create another PR' }, 409);
  assert.equal(github.drafts.length, 1);
  console.log('Hosted publication passed: exact committed diff, access and base guards, concurrent retry, restart reconciliation, and draft link on the ticket.');
}

const deploymentNote = 'The deployment worker shall show RETRY_COMPLETE_FIXTURE after retries finish.';

async function uploadDeploymentNote(jwt, text = deploymentNote) {
  const response = await call(api + '/knowledge/documents?name=Deployment%20spec.md', jwt, 201, {
    method: 'POST', data: '# Deployment retries\n' + text, headers: { 'content-type': 'application/octet-stream' },
  });
  return parse(response).document;
}

async function startToolMcpFixture() {
  mcp = createServer(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end();
    assert.equal(request.headers.authorization, 'Bearer fixture-mcp-key');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const message = JSON.parse(Buffer.concat(chunks));
    if (!Object.hasOwn(message, 'id')) return response.writeHead(202).end();
    const schema = { type: 'object', properties: {}, additionalProperties: false };
    let result;
    if (message.method === 'initialize') result = {
      protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture-handbook', version: '1' },
    };
    else if (message.method === 'tools/list') result = {
      tools: ['lookup', 'write_fixture'].map(name => ({ name, description: 'Fixture handbook ' + name, inputSchema: schema })),
    };
    else if (message.method === 'tools/call') {
      assert.equal(message.params.name, 'lookup');
      mcpCalls++;
      result = { content: [{ type: 'text', text: 'HANDBOOK_FIXTURE_RULE' }] };
    } else if (message.method === 'resources/list') {
      result = { resources: [] };
    } else if (message.method === 'resources/templates/list') {
      result = { resourceTemplates: [] };
    } else return response.writeHead(400).end();
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  }).listen(0, '127.0.0.1');
  await once(mcp, 'listening');
}

async function verifyToolCatalog() {
  const owner = signed('tool-owner'), other = signed('tool-other');
  await connectJira(owner);
  await uploadDeploymentNote(owner);
  await uploadDeploymentNote(other, 'OTHER_USER_PRIVATE_DEPLOYMENT');
  const modelId = parse(await call(api + '/status', owner)).defaultModelId;
  const send = (chat, jwt, prompt, details = {}) => call(chat + '/turns', jwt, 200, {
    method: 'POST', data: { requestId: randomUUID(), modelId, prompt, ...details },
  });
  const chat = api + '/sessions/' + randomUUID();
  const before = toolDeclarations.length;
  const result = await send(chat, owner, 'Check the uploaded spec, requirement trace, issue feedback, and handbook for deployment retries.', { mode: 'code' });
  const offered = new Set(toolDeclarations.slice(before).flat().map(tool => tool.name));
  for (const name of ['exec_command', 'list_uploaded_documents', 'search_uploaded_documents', 'read_uploaded_document_section',
    'jama_list_projects', 'jama_search', 'jama_get_item', 'jama_trace', 'github_repository', 'github_get_issue',
    'jira_search', 'jira_get_issue', 'confluence_search', 'confluence_get_page', 'query_codesense', 'draft_jira_ticket', 'mcp_handbook_lookup']) {
    assert(offered.has(name), `Missing tool ${name}. Offered: ${[...offered].join(', ')}`);
  }
  assert(!offered.has('mcp_handbook_write_fixture'));
  assert.match(result.text, /RETRY_COMPLETE_FIXTURE.*JAMA_FIXTURE_TRACE.*GITHUB_FIXTURE_FEEDBACK.*HANDBOOK_FIXTURE_RULE/);
  assert.doesNotMatch(result.text, /OTHER_USER_PRIVATE_DEPLOYMENT|JAMA_OTHER_PROJECT_PRIVATE|fixture-mcp-key|fixture-jama-read-token/);
  assert.equal(mcpCalls, 1);
  const snapshot = parse(await call(chat, owner));
  assert(snapshot.events.some(record => record.event?.citations?.some(citation => citation.source === 'documents')));
  assert(snapshot.events.some(record => record.event?.citations?.some(citation => citation.source === 'jama')));
  assert(snapshot.events.some(record => record.event?.citations?.some(citation => citation.source === 'github')));

  const otherStart = toolDeclarations.length;
  const otherResult = await send(api + '/sessions/' + randomUUID(), other, 'Read the uploaded deployment specification.');
  assert.match(otherResult.text, /OTHER_USER_PRIVATE_DEPLOYMENT/);
  assert.doesNotMatch(otherResult.text, /RETRY_COMPLETE_FIXTURE/);
  assert(!toolDeclarations.slice(otherStart).flat().some(tool => /^mcp_handbook_|^github_|^query_codesense$/.test(tool.name)));

  await send(chat, owner, 'Draft a jira ticket fixture for the worker marker.', { followup: true });
  const [{ id, version, state }] = parse(await call(api + '/jira', owner)).drafts;
  assert.equal(state, 'draft');
  assert.equal(parse(await call(api + '/jira', other)).drafts.length, 0);
  const path = api + `/jira/drafts/${chat.split('/').at(-1)}/${id}/create`;
  const create = { method: 'POST', data: { version } };
  await call(path, other, 404, create);
  const created = parse(await call(path, owner, 200, create));
  assert.equal(created.draft.issue.key, 'ENG-42');
  await call(path, owner, 409, create);
  console.log('Hosted tool catalog passed: automatic cross-source tool use, cited evidence, MCP and repository access, and owner-reviewed Jira creation.');
}

async function verifyKnowledgeChat() {
  const alice = signed('knowledge-alice'), bob = signed('knowledge-bob');
  await connectJira(alice);
  await connectJira(bob, 'bob');
  const document = await uploadDeploymentNote(alice);
  const otherNote = 'PRIVATE_OTHER_USER_RETRY_DEPLOYMENT';
  const otherDocument = await uploadDeploymentNote(bob, otherNote);
  const status = parse(await call(api + '/status', alice));
  assert.deepEqual(status.knowledgeSources, ['jira', 'confluence', 'documents']);
  const input = [];
  model.on('fixtureModelInput', value => input.push(value));
  const url = 'https://fixture.atlassian.net/wiki/spaces/ENG/pages/100/Retry+design';
  const prompt = 'Knowledge chat fixture: compare deployment retries in ENG-41, ' + url + ', and the spec.';
  const send = (chat, jwt, data) => call(chat + '/turns', jwt, 200, {
    method: 'POST', data: { requestId: randomUUID(), modelId: status.defaultModelId, ...data },
  });
  const chat = api + '/sessions/' + randomUUID();
  const answer = await send(chat, alice, { mode: 'code', prompt, sources: status.knowledgeSources });
  assert.match(answer.text, /Knowledge chat fixture answer.*\[K1\].*\[K2\].*\[K3\]/);
  const first = parse(await call(chat, alice));
  const { states, citations } = first.events.find(record => record.event?.type === 'knowledge_sources').event;
  assert.deepEqual(states, status.knowledgeSources.map(source => ({ source, status: 'found' })));
  assert.equal(citations[0].url, 'https://fixture.atlassian.net/browse/ENG-41');
  assert.equal(citations[1].url, url);
  assert.equal(citations[2].documentId, document.id);
  assert.equal(first.events.find(record => record.prompt)?.prompt, prompt);
  assert(first.threadId);
  const documentPath = citation => api + `/knowledge/documents/${citation.documentId}/sections/${citation.sectionId}`;
  assert.match((await call(documentPath(citations[2]), alice)).text, /RETRY_COMPLETE_FIXTURE/);
  await call(documentPath(citations[2]), bob, 404);
  await call(chat, bob, 404);
  assert.doesNotMatch(answer.text, /FIXTURE_PRIVATE_UPSTREAM_ERROR|"evidence":|PRIVATE_OTHER_USER/);
  const context = JSON.stringify(input[0]);
  assert.match(context, /scope fixture for the README/);
  assert.match(context, /FIXTURE_CONFIDENTIAL_DESIGN/);
  assert.match(context, /RETRY_COMPLETE_FIXTURE/);
  assert.doesNotMatch(context, /PRIVATE_OTHER_USER|FIXTURE_SCRIPT/);

  const followUp = await send(chat, alice, { followup: true, prompt: 'Run the native coding fixture and implement the change we just discussed.' });
  assert.match(followUp.text, /CODE_TEST_OK/);
  assert.equal(parse(await call(chat, alice)).threadId, first.threadId);
  assert.match((await call(chat + '/diff', alice)).text, /\+RETRY_COMPLETE_FIXTURE/);
  const codingInput = input.find(items => items.at(-1)?.role === 'user'
    && JSON.stringify(items.at(-1)).includes('implement the change we just discussed'));
  assert(codingInput?.some(item => item.role === 'assistant' && JSON.stringify(item).includes('Knowledge chat fixture answer')));
  assert(codingInput?.some(item => item.role === 'user' && JSON.stringify(item).includes('RETRY_COMPLETE_FIXTURE')));

  const keywordAnswer = await send(chat, alice, { followup: true,
    prompt: 'Deployment retries design from Jira and Confluence. Knowledge chat fixture.', sources: ['jira', 'confluence'] });
  assert.match(keywordAnswer.text, /\[K4\].*\[K5\]/);
  const latest = parse(await call(chat, alice)).events.findLast(record => record.event?.type === 'knowledge_sources').event;
  assert.deepEqual(latest.citations.map(item => item.source), ['jira', 'confluence']);

  const otherChat = api + '/sessions/' + randomUUID();
  const limited = await send(otherChat, bob, { prompt, sources: status.knowledgeSources });
  const other = parse(await call(otherChat, bob));
  const retrieved = other.events.find(record => record.event?.type === 'knowledge_sources').event;
  assert.deepEqual(retrieved.states.map(item => item.status), ['empty', 'unavailable', 'found']);
  assert.equal(retrieved.citations.length, 1);
  assert.equal(retrieved.citations[0].documentId, otherDocument.id);
  assert.doesNotMatch(limited.text, /FIXTURE_PRIVATE_UPSTREAM_ERROR|RETRY_COMPLETE_FIXTURE|FIXTURE_CONFIDENTIAL_DESIGN/);
  const previous = other.events.find(record => record.prompt).requestId;
  const edited = await send(otherChat, bob, { editOf: previous, prompt: prompt + ' Clarify the result.' });
  assert.match(edited.text, /"status":"completed"/);
  assert.match(edited.text, /\[K1\]/);
  assert.equal(parse(await call(otherChat, bob)).events.filter(record => record.event?.type === 'knowledge_sources').length, 1);
  console.log('Knowledge chat passed: Jira, Confluence and document citations, permission isolation, edit and re-run, and a Codex patch in the same thread.');
}

async function verifyAtlassianChat() {
  const alice = signed('auto-alice'), bob = signed('auto-bob'), jiraOnly = signed('auto-jira-only');
  await connectJira(alice);
  await connectJira(bob, 'bob');
  await connectJira(jiraOnly, 'alice', 'jira-only');
  assert.equal(parse(await call(api + '/atlassian', jiraOnly)).jiraWrite, false);
  const modelId = parse(await call(api + '/status', alice)).defaultModelId;
  const chatPath = () => api + '/sessions/' + randomUUID();
  const prompt = 'What does ENG-41 require, and why did the retry design change?';
  const send = async (chat, jwt, options = {}) => {
    const result = await call(chat + '/turns', jwt, 200, {
      method: 'POST', data: { requestId: randomUUID(), prompt, modelId, ...options },
    });
    const events = result.text.trim().split('\n').map(JSON.parse);
    assert.equal(events.at(-1).status, 'completed', result.text);
    return events;
  };
  const citations = events => [...new Map(events.filter(event => event?.type === 'knowledge_sources')
    .flatMap(event => event.citations.map(citation => [citation.id, citation]))).values()];
  const finalText = events => events.findLast(event => event.type === 'message')?.text;
  const log = async () => (await readFile(join(root, 'atlassian.log'), 'utf8')).trim().split('\n').map(JSON.parse);
  const calls = async () => (await log()).filter(entry => entry.path?.startsWith('/ex/'));

  const chat = chatPath();
  const allowed = await send(chat, alice, { mode: 'code' });
  assert.match(finalText(allowed), /ENG-41.*\[K1\].*FIXTURE_CONFIDENTIAL_DESIGN.*\[K2\]/);
  assert.deepEqual(citations(allowed).map(({ id, url, location }) => ({ id, url, location })), [
    { id: 'K1', url: 'https://fixture.atlassian.net/browse/ENG-41', location: 'ENG-41' },
    { id: 'K2', url: 'https://fixture.atlassian.net/wiki/spaces/ENG/pages/100/Retry+design', location: 'Page version 7' },
  ]);
  assert.doesNotMatch(JSON.stringify(allowed), /fixture-atlassian-token|FIXTURE_SCRIPT/);
  const opened = parse(await call(chat, alice));
  assert.deepEqual(citations(opened.events.map(record => record.event)), citations(allowed));
  assert.equal(opened.events.find(record => record.prompt).sources, undefined);
  await call(chat, bob, 404);

  const followup = await send(chat, alice, { followup: true, prompt: 'Find the worker marker issue and read the retry design.' });
  assert.match(finalText(followup), /\[K3\].*\[K4\]/);
  assert.equal(parse(await call(chat, alice)).threadId, opened.threadId);
  assert.equal((await calls()).filter(entry => entry.account === 'alice').length, 6);

  const denied = await send(chatPath(), bob, { hostedOwner: 'auto-alice' });
  assert.equal(finalText(denied), 'Jira issue unavailable. Confluence page unavailable.');
  assert.deepEqual(citations(denied), []);
  assert.doesNotMatch(JSON.stringify(denied), /FIXTURE_CONFIDENTIAL_DESIGN|FIXTURE_PRIVATE_UPSTREAM_ERROR|Retry\+design/);
  assert.equal((await calls()).filter(entry => entry.account === 'bob').length, 3);

  const limited = await send(chatPath(), jiraOnly);
  assert.match(finalText(limited), /ENG-41.*\[K1\].*Confluence page unavailable/);
  assert.deepEqual(citations(limited).map(item => item.url), ['https://jira-only.atlassian.net/browse/ENG-41']);
  assert.equal((await calls()).filter(entry => entry.path.includes('/jira-only/')).length, 1);
  const beforeDisconnect = (await calls()).length;
  await call(api + '/atlassian/disconnect', alice, 200, { method: 'POST', data: {} });
  const disconnected = await send(chat, alice, { followup: true });
  assert.equal(finalText(disconnected), 'Jira issue unavailable. Confluence page unavailable.');
  assert.deepEqual(citations(disconnected), []);
  assert.equal((await calls()).length, beforeDisconnect);

  const unrelated = await send(chatPath(), bob, { prompt: 'Hello' });
  assert.deepEqual(citations(unrelated), []);
  assert.equal((await calls()).length, beforeDisconnect);
  console.log('Hosted Atlassian chat passed: automatic Jira issue lookup and search, Confluence search and read, persisted citations, caller permissions, and disconnect.');
}

async function verifyCodeSense() {
  const owner = signed('codesense-owner'), other = signed('codesense-other');
  const status = parse(await call(api + '/status', owner));
  const publicStatus = parse(await call(api + '/status', other));
  assert.equal(status.repository, codeSenseRepository);
  assert.equal(publicStatus.repository, '');
  assert.equal(publicStatus.codingWorker, undefined);
  const chat = api + '/sessions/' + randomUUID();
  const otherChat = api + '/sessions/' + randomUUID();
  const prompt = 'Where does the gateway start in this repository?';
  const send = (path, jwt, prompt, opts = {}, expected = 200) => call(path + '/turns', jwt, expected, {
    method: 'POST', data: { requestId: randomUUID(), modelId: status.defaultModelId, prompt, ...opts },
  });
  const forbidden = await send(otherChat, other, prompt, { mode: 'code' }, 403);
  assert.doesNotMatch(forbidden.text, /indexed-fixture/);
  const before = toolDeclarations.length;
  const general = await send(otherChat, other, prompt);
  assert.doesNotMatch(general.text, /CODESENSE_FIXTURE_ENTRY|indexed-fixture/);
  assert(!toolDeclarations.slice(before).flat().some(tool => tool.name === 'query_codesense'));
  await assert.rejects(readFile(codeSenseLog), { code: 'ENOENT' });
  assert.equal(worker.calls.length, 0);

  const answer = await send(chat, owner, prompt, { mode: 'code' });
  assert.match(answer.text, /CodeSense found CODESENSE_FIXTURE_ENTRY in src\/entry\.js:7/);
  assert.match(answer.text, /Querying CodeSense/);
  const persisted = parse(await call(chat, owner));
  assert(persisted.threadId);
  await call(chat, other, 404);
  const calls = async () => (await readFile(codeSenseLog, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(await calls(), [
    { method: 'GET', path: '/stage/svc/repos' },
    { method: 'POST', path: '/stage/svc/stateless/chat', payload: { message: prompt, repo_name: 'indexed-fixture' } },
  ]);
  const rejected = await send(chat, owner, 'Ask the CodeSense fixture for the restricted repo.', { followup: true });
  assert.doesNotMatch(rejected.text, /CODESENSE_FIXTURE_ENTRY|fixture-private-error-and-key/);
  assert.equal((await calls()).length, 2);
  const fallback = await send(chat, owner, 'CodeSense fixture unauthorized response fallback.', { followup: true });
  assert.match(fallback.text, /The checkout documents the AgentCore worker fixture/);
  assert.doesNotMatch(fallback.text, /fixture-private-error-and-key/);
  assert.equal(parse(await call(chat, owner)).threadId, persisted.threadId);

  await stop();
  await start('browser-pilot');
  assert.equal(parse(await call(api + '/status', owner)).codingWorker, undefined);
  await call(chat, owner, 404);
  await send(chat, owner, prompt, { followup: true }, 404);
  assert.equal((await calls()).length, 3);
  console.log('Hosted CodeSense passed: automatic lookup, repository binding, denied and revoked users, rejected alternate index, and checkout fallback.');
}

async function verifyAgentCore() {
  const amy = signed('amy'), joe = signed('joe');
  const status = parse(await call(api + '/status', amy));
  assert.equal(status.codingWorker, 'agentcore');
  assert.equal(status.revision, fixtureRevision);
  const chatId = randomUUID();
  const chat = api + '/sessions/' + chatId;
  const requestId = randomUUID();
  const data = { requestId, mode: 'code', modelId: status.defaultModelId, prompt: 'Please hold for steering.' };
  const turn = (jwt, payload, status = 200) => call(chat + '/turns', jwt, status, { method: 'POST', data: payload });
  await turn(amy, { ...data, repositoryPath: '/unapproved' }, 403);
  const browser = new AbortController();
  const modelStarted = once(model, 'fixtureRunStarted', { signal: AbortSignal.timeout(25_000) });
  const stream = raw(chat + '/turns', { jwt: amy, method: 'POST', data, signal: browser.signal });
  await Promise.race([modelStarted, stream.then(result => { throw new Error(result.text); })]);
  browser.abort();
  await assert.rejects(stream);

  const reopened = parse(await call(chat, amy));
  assert.equal(reopened.running, true);
  assert.equal(reopened.activeRunId, requestId);
  assert.equal(reopened.worker, 'agentcore');
  assert(reopened.threadId);
  assert(!Object.hasOwn(reopened, 'runtimeSessionId'));
  assert(parse(await call(api + '/sessions', amy)).sessions.some(item => item.id === chatId && item.running));
  const guidance = { method: 'POST', data: { requestId, messageId: randomUUID(), prompt: 'Change direction and answer the new request.' } };
  await call(chat, joe, 404);
  await call(chat + '/steer', joe, 404, guidance);
  await call(chat + '/steer', amy, 202, guidance);
  model.finishSteering();
  let result;
  for (let attempt = 0; attempt < 30; attempt++) {
    result = parse(await call(chat, amy));
    if (!result.running) break;
    await delay(200);
  }
  assert.equal(result.running, false);
  assert(result.events.some(({ event }) => event?.type === 'steer' && event.itemId === guidance.data.messageId));
  assert(result.events.some(({ event }) => event?.type === 'message' && event.text.includes('new direction')));
  assert.equal(result.threadId, reopened.threadId);

  const coding = await turn(amy, { requestId: randomUUID(), prompt: 'Run the native coding fixture.', followup: true });
  assert.match(coding.text, /CODE_TEST_OK/);
  const diff = () => call(chat + '/diff', amy).then(parse);
  assert.match((await diff()).diff, /CODING_FIXTURE_CHANGE/);
  await call(chat + '/patch', joe, 404);
  await stop();
  assert(worker.calls.some(item => item.operation === 'stop'));
  await start();
  const continued = await turn(amy, { requestId: randomUUID(), prompt: 'Please answer this follow-up.', followup: true });
  assert.match(continued.text, /"status":"completed"/);
  assert.equal(parse(await call(chat, amy)).threadId, reopened.threadId);
  assert.match((await diff()).diff, /CODING_FIXTURE_CHANGE/);
  assert.equal(new Set(worker.calls.map(item => item.id)).size, 1);
  assert.notEqual(worker.calls[0].id, chatId);
  assert(modelRequests.some(headers => headers.authorization?.includes('Credential=fixture-worker-access-key/')));
  console.log('AgentCore fixture passed: signed user/session routing, cross-user denial, disconnect and steer, persisted checkout and thread after gateway restart.');
}

async function verifyJiraWork() {
  const owner = signed('jira-work-owner');
  const other = signed('jira-work-other');
  const assigned = api + '/jira/assigned';
  const work = api + '/jira/work';
  const post = data => ({ method: 'POST', data });
  const send = (chat, jwt, prompt, status, extras = {}) => call(chat + '/turns', jwt, status ?? 200, post({
    mode: 'code', requestId: randomUUID(), prompt, ...extras,
  }));
  async function completed(chat) {
    for (let i = 0; i < 100; i++) {
      const transcript = parse(await call(chat, owner));
      if (!transcript.running) {
        assert.equal(transcript.events.at(-1).event.status, 'completed', JSON.stringify(transcript.events.slice(-5)));
        return transcript;
      }
      await delay(200);
    }
    assert.fail('Linked Jira session did not complete.');
  }

  await call(assigned, owner, 401);
  await connectJira(owner);
  await connectJira(other, 'bob');
  const first = parse(await call(assigned, owner));
  assert.deepEqual(first.issues.map(issue => issue.key), ['ENG-41']);
  assert.deepEqual(parse(await call(assigned + '?cursor=' + first.nextPageToken, owner)).issues.map(issue => issue.key), ['ENG-42']);
  assert.deepEqual(parse(await call(assigned, other)).issues.map(issue => issue.key), ['ENG-43']);
  await call(work, other, 404, post({ key: 'ENG-41' }));
  await send(api + '/sessions/' + randomUUID(), other, 'Start work on ENG-41.', 404);
  const denied = once(model, 'fixtureDeniedRepository', { signal: AbortSignal.timeout(20_000) });
  const launches = await Promise.all([raw(work, { jwt: owner, ...post({ key: 'ENG-41' }) }), raw(work, { jwt: owner, ...post({ key: 'ENG-41' }) })]);
  assert.deepEqual(launches.map(result => result.status).sort(), [200, 201]);
  const { sessionId } = parse(launches[0]);
  assert.equal(parse(launches[1]).sessionId, sessionId);
  const chat = api + '/sessions/' + sessionId;
  const [deniedRepo] = await denied;
  assert.match(JSON.stringify(deniedRepo), /do not have workspace access/);
  assert(!github.requests.some(path => path.includes('hidden-fixture')));
  const initial = await completed(chat);
  assert.equal(initial.jiraWork.key, 'ENG-41');
  assert(initial.threadId);
  assert(initial.events.some(({ event }) => event?.type === 'knowledge_sources' && event.citations.some(cite => cite.location === 'ENG-41')));
  assert.equal(initial.repositories?.length, 1, JSON.stringify(initial.events.slice(-12)));
  const [repository] = initial.repositories;
  assert.equal(repository.repository, secondaryGitHubRepository);
  assert.equal(repository.revision, github.repositories.get(secondaryGitHubRepository).revision);
  assert(!('path' in repository) && !('baseline' in repository));
  assert.equal(parse(await call(assigned, owner)).issues[0].sessionId, sessionId);
  await call(chat, other, 404);
  await call(chat + '/patch?repository=' + repository.id, other, 404);
  const primaryPatch = () => call(chat + '/diff', owner).then(parse);
  const servicePatch = () => call(chat + '/diff?repository=' + repository.id, owner).then(parse);
  const primary = await primaryPatch();
  const secondary = await servicePatch();
  assert.match(primary.diff, /PRIMARY_FIXTURE_CHANGE/);
  assert.doesNotMatch(primary.diff, /SECONDARY_FIXTURE_CHANGE/);
  assert.match(secondary.diff, /SECONDARY_FIXTURE_CHANGE/);
  assert.doesNotMatch(secondary.diff, /PRIMARY_FIXTURE_CHANGE|\.git\/|hosted-fixture-token/);
  assert.equal((await call(chat + '/patch?repository=' + repository.id, owner)).text, secondary.diff);
  await call(chat + '/diff?repository=' + randomUUID(), owner, 404);
  await call(chat + '/publish', owner, 409, post({ repositoryId: repository.id, version: primary.version, title: 'Wrong patch', body: '' }));
  const published = parse(await call(chat + '/publish', owner, 200, post({
    repositoryId: repository.id, version: secondary.version, title: 'Reviewed service change', body: 'ENG-41',
  }))).publication;
  assert.equal(published.pullRequest.url, 'https://github.com/' + secondaryGitHubRepository + '/pull/1');
  assert.equal(github.drafts[0].base.repo.full_name, secondaryGitHubRepository);
  const publishedChange = github.repositories.get(secondaryGitHubRepository).git('show', '--format=', published.commit);
  assert.match(publishedChange, /SECONDARY_FIXTURE_CHANGE/);
  assert.doesNotMatch(publishedChange, /PRIMARY_FIXTURE_CHANGE/);
  assert.equal((await completed(chat)).publication, undefined);

  const promptedId = randomUUID();
  const prompted = api + '/sessions/' + promptedId;
  const direct = await send(prompted, owner, 'Let’s begin work on ENG-42.');
  assert.match(direct.text, /"type":"jira_work"/);
  assert.equal(parse(await call(work, owner, 200, post({ key: 'ENG-42' }))).sessionId, promptedId);
  const duplicate = await send(api + '/sessions/' + randomUUID(), owner, 'Start work on ENG-41.');
  assert.match(duplicate.text, new RegExp('"type":"open_jira_work","sessionId":"' + sessionId + '"'));
  const inferred = api + '/sessions/' + randomUUID();
  const natural = await send(inferred, other, 'Please pick up ENG-43 for implementation.');
  assert.match(natural.text, /"type":"jira_work"/);
  assert.equal(parse(await call(inferred, other)).jiraWork.key, 'ENG-43');
  await call(inferred, owner, 404);

  const started = once(model, 'fixtureRunStarted', { signal: AbortSignal.timeout(20_000) });
  const requestId = randomUUID();
  const stream = send(chat, owner, 'Please hold for steering.', 200, { requestId, followup: true });
  await started;
  assert.equal(parse(await call(chat, owner)).activeRunId, requestId);
  const guidance = { requestId, messageId: randomUUID(), prompt: 'Change direction and confirm the reviewed repositories.' };
  await call(chat + '/steer', owner, 202, post(guidance));
  model.finishSteering();
  assert.match((await stream).text, /I followed the new direction/);
  await stop();
  await start();
  assert.equal(parse(await call(chat, owner)).threadId, initial.threadId);
  assert.equal((await servicePatch()).diff, secondary.diff);
  const resumed = await send(chat, owner, 'Open tester/service-fixture again.', 200, { followup: true });
  assert.match(resumed.text, new RegExp(repository.id));
  assert.equal((await completed(chat)).threadId, initial.threadId);
  assert.equal(worker.calls.filter(item => item.operation === 'repository_checkout').length, 1);
  console.log('Jira work fixture passed: user-scoped tickets and pagination, button/chat linking, steer and resume, authorized multi-repo checkout, isolated patches and reviewed draft PR.');
}

async function verifyCodeIndex() {
  const owner = signed('index-owner'), other = signed('index-other'), admin = signed('index-admin');
  await connectJira(owner);
  const directory = join(root, 'code-index');
  for (let attempt = 0; ; attempt++) {
    const files = await readdir(directory).catch(() => []);
    if (files.filter(file => file.endsWith('.json')).length === 3) break;
    if (attempt === 80) assert.fail('The three fixture repositories were not indexed.');
    await delay(100);
  }
  const search = async (caller, prompt) => {
    const chat = api + '/sessions/' + randomUUID();
    const observed = once(model, 'fixtureCodeIndexResult', { signal: AbortSignal.timeout(20_000) });
    await call(chat + '/turns', caller, 200, {
      method: 'POST', data: { requestId: randomUUID(), prompt, mode: 'ask' },
    });
    const [result] = await observed;
    return { chat, result };
  };
  const unapproved = await search(other, 'Index fixture: retrySettlement.');
  assert.doesNotMatch(unapproved.result, /service-fixture|retrySettlement|private-fixture/);
  const guessed = await search(owner, `Index fixture: classifiedOverride in ${privateGitHubRepository}.`);
  assert.doesNotMatch(guessed.result, /private-fixture|classifiedOverride/);
  assert.match((await search(admin, 'Index fixture: classifiedOverride.')).result, /private-fixture.*\/src\/private\.ts#L1/);
  const reviewed = await search(owner, 'Index fixture: retrySettlement.');
  assert.match(reviewed.result, /service-fixture.*\/src\/retry\.ts#L1/);
  assert.doesNotMatch(reviewed.result, /private-fixture/);
  const linked = parse(await call(api + '/jira/work', owner, 201, { method: 'POST', data: { key: 'ENG-41' } }));
  const route = api + '/sessions/' + linked.sessionId;
  let session;
  for (let attempt = 0; attempt < 150; attempt++) {
    session = parse(await call(route, owner));
    if (!session.running) break;
    await delay(120);
  }
  assert.equal(session.events.at(-1).event.status, 'completed');
  assert.equal(session.repositories?.[0]?.repository, secondaryGitHubRepository);
  assert.match(JSON.stringify(session.events), /Found and verified retrySettlement \[K2\]/);
  const expected = `https://github.com/${secondaryGitHubRepository}/blob/${github.repositories.get(secondaryGitHubRepository).revision}/src/retry.ts#L1`;
  assert(session.events.some(({ event }) => event?.type === 'knowledge_sources' && event.citations.some(citation => citation.url === expected)));
  assert.doesNotMatch(JSON.stringify(session), /private-fixture|classifiedOverride|indexedRepositories/);

  await stop();
  await start(undefined, ['browser-pilot']);
  await call(reviewed.chat, owner, 404);
  await call(route, owner, 404);
  console.log('Hosted code index fixture passed: Jira requirements found the authorized repo, Codex opened it and verified the symbol, and repo grants controlled search and chat replay.');
}

const reviewTurn = (jwt, id, prompt) => call(api + '/sessions/' + id + '/turns', jwt, 200, {
  method: 'POST', data: { requestId: randomUUID(), prompt, mode: 'ask' },
});

async function verifyGreenfield() {
  const owner = signed('project-owner'), other = signed('project-other');
  const changes = api + '/changes';
  const post = data => ({ method: 'POST', data });
  const input = { templateId: 'service', name: 'new-service', description: 'Fixture project' };
  await call(changes, other, 403, post(input));
  const draft = parse(await call(changes, owner, 201, post(input))).change;
  assert.equal(draft.status, 'pending');
  assert.equal(github.project.creates, 0);
  const applied = parse(await call(changes + '/' + draft.id, owner, 200, post({ version: draft.version, action: 'approve' }))).change;
  assert.equal(applied.status, 'applied', JSON.stringify(applied));
  assert.equal(applied.result.repository, 'tester/new-service');
  assert.equal(github.project.team, 'platform');
  assert.equal(github.project.creates, 1);
  await stop();
  await start();
  const open = (jwt, id) => call(api + '/sessions/' + id + '/turns', jwt, 200, post({
    mode: 'code', requestId: randomUUID(), prompt: 'Open tester/new-service in this session and summarize the project structure.',
  }));
  assert.doesNotMatch((await open(other, randomUUID())).text, /"type":"workspace_repository"/);
  const chat = randomUUID();
  assert.match((await open(owner, chat)).text, /The new repository is open in Codex/);
  assert.equal(parse(await call(api + '/sessions/' + chat, owner)).repositories[0].repository, 'tester/new-service');
  console.log('Hosted greenfield fixture passed: approved private repo and team, persistent repository grant, and Codex checkout.');
}

async function uploadReviewDocument(jwt) {
  const file = join(root, 'fixture-figure.docx');
  execFileSync('python3', ['-c', `
import struct, sys, zipfile, zlib
def chunk(kind, data):
    return struct.pack("!I", len(data)) + kind + data + struct.pack("!I", zlib.crc32(kind + data))
png = bytes.fromhex("89504e470d0a1a0a") + chunk(b"IHDR", struct.pack("!IIBBBBB", 2, 2, 8, 2, 0, 0, 0))
png += chunk(b"IDAT", zlib.compress(bytes(14))) + chunk(b"IEND", b"")
with zipfile.ZipFile(sys.argv[1], "w") as archive:
    archive.writestr("word/document.xml", """<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>The system uses a switchover unit.</w:t><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r></w:p></w:body></w:document>""")
    archive.writestr("word/_rels/document.xml.rels", """<Relationships><Relationship Id="rId1" Target="media/image1.png" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"/></Relationships>""")
    archive.writestr("word/media/image1.png", png)
`, file]);
  return parse(await call(api + '/knowledge/documents?name=Runbook.docx', jwt, 201, { method: 'POST',
    headers: { 'content-type': 'application/octet-stream' }, data: await readFile(file) })).document;
}

async function verifyReviewedWorkflows() {
  const owner = signed('review-owner'), recipient = signed('review-recipient'), other = signed('review-stranger');
  const changes = api + '/changes', documents = api + '/knowledge/documents';
  const post = data => ({ method: 'POST', data });
  await connectJira(owner);
  const jira = await reviewTurn(owner, randomUUID(), 'Propose the Jira fixture change.');
  assert.match(jira.text, /"type":"external_change"/);
  const jama = await reviewTurn(owner, randomUUID(), 'Propose the Jama fixture change.');
  assert.match(jama.text, /"type":"external_change"/);
  const proposed = parse(await call(changes, owner)).changes;
  assert.equal(proposed.length, 2);
  assert.equal(proposed.find(item => item.system === 'jira').changes[0].before, 'Original Jira summary');
  assert.equal(proposed.find(item => item.system === 'jama').changes[0].before, 'Retry requirements');
  eq(await call(changes, other), { changes: [], templates: [] });
  for (const proposal of proposed) {
    assert.equal(proposal.status, 'pending');
    const decision = post({ version: proposal.version, action: 'approve' });
    await call(changes + '/' + proposal.id, other, 404, decision);
    assert.equal(parse(await call(changes + '/' + proposal.id, owner, 200, decision)).change.status, 'applied');
  }
  const document = await uploadReviewDocument(owner);
  assert.equal(document.figures.length, 1);
  assert(!('data' in document.figures[0]));
  const figurePath = `${documents}/${document.id}/figures/1`;
  const textPath = `${documents}/${document.id}/sections/1`;
  const manager = `${documents}/${document.id}/sharing`;
  await call(figurePath, other, 404);
  await call(textPath, recipient, 404);
  const invite = parse(await call(manager, owner, 200, post({ action: 'invite' }))).invite;
  await call(documents + '/join', recipient, 200, post({ code: invite }));
  const access = parse(await call(documents, recipient)).documents;
  assert.deepEqual(access.map(item => [item.id, item.shared]), [[document.id, true]]);
  assert.equal((await call(figurePath, recipient)).headers['content-type'], 'image/png');
  await call(manager, recipient, 404, post({ action: 'revoke' }));
  const prepared = join(root, 'semantic-search');
  for (let attempt = 0; ; attempt++) {
    if ((await readdir(prepared).catch(() => [])).some(file => file.endsWith('.json'))) break;
    if (attempt === 60) assert.fail('Fixture semantic index did not become ready.');
    await delay(100);
  }
  const semanticChat = randomUUID();
  assert.match((await reviewTurn(recipient, semanticChat, 'Find backup equipment in the shared documents.')).text, /switchover unit \[K1\]/);
  assert.doesNotMatch((await reviewTurn(other, randomUUID(), 'Find backup equipment in the shared documents.')).text, /switchover unit/);
  const figureChat = randomUUID();
  const vision = once(model, 'fixtureDocumentFigure', { signal: AbortSignal.timeout(15_000) });
  const cited = await reviewTurn(recipient, figureChat, `Inspect the figure in document ${document.id}.`);
  assert.match(cited.text, /"figureId":"1"/);
  assert.equal((await vision)[0], true);
  await call(manager, owner, 200, post({ action: 'revoke' }));
  await call(figurePath, recipient, 404);
  await call(textPath, recipient, 404);
  await call(api + '/sessions/' + semanticChat, recipient, 404);
  await call(api + '/sessions/' + figureChat, recipient, 404);
  await call(documents + '/join', other, 404, post({ code: invite }));
  console.log('Hosted core workflow fixture passed: Codex approval proposals, Jira/Jama writes, document invitation, semantic evidence, figure citations and revocation.');
}

const planningMember = { id: 'alex', name: 'Alex', capacity: 90, skills: ['platform'], leave: ['2026-09-07'] };
const planningInput = {
  name: 'Release sprint', start: '2026-09-07', end: '2026-09-18', hoursPerDay: 8,
  members: [planningMember], estimateMissing: true, storyPointHours: 3,
  issues: ['PLAN-1', 'PLAN-2', 'PLAN-3', 'PLAN-4', 'PLAN-5'].map(key => ({
    key, estimate: key === 'PLAN-2' ? 1.375 : null, skills: ['platform'], assignee: 'alex',
  })),
  dependencies: [{ before: 'PLAN-1', after: 'PLAN-2' }],
};

async function verifyPlanning() {
  const alice = signed('planner-alice'), bob = signed('planner-bob'), stranger = signed('planner-stranger');
  const plans = api + '/plans', rosters = plans + '/rosters';
  const post = data => ({ method: 'POST', data });
  const patch = data => ({ method: 'PATCH', data });
  const get = (path, jwt) => call(path, jwt).then(parse);
  await connectJira(alice);
  await connectJira(bob, 'bob');
  const saved = parse(await call(rosters, alice, 201, post({ name: 'Platform', members: [planningMember] }))).roster;
  const rosterPath = rosters + '/' + saved.id;
  eq(await call(rosters, bob), { rosters: [] });
  await call(rosterPath, bob, 404, patch({ version: saved.version, name: 'Denied', members: [planningMember] }));
  const invitation = parse(await call(rosterPath + '/share', alice, 200, post({ version: saved.version, action: 'invite' }))).roster;
  assert(invitation.invite.code);
  const shared = parse(await call(rosters + '/join', bob, 200, post({ code: invitation.invite.code }))).roster;
  assert.equal(shared.editable, false);
  assert(!('invite' in shared));
  assert.deepEqual(shared.members, [planningMember]);
  eq(await call(rosters, stranger), { rosters: [] });
  await call(rosterPath + '/share', bob, 404, post({ version: shared.version, action: 'revoke' }));
  await call(rosterPath, alice, 409, patch({ version: invitation.version, name: 'Stale', members: [planningMember] }));
  const reused = parse(await call(plans, bob, 201, post({ ...planningInput, members: shared.members }))).plan;
  const reusedPath = plans + '/' + reused.id;
  const roster = (await get(rosters, alice)).rosters[0];
  await call(rosterPath + '/share', alice, 200, post({ version: roster.version, action: 'revoke' }));
  await call(rosters + '/join', stranger, 404, post({ code: invitation.invite.code }));
  eq(await call(rosters, bob), { rosters: [] });
  assert.deepEqual((await get(reusedPath, bob)).plan.input.members, [planningMember]);
  await call(reusedPath, alice, 404);

  const seeded = parse(await call(plans, alice, 201, post(planningInput))).plan;
  const path = plans + '/' + seeded.id;
  async function finish() {
    for (let attempt = 0; attempt < 120; attempt++) {
      const { plan } = await get(path, alice);
      if (!plan.job) return plan;
      await delay(120);
    }
    assert.fail('Planning operation did not complete.');
  }
  const proposed = once(model, 'fixturePlanningEstimates', { signal: AbortSignal.timeout(15_000) });
  await call(path + '/schedule', alice, 202, post({ version: seeded.version }));
  assert.deepEqual((await proposed)[0].issues.map(issue => issue.key), ['PLAN-3', 'PLAN-5']);
  const scheduled = await finish();
  assert.equal(scheduled.error, null);
  const assignments = new Map(scheduled.result.assignments.map(item => [item.key, item]));
  assert.deepEqual([...assignments.values()].map(item => [item.key, item.estimateSource]).sort(),
    [['PLAN-1', 'Jira'], ['PLAN-2', 'Manual'], ['PLAN-3', 'Codex'], ['PLAN-4', 'Story points'], ['PLAN-5', 'Default']]);
  assert.equal(assignments.get('PLAN-4').estimate, .75);
  assert(assignments.get('PLAN-1').dates.at(-1) < assignments.get('PLAN-2').dates[0]);
  assert(scheduled.result.estimateWarning);
  await call(path + '/jira-preview', bob, 404);
  const { review } = await get(path + '/jira-preview', alice);
  assert.deepEqual(review.estimates.map(({ key, currentSeconds, proposedSeconds }) => [key, currentSeconds, proposedSeconds]),
    [['PLAN-2', null, 39_600], ['PLAN-3', null, 21_600]]);
  const state = async () => JSON.parse(await readFile(planningFixturePath, 'utf8'));
  assert.deepEqual((await state()).writes, []);
  await call(path + '/publish', alice, 400, post({ version: review.version, estimateReviewId: review.estimateReviewId, estimateKeys: ['PLAN-5'] }));
  await call(path + '/publish', alice, 409, post({ version: review.version, estimateReviewId: 'missing', estimateKeys: ['PLAN-2'] }));
  const concurrent = await state();
  concurrent.estimates['PLAN-2'] = 7_200;
  await writeFile(planningFixturePath, JSON.stringify(concurrent));
  await call(path + '/publish', alice, 202, post({ version: review.version, estimateReviewId: review.estimateReviewId, estimateKeys: ['PLAN-2'] }));
  const first = await finish();
  assert.deepEqual(first.publication.estimates.map(item => item.status), ['changed']);
  assert.deepEqual((await state()).writes, []);
  const second = (await get(path + '/jira-preview', alice)).review;
  await call(path + '/publish', alice, 202, post({ version: second.version, estimateReviewId: second.estimateReviewId, estimateKeys: ['PLAN-3'] }));
  assert.deepEqual((await finish()).publication.estimates.map(item => item.status), ['confirmed']);
  assert.deepEqual((await state()).writes, [{ key: 'PLAN-3', duration: '360m' }]);
  const next = (await get(path + '/jira-preview', alice)).review;
  assert.deepEqual(next.estimates.map(item => [item.key, item.currentSeconds]), [['PLAN-2', 7_200]]);
  await call(path + '/publish', alice, 202, post({ version: next.version, estimateReviewId: next.estimateReviewId, estimateKeys: ['PLAN-2'] }));
  assert.equal((await finish()).publication.estimates[0].status, 'confirmed');
  assert.deepEqual((await state()).writes, [{ key: 'PLAN-3', duration: '360m' }, { key: 'PLAN-2', duration: '660m' }]);

  await stop();
  await start();
  assert.equal((await get(rosters, alice)).rosters[0].name, 'Platform');
  assert.equal((await get(path, alice)).plan.publication.estimates[0].status, 'confirmed');
  assert.deepEqual((await get(path + '/jira-preview', alice)).review.estimates, []);
  console.log('Hosted planning fixture passed: private rosters, invite/revoke, copy to plan, OR-Tools estimates by source, approved Jira writes, drift and lost-response recovery.');
}

try {
  if (testPlanning) await writeFile(planningFixturePath, JSON.stringify({
    estimates: { 'PLAN-1': 57_600, 'PLAN-2': null, 'PLAN-3': null, 'PLAN-4': null, 'PLAN-5': null }, labels: {}, writes: [],
  }));
  if (testAmendments) await writeFile(issueFixturePath, JSON.stringify({
    fields: { summary: 'Document the worker marker', description: 'The worker needs a visible completion indicator.' }, writes: 0,
  }));
  if (testPublishing || testToolCatalog || testJiraWork || testCodeIndex || testGreenfield) github = await hostedGitHubFixture(root, {
    multiRepository: testJiraWork, codeIndex: testCodeIndex, greenfield: testGreenfield, failCreate: testPublishing && !process.argv.includes('--preview'),
  });
  if (testToolCatalog) await startToolMcpFixture();
  if (testWorker) worker = await agentCoreFixture(root, process.env.AGRIPPA_CODEX_WORKER_IMAGE || 'agrippa-codex-worker:local', github?.revision);
  await start();
  if (process.argv.includes('--preview')) {
    const pilot = signed('browser-pilot');
    if (withAtlassian) await connectJira(pilot);
    if (testReviewed) {
      await uploadReviewDocument(pilot);
      await reviewTurn(pilot, randomUUID(), 'Propose the Jira fixture change.');
      await reviewTurn(pilot, randomUUID(), 'Propose the Jama fixture change.');
    }
    if (testPlanning) {
      await call(api + '/plans/rosters', pilot, 201, { method: 'POST', data: { name: 'Platform team', members: [planningMember] } });
      await call(api + '/plans', pilot, 201, { method: 'POST', data: planningInput });
    }
    if (testKnowledgeChat || testToolCatalog) await uploadDeploymentNote(signed('browser-pilot'));
    const previewPort = Number(process.env.AGRIPPA_FIXTURE_PREVIEW_PORT || 8766);
    const previewOrigin = 'http://localhost:' + previewPort;
    const previewLogin = process.argv.includes('--login');
    const previewCookie = 'AgrippaFixtureSession=1';
    const preview = createServer((req, res) => {
      const path = new URL(req.url, previewOrigin).pathname;
      const signingIn = previewLogin && req.method === 'GET' && path === '/auth/sign-in';
      const signedIn = !previewLogin || signingIn || req.headers.cookie?.split(/;\s*/).includes(previewCookie);
      const upstream = request(origin + req.url, { method: req.method, headers: {
        ...req.headers, host: 'agrippa.example.com', 'x-amzn-oidc-data': signedIn ? signed('browser-pilot', {}, { name: 'Preview User' }) : '',
        ...(req.headers.origin === previewOrigin && { origin: publicOrigin }),
      } }, response => {
        if ((testTicket || testJiraWork) && req.url?.endsWith('/steer') && response.statusCode === 202) model.finishSteering?.();
        if (signingIn && response.statusCode === 303) response.headers['set-cookie'] = previewCookie + '; Path=/; HttpOnly; SameSite=Lax';
        if (previewLogin && path === api + '/signout' && response.statusCode === 303) {
          response.headers.location = '/signed-out';
          response.headers['set-cookie'] = previewCookie + '; Path=/; Max-Age=0; HttpOnly; SameSite=Lax';
        }
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      });
      upstream.on('error', () => res.writeHead(502).end());
      req.pipe(upstream);
    }).listen(previewPort, '127.0.0.1');
    await once(preview, 'listening');
    console.log(`Hosted browser fixture at ${previewOrigin}/. Press Enter to stop.`);
    await once(process.stdin, 'data');
    process.stdin.pause();
    preview.closeAllConnections();
    await new Promise(resolve => preview.close(resolve));
  } else if (testGreenfield) {
    await verifyGreenfield();
  } else if (testReviewed) {
    await verifyReviewedWorkflows();
  } else if (testPlanning) {
    await verifyPlanning();
  } else if (testCodeIndex) {
    await verifyCodeIndex();
  } else if (testJiraWork) {
    await verifyJiraWork();
  } else if (testTicket) {
    await verifyTicketToCode();
  } else if (testToolCatalog) {
    await verifyToolCatalog();
  } else if (testAtlassianChat) {
    await verifyAtlassianChat();
  } else if (testCodeSense) {
    await verifyCodeSense();
  } else if (testKnowledgeChat) {
    await verifyKnowledgeChat();
  } else if (testWorker) {
    await verifyAgentCore();
  } else {
    const amy = signed('amy', {}, { name: 'Amy Example', email: 'amy@example.test' });
    const joe = signed('joe', {}, { email: 'joe@example.test' });
    await call('/healthz', undefined);
    assert.equal((await call('/', undefined, 303)).headers.location, '/login');
    const deepLink = '/knowledge?connect=atlassian';
    const next = '?' + new URLSearchParams({ next: deepLink });
    assert.equal((await call(deepLink, undefined, 303)).headers.location, '/login' + next);
    for (const path of ['/login', '/signed-out']) {
      const page = await call(path, undefined);
      assert.equal(page.headers['cache-control'], 'no-store');
      assert.match(page.headers['content-type'], /^text\/html/);
      const asset = page.text.match(/src="(\/assets\/[^"\s]+\.js)"/)[1];
      await call(asset, undefined);
    }
    assert.equal((await call('/auth/sign-in' + next, amy, 303)).headers.location, deepLink);
    assert.match((await call('/auth/sign-in' + next, undefined, 303)).headers.location, /^\/login\?error=sign-in/);
    for (const target of ['//example.net', '/\\example.net', '/api/agent/status', '/auth/sign-in', 'https://example.net']) {
      const response = await call('/auth/sign-in?' + new URLSearchParams({ next: target }), amy, 303);
      assert.equal(response.headers.location, '/');
    }
    await call(api + '/status', undefined, 401, { headers: { 'x-amzn-oidc-identity': 'amy' } });
    await call(api + '/status', amy, 403, { headers: { host: 'other.example.com' } });
    await call(api + '/status', signed('amy', { signer: alb + '1' }), 401);
    await call(api + '/status', signed('amy', { client: client + '1' }), 401);
    await call(api + '/status', signed('amy', { iss: issuer + '1' }), 401);
    await call(api + '/status', signed('amy', { exp: 1 }), 401);
    const forged = amy.slice(0, amy.lastIndexOf('.') + 1) + joe.split('.')[2];
    await call(api + '/status', forged, 401);
    const status = parse(await call(api + '/status', amy));
    assert.equal(status.hosted, true);
    assert.equal(status.accountLabel, 'Amy Example');
    assert.equal(parse(await call(api + '/status', joe)).accountLabel, 'joe@example.test');
    assert.equal(parse(await call(api + '/status', signed('no-profile'))).accountLabel, undefined);
    assert.deepEqual(status.capabilities, []);
    assert.deepEqual(status.models.map(({ id }) => id), [status.defaultModelId]);
    assert.equal(status.repositoryPath, '');
    const html = await call('/knowledge', amy);
    assert.match(html.text, /id="root"/);
    assert.match(html.headers['content-security-policy'], /frame-ancestors 'none'/);
    await call(api + '/github/pat/prepare', amy, 404, { method: 'POST', data: {} });
    await call(api + '/mcp/servers', amy, 404);
    await call(api + '/atlassian/connect', amy, 404, { method: 'POST', data: {} });

    const chat = api + '/sessions/' + randomUUID();
    const data = { requestId: randomUUID(), modelId: status.defaultModelId, prompt: 'Hello', mode: 'ask' };
    await call(chat + '/respond', amy, 404, { method: 'POST', data: {} });
    await call(chat + '/turns', amy, 400, { method: 'POST', data: { ...data, modelId: 'amazon-bedrock-runtime:unconfigured-model' } });
    await call(chat + '/turns', amy, 403, { method: 'POST', data: { ...data, mode: 'code' } });
    await call(chat + '/turns', amy, 403, { method: 'POST', data, headers: { origin: 'https://other.example.com' } });
    const transcript = await call(chat + '/turns', amy, 200, { method: 'POST', data });
    assert.match(transcript.text, /"status":"completed"/);
    assert.doesNotMatch(JSON.stringify(toolDeclarations), /exec_command|jira_search|web_search|read_repository_file/);
    await call(chat, joe, 404);
    await call(chat, joe, 404, { method: 'DELETE' });
    const rename = { method: 'PATCH', data: { title: 'Pilot chat' } };
    await call(chat, joe, 404, rename);
    eq(await call(chat, amy, 200, rename), { title: 'Pilot chat' });
    await call(chat + '/turns', joe, 404, { method: 'POST', data });
    eq(await call(api + '/sessions', joe), { sessions: [] });
    assert.equal(parse(await call(api + '/sessions', amy)).sessions.length, 1);

    const knowledge = api + '/knowledge';
    const quote = 'The gateway shall retain the most recent build status.';
    const document = parse(await call(knowledge + '/documents?name=spec.md', amy, 201, {
      method: 'POST', data: '# Build status\n' + quote, headers: { 'content-type': 'application/octet-stream' },
    })).document;
    eq(await call(knowledge + '/documents', joe), { documents: [] });
    const job = parse(await call(knowledge + '/extractions', amy, 202, {
      method: 'POST', data: { title: 'Hosted cite check', documentIds: [document.id] },
    })).extraction;
    const jobPath = knowledge + '/extractions/' + job.id;
    let extracted;
    for (let attempt = 0; attempt < 100; attempt++) {
      extracted = parse(await call(jobPath, amy)).extraction;
      if (extracted.status !== 'running') break;
      await delay(50);
    }
    assert.equal(extracted.status, 'ready', JSON.stringify(extracted));
    const [candidate] = extracted.candidates;
    const citation = candidate.citations[0];
    assert.equal(citation.quote, quote);
    assert.match((await call(citation.path, amy)).text, /most recent build status/);
    await call(citation.path, joe, 404);
    await call(jobPath, joe, 404);
    const reviewedText = candidate.text + ' Keep it available after restart.';
    const review = { method: 'PATCH', data: {
      version: extracted.version, candidates: [{ id: candidate.id, text: reviewedText, selected: true }],
    } };
    await call(jobPath, joe, 404, review);
    assert.equal(parse(await call(jobPath, amy, 200, review)).extraction.candidates[0].text, reviewedText);
    eq(await call(knowledge + '/extractions', joe), { extractions: [] });
    await call(knowledge + '/documents', undefined, 401);
    const signout = await call(api + '/signout', amy, 303, { method: 'POST' });
    assert.match(signout.headers.location, /logout_uri=https%3A%2F%2Fagrippa.example.com%2Fsigned-out/);
    assert(signout.headers['set-cookie'].every(cookie => cookie.includes('Max-Age=0')));
    await stop();
    await start();
    const [restored] = parse(await call(jobPath, amy)).extraction.candidates;
    assert.equal(restored.citations[0].quote, quote);
    assert.equal(restored.text, reviewedText);
    const restoredChat = parse(await call(chat, amy));
    assert.equal(restoredChat.title, 'Pilot chat');
    assert.equal(restoredChat.events.at(-1).event.status, 'completed');
    await call(chat, joe, 404);
    assert(modelRequests.length >= 3);
    assert(modelRequests.every(headers => headers.authorization?.includes(`Credential=${fixtureAccessKey}/`) && headers['x-amz-security-token'] === fixtureSessionToken));
    console.log('Passed: signed ALB identity, hosted API allowlist, private chat and cited extraction with simulated Bedrock and task credentials, restart persistence.');
  }
} finally {
  if (gateway && gateway.exitCode === null) await stop();
  github?.close();
  mcp?.closeAllConnections();
  mcp?.close();
  await worker?.close();
  model.closeAllConnections();
  model.close();
  taskCredentials.closeAllConnections();
  taskCredentials.close();
  await rm(root, { recursive: true, force: true });
}
