import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { modelEnvironmentKeys, workerCodexHome, workerWorkspace } from './protocol.mjs';
import { connectWorker } from './transport.mjs';

const docker = promisify(execFile);

export async function startDockerWorker({ id, image, cwd, codexHome, environment, signal }) {
  signal?.throwIfAborted();
  const name = `agrippa-codex-${id}`;
  const token = randomUUID();
  const credentials = modelEnvironmentKeys.filter(key => environment[key]);
  const localEnv = { ...process.env, AGRIPPA_WORKER_TOKEN: token };
  for (const key of credentials) localEnv[key] = environment[key];
  let created = false;
  let cleanup;
  function remove() {
    return cleanup ??= docker('docker', ['rm', '--force', name], { timeout: 10_000 }).catch(() => {});
  }
  try {
    await docker('docker', [
      'run', '--detach', '--rm', '--pull=never', '--name', name, '--label', 'com.agrippa.worker=codex',
      '--publish', '127.0.0.1::8080', '--user', `${process.getuid()}:${process.getgid()}`,
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512',
      '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777',
      '--volume', `${cwd}:${workerWorkspace}`, '--volume', `${codexHome}:${workerCodexHome}`,
      '--env', 'AGRIPPA_WORKER_TOKEN', ...credentials.flatMap(key => ['--env', key]), image,
    ], { env: localEnv, timeout: 20_000 });
    created = true;
    signal?.throwIfAborted();
    const { stdout } = await docker('docker', ['port', name, '8080/tcp'], { timeout: 3_000 });
    const port = /^127\.0\.0\.1:(\d+)$/m.exec(stdout)?.[1];
    if (!port) throw new Error('Docker did not publish the worker on loopback.');
    const origin = `http://127.0.0.1:${port}`;
    for (let attempt = 0; attempt < 30; attempt++) {
      signal?.throwIfAborted();
      const ready = await fetch(`${origin}/ping`, { signal: AbortSignal.timeout(500) }).then(response => response.ok, () => false);
      if (ready) return connectWorker(async (body, signal) => {
        const response = await fetch(`${origin}/invocations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify(body), signal,
        });
        if (!response.ok) throw new Error(`Worker invocation failed (${response.status}).`);
        return response.json();
      }, remove);
      await delay(100, undefined, { signal });
    }
    throw new Error('Worker did not start.');
  } catch (error) {
    if (created) await remove();
    signal?.throwIfAborted();
    console.error(`Could not start Docker worker ${name} (${error.code ?? error.name}).`);
    throw new Error(`Could not start the Docker coding worker. Check that Docker is running and the worker image "${image}" is available locally.`);
  }
}
