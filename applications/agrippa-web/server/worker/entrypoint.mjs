import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { access, appendFile, cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { spawnCodex } from './codex.mjs';
import { maxRepositoryArchive, workerCodexHome, workerRepositories, workerWorkspace } from './protocol.mjs';
import { workspaceDiff } from './coding-workspace.mjs';
import { openArchivedRepository } from './repository.mjs';

const token = process.env.AGRIPPA_WORKER_TOKEN;
const { AGRIPPA_WORKER_TOKEN: _token, ...environment } = process.env;
const changes = new EventEmitter();
const turns = new Set();
const starting = new Set();
const events = [];
let sequence = 0;
let bytes = 0;
let codex;
let opening;
let closed = false;
let lastInvocation = Date.now();
let runtimeSession;
let connectionId;
let attaching;
let stopped;
const exec = promisify(execFile);
const configPath = join(workerCodexHome, 'config.toml');
const baselinePath = join(workerCodexHome, 'agrippa-baseline');
const archivePath = '/opt/agrippa/repository';
const revisionPath = '/opt/agrippa/repository-revision';
let archive;

function record(line) {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (!message.method) starting.delete(message.id);
  if (message.method === 'turn/started') turns.add(message.params.turn.id);
  if (message.method === 'turn/completed') turns.delete(message.params.turn.id);
  const size = Buffer.byteLength(line);
  events.push({ line, size, sequence: ++sequence });
  bytes += size;
  while ((bytes > 24 * 1024 * 1024 || events.length > 4096) && events.length > 1) bytes -= events.shift().size;
  changes.emit('event');
}

async function startCodex() {
  await access(join(workerWorkspace, '.git'));
  await access(configPath);
  const home = '/tmp/agrippa-home';
  await mkdir(home, { recursive: true, mode: 0o700 });
  codex = spawnCodex('/usr/local/bin/codex', workerWorkspace, { ...environment, HOME: home, CODEX_HOME: workerCodexHome });
  stopped = new Promise(resolve => {
    codex.listen(record, () => {
      closed = true;
      changes.emit('event');
      resolve();
    });
  });
}

async function initializeRepository(path) {
  const git = (...args) => exec('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: path });
  await git('init', '--quiet');
  await git('add', '--all', '--force');
  await git('-c', 'user.name=Agrippa', '-c', 'user.email=agrippa@localhost', 'commit', '--allow-empty', '--no-gpg-sign', '--quiet', '-m', 'Agrippa workspace baseline');
  return (await git('rev-parse', 'HEAD')).stdout.trim();
}

const repositoryOperations = new Set(['repository_chunk', 'repository_checkout', 'repository_cancel', 'repository_diff']);
const repositoryTransfers = new Set();

async function repositoryOperation(call) {
  const id = call.repositoryId;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id ?? '') || repositoryTransfers.has(id)) {
    return { error: 'Invalid or busy repository checkout.' };
  }
  const path = join(workerRepositories, id);
  const transfer = join(workerCodexHome, 'repository-transfers');
  const bundle = join(transfer, id + '.tgz');
  const manifest = join(transfer, id + '.baseline');
  const pending = path + '.pending';
  repositoryTransfers.add(id);
  try {
    if (call.operation === 'repository_diff') {
      const baseline = await readFile(manifest, 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      return baseline && baseline === call.baseline ? { diff: await workspaceDiff(path, baseline) } : { error: 'state-missing' };
    }
    if (call.operation === 'repository_cancel') {
      await rm(bundle, { force: true });
      return { cancelled: true };
    }
    const received = await stat(bundle).then(result => result.size, error => {
      if (error.code !== 'ENOENT') throw error;
      return 0;
    });
    if (call.operation === 'repository_chunk') {
      if (received !== call.offset || typeof call.data !== 'string' || call.data.length > 512 * 1024) return { error: 'Invalid repository upload offset or size.' };
      const chunk = Buffer.from(call.data, 'base64');
      if (!chunk.length || received + chunk.length > maxRepositoryArchive) return { error: 'Repository exceeds the checkout size limit.' };
      await mkdir(transfer, { recursive: true, mode: 0o700 });
      await appendFile(bundle, chunk, { mode: 0o600 });
      return { written: received + chunk.length };
    }
    if (!received || call.length !== received) return { error: 'Repository upload is incomplete.' };
    try {
      await mkdir(pending, { recursive: true, mode: 0o700 });
      await exec('tar', ['--extract', '--gzip', '--no-same-owner', '--no-same-permissions', '--file', bundle, '--directory', pending]);
      const baseline = await initializeRepository(pending);
      await rename(pending, path);
      await writeFile(manifest, baseline, { mode: 0o600 });
      return { path, baseline };
    } finally {
      await rm(pending, { recursive: true, force: true });
      await rm(bundle, { force: true });
    }
  } finally {
    repositoryTransfers.delete(id);
  }
}

async function prepare(call, session) {
  const revision = (await readFile(revisionPath, 'utf8')).trim();
  if (call.revision !== revision) return { error: 'revision-mismatch' };
  let baseline = await readFile(baselinePath, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (call.resume && (!baseline || !await access(join(workerWorkspace, '.git')).then(() => true, () => false))) {
    return { error: 'state-missing' };
  }
  if (codex) {
    codex.stop();
    await stopped;
    codex = undefined;
  }
  if (!baseline) {
    await rm(workerWorkspace, { recursive: true, force: true });
    await mkdir(dirname(workerWorkspace), { recursive: true });
    await cp(archivePath, workerWorkspace, { recursive: true, verbatimSymlinks: true });
    baseline = await initializeRepository(workerWorkspace);
  }
  await mkdir(workerCodexHome, { recursive: true, mode: 0o700 });
  const scratch = `.agrippa-tmp-${session}`;
  await mkdir(join(workerWorkspace, scratch), { recursive: true, mode: 0o700 });
  await writeFile(join(workerWorkspace, '.git', 'info', 'exclude'), `/${scratch}/\n`);
  await writeFile(configPath, call.config, { mode: 0o600 });
  await writeFile(baselinePath, baseline, { mode: 0o600 });
  opening = undefined;
  closed = false;
  sequence = bytes = 0;
  events.length = 0;
  starting.clear();
  turns.clear();
  connectionId = call.connectionId;
  return { ready: true, baseline };
}

function reply(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}

function waitForEvents(response) {
  return new Promise(resolve => {
    function done() {
      clearTimeout(timer);
      changes.off('event', done);
      response.off('close', done);
      resolve();
    }
    const timer = setTimeout(done, 8_000);
    changes.once('event', done);
    response.once('close', done);
  });
}

async function handle(request, response) {
  if (request.method === 'GET' && request.url === '/ping') {
    return reply(response, closed ? 503 : 200, { status: starting.size || turns.size ? 'HealthyBusy' : 'Healthy' });
  }
  if (request.method !== 'POST' || request.url !== '/invocations') return reply(response, 404, { error: 'Unknown worker endpoint.' });
  if (token && request.headers.authorization !== `Bearer ${token}`) return reply(response, 401, { error: 'Unauthorized.' });
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 24 * 1024 * 1024) return reply(response, 413, { error: 'Worker request is too large.' });
    chunks.push(chunk);
  }
  let call;
  try { call = JSON.parse(Buffer.concat(chunks)); } catch { return reply(response, 400, { error: 'Invalid worker request.' }); }
  const session = request.headers['x-amzn-bedrock-agentcore-runtime-session-id'] ?? call?.sessionId;
  if (!token && (typeof session !== 'string' || !/^[a-f0-9-]{36}$/.test(session) || (call?.sessionId && session !== call.sessionId))) return reply(response, 400, { error: 'A runtime session ID is required.' });
  if (runtimeSession && runtimeSession !== session) return reply(response, 409, { error: 'Worker belongs to a different session.' });
  runtimeSession = session;
  lastInvocation = Date.now();

  if (!token && call?.operation === 'repository') {
    const revision = (await readFile(revisionPath, 'utf8')).trim();
    if (call.revision !== revision) return reply(response, 200, { error: 'The worker does not serve the pinned repository revision.' });
    const snapshot = await (archive ??= openArchivedRepository(archivePath));
    try { return reply(response, 200, { text: await snapshot.call(call.tool, call.args) }); }
    catch (error) { return reply(response, 200, { error: error.code ? 'Could not read the repository file.' : error.message }); }
  }
  if (!token && call?.operation === 'open') {
    if (!/^[a-f0-9-]{36}$/.test(call.connectionId ?? '') || typeof call.config !== 'string' || call.config.length > 32_768) {
      return reply(response, 400, { error: 'Invalid workspace configuration.' });
    }
    if (attaching) return reply(response, 409, { error: 'Worker is already opening.' });
    attaching = prepare(call, session);
    try { return reply(response, 200, await attaching); }
    finally { attaching = undefined; }
  }
  if (!token && call?.operation === 'diff') {
    const baseline = await readFile(baselinePath, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!baseline || baseline !== call.baseline) return reply(response, 200, { error: 'state-missing' });
    return reply(response, 200, { diff: await workspaceDiff(workerWorkspace, baseline) });
  }
  if (!token && repositoryOperations.has(call?.operation)) {
    if (call.operation !== 'repository_diff' && (!connectionId || attaching)) return reply(response, 409, { error: 'Open the worker before using additional repositories.' });
    return reply(response, 200, await repositoryOperation(call));
  }
  if (!token && (!connectionId || call?.connectionId !== connectionId || attaching)) return reply(response, 409, { error: 'Worker connection expired.' });
  if (call?.operation === 'write' && call.message?.jsonrpc === '2.0') {
    if (closed) return reply(response, 503, { error: 'Codex app server disconnected.' });
    await (opening ??= startCodex());
    if (call.message.method === 'turn/start') starting.add(call.message.id);
    codex.write(call.message);
    return reply(response, 200, { accepted: true });
  }
  if (call?.operation !== 'events' || !Number.isSafeInteger(call.after) || call.after < 0 || call.after > sequence) {
    return reply(response, 400, { error: 'Invalid worker operation or event cursor.' });
  }
  if (call.after === sequence && !closed) await waitForEvents(response);
  if (response.destroyed) return;
  if (!token && call.connectionId !== connectionId) return reply(response, 409, { error: 'Worker connection expired.' });
  if (events.length && call.after < events[0].sequence - 1) return reply(response, 409, { error: 'Worker event history was exceeded.' });
  const batch = [];
  let cursor = call.after;
  let batchBytes = 0;
  for (const event of events) {
    if (event.sequence <= call.after) continue;
    if (batch.length && batchBytes + event.size > 1024 * 1024) break;
    batch.push(event.line);
    cursor = event.sequence;
    batchBytes += event.size;
  }
  return reply(response, 200, { events: batch, cursor, closed: closed && cursor === sequence });
}

const server = createServer((request, response) => {
  void handle(request, response).catch(error => {
    if (!response.headersSent && !response.destroyed) {
      console.error('Worker request failed:', error.code ?? error.name);
      reply(response, 500, { error: 'Worker could not open its checkout or Codex configuration.' });
    }
  });
});
server.listen(8080, '0.0.0.0');

function stop() {
  codex?.stop();
  server.close();
  server.closeAllConnections();
}

process.once('SIGTERM', stop);
process.once('SIGINT', stop);
if (token) setInterval(() => {
  if (Date.now() - lastInvocation > 60_000) stop();
}, 10_000).unref();
