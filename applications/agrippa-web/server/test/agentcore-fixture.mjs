import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const docker = promisify(execFile);
export const fixtureArn = 'arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/agrippa_fixture-test';
export const fixtureRevision = 'a'.repeat(40);

export async function agentCoreFixture(root, image, revision = fixtureRevision) {
  const seed = join(root, 'seed');
  await mkdir(seed, { mode: 0o700 });
  await writeFile(join(seed, 'README.md'), 'AgentCore worker fixture\n');
  const revisionFile = join(root, 'seed-revision');
  await writeFile(revisionFile, revision + '\n');
  const sessions = new Map();
  const calls = [];
  const name = id => `agrippa-agentcore-test-${id}`;
  const stopWorker = id => docker('docker', ['rm', '-f', name(id)]).catch(() => {});
  async function start(id) {
    const directory = join(root, id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await docker('docker', ['run', '--detach', '--rm', '--name', name(id), '--publish', '127.0.0.1::8080',
      '--user', `${process.getuid()}:${process.getgid()}`, '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--volume', `${directory}:/mnt/agrippa`, '--volume', `${seed}:/opt/agrippa/repository:ro`,
      '--volume', `${revisionFile}:/opt/agrippa/repository-revision:ro`, '--env', 'AWS_REGION=us-east-1',
      '--env', 'AWS_ACCESS_KEY_ID=fixture-worker-access-key', '--env', 'AWS_SECRET_ACCESS_KEY=fixture-worker-secret', image]);
    const port = (await docker('docker', ['port', name(id), '8080/tcp'])).stdout.trim();
    const endpoint = `http://${port}`;
    for (let attempt = 0; attempt < 30; attempt++) {
      if (await fetch(endpoint + '/ping', { signal: AbortSignal.timeout(500) }).then(response => response.ok, () => false)) return endpoint;
      await delay(100);
    }
    throw new Error('AgentCore fixture worker did not start.');
  }
  const server = createServer(async (req, res) => {
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      const id = req.headers['x-amzn-bedrock-agentcore-runtime-session-id'];
      assert.match(id, /^[0-9a-f-]{36}$/);
      assert.match(req.headers.authorization, /^AWS4-HMAC-SHA256 Credential=fixture-task-access-key\//);
      assert.equal(req.method, 'POST');
      const buffers = [];
      for await (const chunk of req) buffers.push(chunk);
      const payload = Buffer.concat(buffers);
      if (path === `/runtimes/${fixtureArn}/stopruntimesession`) {
        const item = sessions.get(id);
        if (item) {
          item.stopping = true;
          await stopWorker(id);
          item.endpoint = null;
          item.stopping = false;
        }
        calls.push({ id, operation: 'stop' });
        return res.writeHead(200, { 'x-amzn-bedrock-agentcore-runtime-session-id': id }).end();
      }
      assert.equal(path, `/runtimes/${fixtureArn}/invocations`);
      const owner = req.headers['x-amzn-bedrock-agentcore-runtime-user-id'];
      assert.match(owner, /^[a-f0-9]{64}$/);
      const invocation = JSON.parse(payload);
      const { operation, sessionId } = invocation;
      assert.equal(id, sessionId);
      let item = sessions.get(id);
      if (!item) {
        item = { owner };
        sessions.set(id, item);
      }
      assert.equal(item.owner, owner);
      calls.push({ id, owner, operation });
      const endpoint = await (item.endpoint ??= start(id));
      // The simulated Bedrock endpoint lives on the host, outside the worker network.
      if (operation === 'open') invocation.config = invocation.config.replace('http://127.0.0.1:', 'http://host.docker.internal:');
      const response = await fetch(endpoint + '/invocations', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-amzn-bedrock-agentcore-runtime-session-id': id },
        body: JSON.stringify(invocation), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(24_000)]),
      }).catch(error => {
        if (!controller.signal.aborted && !item.stopping) throw error;
        return null;
      });
      if (!response) return res.end();
      res.writeHead(response.status, { 'content-type': 'application/json' }).end(await response.text());
    } catch (error) {
      if (res.destroyed) return;
      console.error('AgentCore fixture:', error.message);
      res.writeHead(500, { 'content-type': 'application/json' }).end('{}');
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    endpoint: `http://127.0.0.1:${server.address().port}`, calls,
    async close() {
      server.closeAllConnections();
      server.close();
      await Promise.all([...sessions.keys()].map(stopWorker));
    },
  };
}
