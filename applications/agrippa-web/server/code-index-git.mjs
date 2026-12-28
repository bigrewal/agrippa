import { access, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as yieldToGateway } from 'node:timers/promises';
import { githubRepo } from './github-pat.mjs';
import { repositoryGit } from './github-workspaces.mjs';
import { extractCodeSymbols, symbolFileLimit, symbolLanguage } from './code-symbols.mjs';

const maxFiles = 30_000;
const blobBatchBytes = 2 * 1024 * 1024;
const ignoredDirectories = new Set(['node_modules', '.venv', '.git']);
const revisionFormat = /^[a-f0-9]{40}$/;
export const maxSnapshotBytes = 24 * 1024 * 1024;

async function trackedFiles(git, revision) {
  const listing = await git(['ls-tree', '-r', '-l', '-z', revision], { maxBuffer: 18 * 1024 * 1024 });
  const files = [];
  for (const entry of listing.split('\0')) {
    const file = /^100[67][0-7]{2} blob ([a-f0-9]{40}) +([0-9]+)\t([^\x00-\x1f\x7f\ufffd]+)$/u.exec(entry);
    if (!file) continue;
    const [, blob, size, path] = file;
    if (path.length > 512 || path.split('/').some(part => !part || part === '.' || part === '..' || ignoredDirectories.has(part))) continue;
    files.push({ path, blob, size: Number(size) });
    if (files.length > maxFiles) throw new Error('Repository exceeds the 30,000-file code index limit.');
  }
  return files;
}

async function readBlobs(git, files) {
  const response = await git(['cat-file', '--batch'], {
    input: files.map(file => file.blob).join('\n') + '\n', encoding: 'buffer', maxBuffer: blobBatchBytes + 64 * 1024,
  });
  let offset = 0;
  return files.map(({ blob, size }) => {
    const end = response.indexOf(10, offset);
    if (end < offset || response.toString('ascii', offset, end) !== `${blob} blob ${size}` || response[end + size + 1] !== 10) {
      throw new Error('Git returned an incomplete code index blob.');
    }
    offset = end + size + 2;
    return response.subarray(end + 1, offset - 1);
  });
}

async function indexSymbols(git, pending, signal, bytes, semantic) {
  if (bytes > maxSnapshotBytes) throw new Error('Repository exceeds the 24 MiB code index limit.');
  let offset = 0;
  while (offset < pending.length) {
    const batch = [];
    let size = 0;
    while (offset < pending.length && batch.length < 100 && size + pending[offset].size <= blobBatchBytes) {
      size += pending[offset].size;
      batch.push(pending[offset++]);
    }
    const contents = await readBlobs(git, batch);
    for (const [index, file] of batch.entries()) {
      signal.throwIfAborted();
      const before = Buffer.byteLength(JSON.stringify(file.row));
      const content = contents[index];
      file.row.symbols = await extractCodeSymbols(file.language, content);
      if (semantic && !content.includes(0)) file.row.context = content.subarray(0, 700).toString('utf8');
      bytes += Buffer.byteLength(JSON.stringify(file.row)) - before;
      if (bytes > maxSnapshotBytes) throw new Error('Repository exceeds the 24 MiB code index limit.');
      if (index % 4 === 3) await yieldToGateway();
    }
  }
}

export async function indexGitRevision({ directory, repository, revision, token, testRemote, previous, signal, semantic }) {
  const [owner, name] = githubRepo(repository);
  if (!revisionFormat.test(revision)) throw new Error('An exact GitHub commit is required for indexing.');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const git = (args, options) => repositoryGit(directory, args, { signal, ...options });
  if (!await access(join(directory, 'HEAD')).then(() => true, () => false)) await git(['init', '--bare', '--quiet']);
  const remote = testRemote ?? `https://github.com/${owner}/${name}.git`;
  await git(['-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--depth=1', '--quiet', '--',
    remote, `+${revision}:refs/agrippa/index`], { token });
  const files = await trackedFiles(git, revision);
  const prior = new Map((previous?.files ?? []).map(row => [row.path, row]));
  const pending = [];
  const next = [];
  let reused = 0;
  for (const file of files) {
    const matching = prior.get(file.path);
    prior.delete(file.path);
    if (matching?.blob === file.blob) {
      next.push(matching);
      reused++;
      continue;
    }
    const row = { path: file.path, blob: file.blob, symbols: [] };
    next.push(row);
    const language = symbolLanguage(file.path);
    if (language && file.size && file.size <= symbolFileLimit) pending.push({ ...file, language, row });
  }
  await indexSymbols(git, pending, signal, Buffer.byteLength(JSON.stringify(next)), semantic);
  return { files: next, stats: { reused, parsed: pending.length, deleted: prior.size } };
}
