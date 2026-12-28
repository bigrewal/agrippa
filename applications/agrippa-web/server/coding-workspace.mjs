import { execFile } from 'node:child_process';
import { appendFile, copyFile, lstat, mkdir, mkdtemp, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
const MAX_DIFF = 4_000_000;
function git(cwd, args, options = {}) {
  return new Promise((resolve, reject) => {
    let result;
    const child = execFile('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, maxBuffer: MAX_DIFF * 2, ...options }, (error, stdout) => {
      result = { error, stdout };
    });
    // execFile invokes its callback immediately on abort, before the child has
    // actually exited. Wait for close before removing a partial workspace.
    child.once('close', () => result?.error ? reject(result.error) : resolve(result?.stdout ?? ''));
  });
}

export async function repositoryRoot(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Enter an absolute path to a local Git repository.');
  try { return (await git(path, ['rev-parse', '--show-toplevel'])).trim(); }
  catch { throw new Error('The selected path is not an accessible Git repository.'); }
}

export async function repositoryBranches(path) {
  const root = await repositoryRoot(path);
  const output = await git(root, ['for-each-ref', '--format=%(refname:short)%00%(objectname)', 'refs/heads/']);
  const branches = output.split('\n').filter(Boolean).map(line => {
    const [name, revision] = line.split('\0');
    return { name, revision };
  }).filter(branch => branch.name && /^[0-9a-f]{40,64}$/i.test(branch.revision));
  let current = null;
  try { current = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).trim(); } catch { /* Detached HEAD. */ }
  return { path: root, current, branches };
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function ensureParents(root, path) {
  let current = root;
  for (const part of relative(root, dirname(path)).split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('A workspace directory is a symbolic link or is not a directory.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(current);
    }
  }
}

export async function createCodingWorkspace(source, target, chatDir, revision, scratch = '.agrippa-tmp', signal, includeWorktree = true) {
  const patchPath = join(chatDir, 'initial.patch');
  try {
    const runGit = (cwd, args) => git(cwd, args, { signal });
    signal?.throwIfAborted();
    const sourceRoot = await realpath(source);
    if (inside(sourceRoot, join(await realpath(chatDir), 'workspace'))) throw new Error('The workspace storage directory must be outside the selected repository.');
    const patch = includeWorktree ? await runGit(source, ['diff', '--binary', '--no-ext-diff', revision, '--']) : '';
    const untracked = includeWorktree ? (await runGit(source, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean) : [];
    const submodules = await runGit(source, ['ls-files', '--stage']);
    if (submodules.split('\n').some(line => line.startsWith('160000 '))) throw new Error('Repositories containing submodules are not supported in coding workspaces yet.');
    await runGit(source, ['clone', '--no-local', '--no-hardlinks', '--no-checkout', '--', source, target]);
    await runGit(target, ['checkout', '--detach', revision]);
    if (patch) {
      await writeFile(patchPath, patch, { mode: 0o600 });
      await runGit(target, ['apply', '--binary', '--', patchPath]);
    }
    for (const name of untracked) {
      signal?.throwIfAborted();
      const from = resolve(source, name);
      const to = resolve(target, name);
      if (!inside(source, from) || !inside(target, to) || name.split('/').includes('.git')) throw new Error('A repository path cannot be copied safely.');
      const parent = await realpath(dirname(from));
      if (!inside(sourceRoot, parent)) throw new Error('A repository path points outside the selected repository.');
      const stat = await lstat(from);
      await ensureParents(target, to);
      const targetParent = await realpath(dirname(to));
      if (!inside(await realpath(target), targetParent)) throw new Error('A workspace path points outside the workspace.');
      if (stat.isSymbolicLink()) await symlink(await readlink(from), to);
      else if (stat.isFile()) await copyFile(from, to);
      else throw new Error('A repository file has an unsupported type.');
    }
    // A private baseline records the starting state, so the review shows only agent changes.
    signal?.throwIfAborted();
    await runGit(target, ['add', '-A']);
    await runGit(target, ['-c', 'user.name=Agrippa', '-c', 'user.email=agrippa@localhost', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '--no-verify', '-m', 'Agrippa workspace baseline']);
    // Keep process temporary files inside the sandbox without including them in the patch.
    await mkdir(join(target, scratch));
    await appendFile(join(target, '.git', 'info', 'exclude'), `\n/${scratch}/\n`);
    return (await runGit(target, ['rev-parse', '--verify', 'HEAD'])).trim();
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw new Error(`Could not create the isolated workspace: ${error.message}`);
  } finally { await rm(patchPath, { force: true }); }
}

export async function workspaceDiff(target, baseline) {
  if (!/^[0-9a-f]{40,64}$/i.test(baseline)) throw new Error('The workspace baseline is invalid.');
  const dir = await mkdtemp(join(tmpdir(), 'agrippa-review-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    await git(target, ['read-tree', baseline], { env });
    await git(target, ['add', '-A', '--', '.'], { env });
    const diff = await git(target, ['diff', '--cached', '--binary', '--no-ext-diff', baseline, '--'], { env });
    if (Buffer.byteLength(diff) > MAX_DIFF) throw new Error('The diff exceeds the 4 MB review limit.');
    return diff;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function diffVersion(diff) { return createHash('sha256').update(diff).digest('hex'); }

// The patch is generated on the server, never accepted from the browser. Git's
// check and apply reject conflicts and existing untracked files without a partial apply.
export async function applyWorkspaceDiff(source, target, baseline, expectedVersion) {
  const diff = await workspaceDiff(target, baseline);
  if (!diff) throw new Error('There are no changes to apply.');
  if (diffVersion(diff) !== expectedVersion) throw new Error('The changes have updated since you reviewed them. Refresh and review them again.');
  if (await repositoryRoot(source) !== await realpath(source)) throw new Error('The original repository is no longer available at its recorded path.');
  const dir = await mkdtemp(join(tmpdir(), 'agrippa-apply-'));
  try {
    // Use a private index so taking the next baseline does not change the
    // agent's Git index. This lets later turns be reviewed and applied again.
    const indexEnv = { ...process.env, GIT_INDEX_FILE: join(dir, 'index'), GIT_AUTHOR_NAME: 'Agrippa', GIT_AUTHOR_EMAIL: 'agrippa@localhost', GIT_COMMITTER_NAME: 'Agrippa', GIT_COMMITTER_EMAIL: 'agrippa@localhost' };
    await git(target, ['read-tree', baseline], { env: indexEnv });
    await git(target, ['add', '-A', '--', '.'], { env: indexEnv });
    const tree = (await git(target, ['write-tree'], { env: indexEnv })).trim();
    const nextBaseline = (await git(target, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, '-p', baseline, '-m', 'Agrippa applied changes'], { env: indexEnv })).trim();
    if (diffVersion(await workspaceDiff(target, baseline)) !== expectedVersion) throw new Error('The changes have updated since you reviewed them. Refresh and review them again.');
    const patch = join(dir, 'changes.patch');
    await writeFile(patch, diff, { mode: 0o600 });
    try { await git(source, ['apply', '--check', '--binary', '--', patch]); }
    catch { throw new Error('The changes conflict with the original repository. No changes were applied. Review the repository and try again.'); }
    try { await git(source, ['apply', '--binary', '--', patch]); }
    catch { throw new Error('The changes could not be applied. The repository may have changed; refresh and try again.'); }
    return nextBaseline;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
