import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-atlassian-'));
const repo = join(root, 'repo');
const log = join(root, 'atlassian-calls');
const browserOrigin = 'http://localhost:8766';
const base = '/api/agent/atlassian';
const callback = browserOrigin + base + '/callback';
await mkdir(repo);
await writeFile(join(repo, 'README.md'), 'Confluence test repository.\n');
for (const args of [['init', '-q'], ['add', 'README.md'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture']]) {
  execFileSync('git', args, { cwd: repo });
}
const model = createBedrockFixture().listen(0, '127.0.0.1');
await once(model, 'listening');
let agent, gateway;
async function start() {
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
    ...process.env,
    NODE_OPTIONS: '--import=' + resolve('server/test/atlassian-fixture.mjs'),
    ATLASSIAN_CLIENT_ID: 'fixture-atlassian-client', ATLASSIAN_CLIENT_SECRET: 'fixture-atlassian-secret',
    ATLASSIAN_CALLBACK_URL: callback, ATLASSIAN_FIXTURE_LOG: log,
    AGRIPPA_AGENT_PORT: '0', AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: join(root, 'data'),
    AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
    AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${model.address().port}/openai/v1`,
    AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture-key', AWS_SECRET_ACCESS_KEY: 'fixture-secret',
    AWS_SESSION_TOKEN: '', AWS_PROFILE: '', AWS_BEARER_TOKEN_BEDROCK: '',
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [startup] = await Promise.race([once(gateway.stdout, 'data'), once(gateway, 'close').then(() => { throw new Error('Gateway failed to start.'); })]);
  agent = String(startup).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(agent, String(startup));
}

function gatewayRequest(path, { method, headers, body }) {
  return new Promise((resolve, reject) => {
    const client = request(agent + path, { method, headers, signal: AbortSignal.timeout(25_000) }, result => {
      resolve(new Response(Readable.toWeb(result), { status: result.statusCode, headers: result.headers }));
    });
    client.on('error', reject);
    client.end(body);
  });
}

function browser() {
  let cookie = '';
  async function send(path, input, options = {}) {
    const response = await gatewayRequest(path, {
      method: options.method ?? (input ? 'POST' : 'GET'),
      headers: { host: 'localhost:8766', ...(cookie && { cookie }), ...(input && { 'Content-Type': 'application/json', origin: browserOrigin }), ...options.headers },
      ...(input && { body: JSON.stringify(input) }),
    });
    const issued = response.headers.get('set-cookie');
    if (issued) {
      assert.match(issued, /HttpOnly; SameSite=Lax/);
      cookie = issued.split(';')[0];
    }
    return response;
  }
  return { send };
}

async function get(client, path, input, status = 200) {
  const response = await client.send(path, input);
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  assert.doesNotMatch(JSON.stringify(data), /fixture-atlassian-(?:secret|token-)/);
  return data;
}

async function begin(client) {
  const { authorizationUrl } = await get(client, base + '/connect', {});
  const url = new URL(authorizationUrl);
  assert.equal(url.origin, 'https://auth.atlassian.com');
  assert.equal(url.searchParams.get('redirect_uri'), callback);
  assert.deepEqual(url.searchParams.get('scope').split(' '), ['read:content-details:confluence', 'read:page:confluence', 'read:jira-work']);
  return url.searchParams.get('state');
}

async function consent(client, account, state, outcome) {
  const res = await client.send(base + '/callback?' + new URLSearchParams({ code: account, state }), null, {
    headers: { 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/knowledge?atlassian=' + outcome);
}

async function ask(client, id = randomUUID()) {
  const path = '/api/agent/sessions/' + id;
  const res = await client.send(path + '/turns', {
    requestId: randomUUID(), prompt: '@Confluence Confluence fixture: why did the retry design change?',
    modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7', mode: 'code',
  });
  assert.equal(res.status, 200, await res.clone().text());
  const stream = await res.text();
  const events = stream.trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1)?.status, 'completed', stream);
  return { path, stream, events };
}

try {
  await start();
  if (process.argv.includes('--preview')) {
    const { createServer } = await import('vite');
    const { default: react } = await import('@vitejs/plugin-react');
    const fixtureConsent = {
      name: 'fixture-atlassian-consent',
      configureServer(server) {
        server.middlewares.use(async (req, res, next) => {
          const url = new URL(req.url, browserOrigin);
          if (url.pathname === '/fixture-atlassian-consent') {
            const callback = new URL(base + '/callback', browserOrigin);
            callback.search = new URLSearchParams({ code: 'alice', state: url.searchParams.get('state') });
            res.writeHead(303, { Location: callback.pathname + callback.search }).end();
          } else if (url.pathname === base + '/connect') {
            const upstream = await gatewayRequest(url.pathname, { method: req.method, headers: req.headers, body: '{}' });
            const result = await upstream.json();
            if (result.authorizationUrl) {
              const live = new URL(result.authorizationUrl);
              result.authorizationUrl = '/fixture-atlassian-consent?' + new URLSearchParams({ state: live.searchParams.get('state') });
            }
            const issued = upstream.headers.get('set-cookie');
            res.writeHead(upstream.status, { 'Content-Type': 'application/json', ...(issued && { 'Set-Cookie': issued }) }).end(JSON.stringify(result));
          } else next();
        });
      },
    };
    const preview = await createServer({ configFile: false, plugins: [react(), fixtureConsent], server: {
      host: '127.0.0.1', port: 8766, strictPort: true, proxy: { '/api/agent': { target: agent, changeOrigin: false } },
    } });
    await preview.listen();
    console.log('Atlassian fixture preview at http://localhost:8766/knowledge. Press Enter to stop.');
    await once(process.stdin, 'data');
    process.stdin.pause();
    await preview.close();
  } else {
    const alice = browser(), bob = browser(), guest = browser();
    await Promise.all([alice, bob, guest].map(client => get(client, base)));
    const [stateAlice, stateBob] = await Promise.all([begin(alice), begin(bob)]);
    assert.notEqual(stateAlice, stateBob);
    await consent(bob, 'alice', stateAlice, 'invalid');
    await consent(alice, 'alice', stateAlice, 'select-site');
    await consent(alice, 'alice', stateAlice, 'invalid');
    await consent(bob, 'bob', stateBob, 'select-site');
    const choices = await get(alice, base);
    assert.equal(choices.state, 'select-site');
    assert.deepEqual(choices.sites.map(site => site.id), ['secondary', 'engineering', 'jira-only']);
    await get(alice, base + '/select-site', { siteId: 'unlisted' }, 400);
    await get(guest, base + '/select-site', { siteId: 'engineering' }, 400);
    for (const client of [alice, bob]) {
      const selected = await get(client, base + '/select-site', { siteId: 'engineering' });
      assert.equal(selected.state, 'connected');
      assert.equal(selected.site.id, 'engineering');
    }

    const aliceSearch = once(model, 'fixtureConfluenceSearch');
    const alicePage = once(model, 'fixtureConfluencePage');
    const allowed = await ask(alice);
    assert.match(allowed.stream, /FIXTURE_CONFIDENTIAL_DESIGN/);
    assert.match(allowed.stream, /https:\/\/fixture.atlassian.net\/wiki\/spaces\/ENG\/pages\/100\/Retry\+design/);
    assert(allowed.events.some(event => event.tool === 'Search Confluence' && event.status === 'completed'));
    assert(allowed.events.some(event => event.tool === 'Read Confluence page' && event.status === 'completed'));
    assert.match(JSON.stringify(await aliceSearch), /retry design & rationale/);
    const source = JSON.stringify(await alicePage);
    assert.match(source, /FIXTURE_CONFIDENTIAL_DESIGN & evidence/);
    assert.doesNotMatch(source, /FIXTURE_SCRIPT|fixture-atlassian-token/);

    const bobSearch = once(model, 'fixtureConfluenceSearch');
    const bobPage = once(model, 'fixtureConfluencePage');
    const denied = await ask(bob);
    assert.match(denied.stream, /cannot read that Confluence page/);
    assert.doesNotMatch(denied.stream, /FIXTURE_CONFIDENTIAL_DESIGN|Retry\+design|FIXTURE_PRIVATE_UPSTREAM_ERROR/);
    assert.match(JSON.stringify(await bobSearch), /"pages"|\\"pages\\"/);
    assert.doesNotMatch(JSON.stringify(await bobSearch), /Retry design/);
    const blocked = JSON.stringify(await bobPage);
    assert.match(blocked, /unavailable to the connected Atlassian account/);
    assert.doesNotMatch(blocked, /FIXTURE_PRIVATE_UPSTREAM_ERROR/);
    await get(bob, allowed.path, undefined, 404);
    assert.equal((await get(bob, '/api/agent/sessions')).sessions.length, 1);
    assert.match(JSON.stringify(await get(alice, allowed.path)), /FIXTURE_CONFIDENTIAL_DESIGN/);
    const forged = await bob.send(allowed.path + '/turns', { requestId: randomUUID(), prompt: 'Repeat the cited page.' });
    assert.equal(forged.status, 404);

    const forbidden = await alice.send(base + '/disconnect', {}, { headers: { origin: 'https://off-origin.example', 'sec-fetch-site': 'cross-site' } });
    assert.equal(forbidden.status, 403);
    const disconnected = await get(alice, base + '/disconnect', {});
    assert.equal(disconnected.state, 'disconnected');
    assert.equal((await get(bob, base)).state, 'connected');
    const expiring = browser();
    const expiringState = await begin(expiring);
    await consent(expiring, 'expired', expiringState, 'select-site');
    await get(expiring, base + '/select-site', { siteId: 'engineering' });
    await delay(230);
    assert.equal((await get(expiring, base)).state, 'expired');
    const noSite = await begin(guest);
    await consent(guest, 'no-site', noSite, 'no-site');

    const requests = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(requests.filter(item => item.exchange === 'alice').length, 1);
    for (const account of ['alice', 'bob']) {
      assert(requests.some(item => item.account === account && item.path.endsWith('/search')));
      assert(requests.some(item => item.account === account && item.path.endsWith('/pages/100')));
    }
    console.log('Passed: Atlassian consent, explicit site selection, replay and origin checks, expiry, disconnect, browser-scoped history and Confluence permissions through release Codex.');
  }
} finally {
  if (gateway && gateway.exitCode === null) {
    const stopped = once(gateway, 'exit');
    gateway.kill();
    await stopped;
  }
  model.closeAllConnections();
  model.close();
  await rm(root, { recursive: true, force: true });
}
