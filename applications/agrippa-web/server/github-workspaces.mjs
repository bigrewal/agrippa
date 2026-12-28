import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { githubBranch, githubRepo } from './github-pat.mjs';

export function repositoryGit(cwd, args, { token, date, signal, input, encoding = 'utf8', maxBuffer = 2_000_000 } = {}) {
  const environment = Object.fromEntries(['PATH', 'TMPDIR', 'LANG', 'LC_ALL', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'SystemRoot'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  Object.assign(environment, { GIT_TERMINAL_PROMPT:'0', GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null' });
  if (token) Object.assign(environment, { GIT_CONFIG_COUNT:'1', GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0:`Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` });
  if (date) Object.assign(environment, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['-c','credential.helper=','-c','http.followRedirects=false', ...args],
      { cwd, env:environment, timeout:120_000, maxBuffer, encoding, signal },
      (error, stdout) => error ? reject(new Error('Git could not access the GitHub repository. Check repository access and token permissions.')) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function git(cwd, args, token, date) {
  return repositoryGit(cwd, args, { token, date });
}

// testRemote is only passed directly by local tests, never from an HTTP request.
export async function cloneGitHubWorkspace({ repository, branch, revision, token, destination, parent, testRemote, shallow = false }) {
  const [owner, repo] = githubRepo(repository);
  githubBranch(branch);
  if (!/^[0-9a-f]{40}$/i.test(revision)) throw new Error('Invalid GitHub revision.');
  const remote = testRemote ?? `https://github.com/${owner}/${repo}.git`;
  try {
    await git(parent, ['clone','--no-local','--no-hardlinks','--single-branch', ...(shallow ? ['--depth=1'] : []),'--branch',branch,'--',remote,destination], token);
    const actual = (await git(destination,['rev-parse','--verify','HEAD'],token)).trim();
    if (actual !== revision) throw new Error('The branch changed while it was being opened. Choose it again.');
    return actual;
  } catch (error) { await rm(destination,{recursive:true,force:true}); throw error; }
}

export async function prepareGitHubCommit({ repository, branch, revision, token, destination, parent, patch, message, date, testRemote }) {
  await cloneGitHubWorkspace({ repository, branch, revision, token, destination, parent, testRemote });
  const patchPath = join(parent,'approved.patch');
  await writeFile(patchPath, patch, { mode:0o600 });
  try {
    await git(destination,['apply','--index','--binary','--',patchPath],token);
    await git(destination,['-c','user.name=Agrippa','-c','user.email=agrippa@localhost','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','--no-verify','-m',message],token,date);
    return (await git(destination,['rev-parse','--verify','HEAD'],token)).trim();
  } finally { await rm(patchPath,{force:true}); }
}

export async function pushGitHubCommit({ destination, branch, token }) {
  if (!/^codex\/agrippa-[0-9a-f-]{36}$/i.test(branch)) throw new Error('Invalid publishing branch.');
  await git(destination,['push',`--force-with-lease=refs/heads/${branch}:`,'--','origin',`HEAD:refs/heads/${branch}`],token);
}
