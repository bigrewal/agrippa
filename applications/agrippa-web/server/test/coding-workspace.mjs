import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyWorkspaceDiff, createCodingWorkspace, diffVersion, repositoryBranches, repositoryRoot, workspaceDiff } from '../coding-workspace.mjs';

const root = await mkdtemp(join(tmpdir(), 'agrippa-workspace-test-'));
const source = join(root, 'source');
const target = join(root, 'workspace');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
try {
  await import('node:fs/promises').then(fs => fs.mkdir(source));
  git(source, 'init', '-q');
  await writeFile(join(source, 'tracked.txt'), 'original\n');
  await writeFile(join(source, '.gitignore'), 'secret.env\n');
  git(source, 'add', '.');
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
  const revision = git(source, 'rev-parse', 'HEAD').trim();
  await writeFile(join(source, 'tracked.txt'), 'user changes\n');
  await writeFile(join(source, 'draft.txt'), 'untracked user file\n');
  await writeFile(join(source, 'secret.env'), 'ignored\n');
  assert.equal(await repositoryRoot(source), await realpath(source));
  const baseline = await createCodingWorkspace(source, target, root, revision);
  assert.equal(await readFile(join(target, 'tracked.txt'), 'utf8'), 'user changes\n');
  assert.equal(await readFile(join(target, 'draft.txt'), 'utf8'), 'untracked user file\n');
  await assert.rejects(readFile(join(target, 'secret.env')));
  assert.equal(await workspaceDiff(target, baseline), '');
  await writeFile(join(target, 'tracked.txt'), 'agent changes\n');
  await writeFile(join(target, 'draft.txt'), 'edited user file\n');
  await writeFile(join(target, 'new.txt'), 'new agent file\n');
  const diff = await workspaceDiff(target, baseline);
  assert(diff.includes('+agent changes') && diff.includes('+new agent file'));
  assert(diff.includes('+edited user file'));
  assert(!diff.includes('+untracked user file'));
  assert.equal(await readFile(join(source, 'tracked.txt'), 'utf8'), 'user changes\n');
  const patch = join(root, 'review.patch');
  await writeFile(patch, diff);
  git(source, 'apply', '--check', patch);
  await assert.rejects(applyWorkspaceDiff(source, target, baseline, '0'.repeat(64)), /updated since you reviewed/);
  await writeFile(join(source, 'tracked.txt'), 'conflicting change\n');
  await assert.rejects(applyWorkspaceDiff(source, target, baseline, diffVersion(diff)), /conflict/);
  assert.equal(await readFile(join(source, 'draft.txt'), 'utf8'), 'untracked user file\n');
  await assert.rejects(readFile(join(source, 'new.txt')));
  await writeFile(join(source, 'tracked.txt'), 'user changes\n');
  const nextBaseline = await applyWorkspaceDiff(source, target, baseline, diffVersion(diff));
  assert.equal(await readFile(join(source, 'tracked.txt'), 'utf8'), 'agent changes\n');
  assert.equal(await readFile(join(source, 'draft.txt'), 'utf8'), 'edited user file\n');
  assert.equal(await readFile(join(source, 'new.txt'), 'utf8'), 'new agent file\n');
  await assert.rejects(applyWorkspaceDiff(source, target, baseline, diffVersion(diff)), /conflict/);
  assert.equal(await workspaceDiff(target, nextBaseline), '');
  await writeFile(join(target, 'new.txt'), 'second agent change\n');
  const nextDiff = await workspaceDiff(target, nextBaseline);
  await applyWorkspaceDiff(source, target, nextBaseline, diffVersion(nextDiff));
  assert.equal(await readFile(join(source, 'new.txt'), 'utf8'), 'second agent change\n');
  git(source, 'branch', 'feature/example', revision);
  const catalog = await repositoryBranches(source);
  assert(catalog.branches.some(branch => branch.name === 'feature/example' && branch.revision === revision));
  const branchTarget = join(root, 'branch-workspace');
  const branchBaseline = await createCodingWorkspace(source, branchTarget, root, revision, '.scratch', undefined, false);
  assert.equal(await readFile(join(branchTarget, 'tracked.txt'), 'utf8'), 'original\n');
  await assert.rejects(readFile(join(branchTarget, 'draft.txt')), { code: 'ENOENT' });
  assert.equal(await workspaceDiff(branchTarget, branchBaseline), '');
  const bin = join(root, 'fake-bin'), ready = join(root, 'git-ready'), exited = join(root, 'git-exited');
  await mkdir(bin);
  await writeFile(join(bin, 'git'), `#!/bin/sh\ntrap 'sleep 0.2; touch "${exited}"; exit 0' TERM\ntouch "${ready}"\nwhile :; do sleep 0.05; done\n`);
  await chmod(join(bin, 'git'), 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}:${previousPath}`;
  try {
    const controller = new AbortController();
    const preparing = createCodingWorkspace(source, join(root, 'cancelled-workspace'), root, revision, '.scratch', controller.signal);
    for (let attempt = 0; attempt < 200; attempt++) {
      try { await access(ready); break; } catch { await new Promise(resolve => setTimeout(resolve, 10)); }
    }
    await access(ready);
    controller.abort();
    await assert.rejects(preparing);
    await access(exited);
    await assert.rejects(access(join(root, 'cancelled-workspace')), { code: 'ENOENT' });
  } finally { process.env.PATH = previousPath; }
  console.log('Passed: isolated workspace, review version, atomic conflict rejection and applying changes.');
} finally { await rm(root, { recursive: true, force: true }); }
