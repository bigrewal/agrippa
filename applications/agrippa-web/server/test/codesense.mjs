import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';
import { CodeSense, codeSenseConfig } from '../codesense.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-codesense-'));
const repo = join(root, 'workspace');
const other = join(root, 'other-workspace');
const log = join(root, 'codesense-requests');
for (const path of [repo, other]) {
  await mkdir(path);
  await writeFile(join(path, 'README.md'), 'LOCAL_FALLBACK_ENTRY starts the checkout.\n');
  for (const args of [['init', '-q'], ['add', 'README.md'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture']]) {
    execFileSync('git', args, { cwd: path });
  }
}

const awsCalls = [];
const aws = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const data = JSON.parse(Buffer.concat(chunks));
  awsCalls.push({ url: request.url, data });
  response.setHeader('content-type', 'application/json');
  if (request.headers['x-amz-target'] === 'secretsmanager.GetSecretValue') {
    assert.match(request.headers.authorization, /\/us-east-1\/secretsmanager\/aws4_request/);
    assert.equal(data.SecretId, 'fixture/codesense/key');
    response.end(JSON.stringify({ SecretString: JSON.stringify({ api_key: 'fixture-usage-plan-key' }) }));
    return;
  }
  assert.equal(request.url, '/2015-03-31/functions/code-sense-fixture/invocations');
  assert.match(request.headers.authorization, /\/eu-west-2\/lambda\/aws4_request/);
  assert.equal(request.headers['x-amz-invocation-type'], 'RequestResponse');
  assert.equal(data.httpMethod, 'POST');
  assert.equal(data.resource, '/svc/stateless/chat');
  assert.equal(data.requestContext.resourcePath, data.resource);
  const payload = JSON.parse(data.body);
  assert.equal(payload.repo_name, 'indexed-fixture');
  if (payload.message.includes('lambda failure')) {
    response.setHeader('x-amz-function-error', 'Unhandled');
    response.end(JSON.stringify({ errorMessage: 'fixture-private-error-and-key' }));
  } else {
    const body = payload.message.includes('plain text')
      ? 'CODESENSE_FIXTURE_ENTRY starts the fixture gateway.'
      : JSON.stringify({ message: 'CODESENSE_FIXTURE_ENTRY starts the fixture gateway.', citations: ['src/entry.js'] });
    response.end(JSON.stringify({ statusCode: 200, body }));
  }
}).listen(0, '127.0.0.1');
const model = createBedrockFixture().listen(0, '127.0.0.1');
await Promise.all([once(aws, 'listening'), once(model, 'listening')]);

let gateway, api;
async function start(overrides = {}) {
  const awsEndpoint = `http://127.0.0.1:${aws.address().port}`;
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
    ...process.env,
    NODE_OPTIONS: '--import=' + resolve('server/test/codesense-http-fixture.mjs'),
    AGRIPPA_AGENT_PORT: '0', AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: join(root, 'data'),
    AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
    AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${model.address().port}/openai/v1`,
    AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture-key', AWS_SECRET_ACCESS_KEY: 'fixture-secret',
    AWS_SESSION_TOKEN: 'fixture-session', AWS_PROFILE: '', AWS_BEARER_TOKEN_BEDROCK: '',
    AWS_ENDPOINT_URL_LAMBDA: awsEndpoint, AWS_ENDPOINT_URL_SECRETS_MANAGER: awsEndpoint,
    CODESENSE_ENABLED: 'true', CODESENSE_API_URL: 'https://codesense.fixture.test/stage',
    CODESENSE_REGION: 'eu-west-2', CODESENSE_SECRET_REGION: 'us-east-1', CODESENSE_SECRET_NAME: 'fixture/codesense/key',
    CODESENSE_REPO_NAME: 'indexed-fixture', CODESENSE_API_KEY: '', CODESENSE_LAMBDA_NAME: '',
    CODESENSE_FIXTURE_LOG: log, ...overrides,
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await Promise.race([once(gateway.stdout, 'data'), once(gateway, 'exit').then(() => { throw new Error('Gateway failed to start.'); })]);
  const origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, String(output));
  api = origin + '/api/agent';
  return origin;
}

async function stop() {
  const exited = once(gateway, 'exit');
  gateway.kill();
  await exited;
  gateway = null;
}

async function turn(prompt, options = {}, onResponse) {
  const id = randomUUID();
  const requestId = randomUUID();
  const response = await fetch(`${api}/sessions/${id}/turns`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId, prompt: 'CodeSense fixture: ' + prompt, modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7', ...options }),
    signal: AbortSignal.timeout(25_000),
  });
  assert.equal(response.status, 200);
  if (onResponse) await onResponse(id, requestId);
  const events = (await response.text()).trim().split('\n').map(JSON.parse);
  return events;
}
const answer = events => events.at(-1)?.status === 'completed' && JSON.stringify(events);
async function requests() {
  return (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
}

async function checkExpiry() {
  assert.equal(codeSenseConfig({}, 'workspace'), null);
  let now = 0;
  const entries = [];
  const client = new CodeSense({
    base: 'https://codesense.fixture.test', apiKey: 'fixture-usage-plan-key', repo: 'workspace',
    region: 'eu-west-2', secretRegion: 'us-east-1',
  }, {
    now: () => now,
    request: async url => {
      entries.push(url.pathname);
      return url.pathname === '/svc/repos' ? Response.json(['workspace']) : Response.json({ message: 'x'.repeat(17_000) });
    },
  });
  client.signer = { sign: async request => request };
  const result = await client.query({ question: 'Where is the entry point?' });
  assert.equal(result.truncated, true);
  assert.equal(result.answer.length, 16_000);
  now += 299_999;
  await client.query({ question: 'What calls it?' });
  now++;
  await client.query({ question: 'What follows it?' });
  assert.equal(entries.filter(entry => entry === '/svc/repos').length, 2);
}

try {
  const origin = await start();
  if (process.argv.includes('--preview')) {
    const { createServer } = await import('vite');
    const { default: react } = await import('@vitejs/plugin-react');
    const preview = await createServer({ configFile: false, plugins: [react()], server: {
      host: '127.0.0.1', port: 8766, strictPort: true, proxy: { '/api/agent': { target: origin, changeOrigin: false } },
    } });
    await preview.listen();
    console.log('CodeSense fixture available at http://localhost:8766/. Press Enter to stop.');
    await once(process.stdin, 'data');
    process.stdin.pause();
    await preview.close();
  } else {
    await checkExpiry();
    const happy = await turn('where does this repository start?', { mode: 'code' });
    assert.match(answer(happy), /CodeSense found CODESENSE_FIXTURE_ENTRY in src\/entry.js:7/);
    assert(happy.some(event => event.type === 'tool' && event.tool === 'CodeSense' && event.status === 'completed'));
    assert.doesNotMatch(JSON.stringify(happy), /fixture-usage-plan-key|fixture-secret|codesense.fixture.test/);
    const second = await turn('where is the entry point?', { mode: 'ask' });
    assert.match(answer(second), /CodeSense found CODESENSE_FIXTURE_ENTRY/);
    const entries = await requests();
    assert.equal(entries.filter(entry => entry.path.endsWith('/repos')).length, 1);
    assert.equal(entries.filter(entry => entry.method === 'POST').length, 2);
    assert.equal(awsCalls.filter(entry => entry.data.SecretId).length, 1);

    const denied = once(model, 'fixtureCodeSenseError');
    assert.match(answer(await turn('restricted repo')), /LOCAL_FALLBACK_ENTRY/);
    assert.match(JSON.stringify(await denied), /only the index configured for this workspace/);
    assert.deepEqual(await requests(), entries);

    const declarations = once(model, 'fixtureToolDeclarations');
    const unrelated = await turn('where does this other repository start?', { mode: 'code', repositoryPath: other });
    assert.doesNotMatch(answer(unrelated), /CODESENSE_FIXTURE_ENTRY/);
    assert.doesNotMatch(JSON.stringify(await declarations), /query_codesense/);
    assert.deepEqual(await requests(), entries);

    const rejected = once(model, 'fixtureCodeSenseError');
    assert.match(answer(await turn('unauthorized')), /LOCAL_FALLBACK_ENTRY/);
    const rejectedError = JSON.stringify(await rejected);
    assert.match(rejectedError, /authorization failed/);
    assert.doesNotMatch(rejectedError, /fixture-private-error/);

    const interrupted = await turn('wait for cancel', {}, async (id, requestId) => {
      for (let i = 0; i < 100; i++) {
        if ((await requests()).some(entry => entry.payload?.message.includes('wait for cancel'))) break;
        if (i === 99) assert.fail('CodeSense did not start');
        await delay(30);
      }
      const response = await fetch(`${api}/sessions/${id}/interrupt`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId }),
      });
      assert.equal(response.status, 202);
    });
    assert.equal(interrupted.at(-1)?.status, 'interrupted');
    assert((await requests()).some(entry => entry.cancelled));
    await stop();

    await start({ CODESENSE_FIXTURE_CATALOG: 'limited' });
    const unindexed = once(model, 'fixtureCodeSenseError');
    const counts = (await requests()).filter(entry => entry.method === 'POST').length;
    assert.match(answer(await turn('where does the unindexed repository start?')), /LOCAL_FALLBACK_ENTRY/);
    assert.match(JSON.stringify(await unindexed), /not indexed/);
    assert.equal((await requests()).filter(entry => entry.method === 'POST').length, counts);
    await stop();

    await start({ CODESENSE_LAMBDA_NAME: 'code-sense-fixture' });
    assert.match(answer(await turn('where does the service start via Lambda?')), /CODESENSE_FIXTURE_ENTRY/);
    assert.match(answer(await turn('plain text from Lambda')), /CODESENSE_FIXTURE_ENTRY/);
    const lambdaError = once(model, 'fixtureCodeSenseError');
    assert.match(answer(await turn('lambda failure')), /LOCAL_FALLBACK_ENTRY/);
    assert.match(JSON.stringify(await lambdaError), /Lambda could not complete/);
    assert.equal(awsCalls.filter(entry => entry.url.includes('/invocations')).length, 3);
    assert.equal((await requests()).filter(entry => entry.method === 'POST').length, counts);
    console.log('Passed: release Codex repo Q&A via signed CodeSense HTTP and Lambda fixtures, scope, cache, fallbacks, and cancellation.');
  }
} finally {
  if (gateway && gateway.exitCode === null) await stop();
  aws.closeAllConnections();
  aws.close();
  model.closeAllConnections();
  model.close();
  await rm(root, { recursive: true, force: true });
}
