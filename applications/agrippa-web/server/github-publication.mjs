import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { diffVersion } from './coding-workspace.mjs';
import { prepareGitHubCommit, pushGitHubCommit } from './github-workspaces.mjs';

export class PublicationError extends Error {
  constructor(message, status = 409) {
    super(message);
    this.status = status;
  }
}

export async function publishReviewedChanges({
  input, previous, target, hosted, client, token, root, approvedPatchPath, readPatch, save, testRemote,
}) {
  const title = input.title.trim();
  let publication = previous;
  const sameReview = previous?.version === input.version && previous.title === title && previous.body === input.body;
  if (previous?.status === 'created' && sameReview) return previous;
  if (hosted && previous?.status === 'created') throw new PublicationError('This ticket already has a pull request.');
  if (previous && previous.status !== 'created' && !sameReview) {
    throw new PublicationError('Resume the previous publishing attempt with its original review.');
  }
  if (previous && previous.status !== 'created' && (
    previous.base !== target.branch || previous.baseRevision !== target.revision ||
    (previous.repository && previous.repository.toLowerCase() !== target.repository.toLowerCase())
  )) throw new PublicationError('The GitHub publishing destination has changed since the review.');

  const repo = await client.repository(target.repository);
  if (!repo.canPush) throw new PublicationError('The configured GitHub token cannot write to this repository.', 403);
  async function checkBase() {
    const base = await client.branch(repo.fullName, target.branch);
    if (base.sha !== target.revision) throw new PublicationError('The GitHub base branch moved. The reviewed patch still targets the pinned commit.');
  }
  function update(patch) {
    publication = { ...publication, ...patch };
    save(publication);
    return publication;
  }

  if (!previous || previous.status === 'created') {
    const patch = await readPatch();
    if (!patch || diffVersion(patch) !== input.version) {
      throw new PublicationError('The changes have updated since you reviewed them. Refresh and review them again.');
    }
    await checkBase();
    await writeFile(approvedPatchPath, patch, { mode: 0o600 });
    publication = undefined;
    update({
      status: 'preparing', version: input.version, title, body: input.body, repository: repo.fullName,
      branch: `codex/agrippa-${randomUUID()}`, base: target.branch, baseRevision: target.revision,
      createdAt: new Date().toISOString(), commit: null,
    });
  }

  async function readBranch() {
    try { return await client.branch(repo.fullName, publication.branch); }
    catch (error) { if (error.status !== 404) throw error; return null; }
  }
  if (publication.commit) {
    const found = await client.pullRequests(repo.fullName, publication.branch, publication.base, hosted ? publication.commit : undefined);
    if (found.length > 1) throw new PublicationError('Multiple pull requests exist for this branch. Check GitHub before continuing.');
    if (found.length) return update({ status: 'created', pullRequest: found[0] });
  }

  await checkBase();
  const existing = await readBranch();
  if (existing && existing.sha !== publication.commit) {
    throw new PublicationError('The publishing branch already has unexpected content. Check GitHub before continuing.');
  }
  if (!existing) {
    if (publication.status === 'pushed') throw new PublicationError('The publishing branch was removed. Check GitHub before retrying.');
    const patch = await readFile(approvedPatchPath, 'utf8').catch(error => {
      // Older local publishing attempts predate saved review patches.
      if (error.code === 'ENOENT' && !publication.createdAt) return readPatch();
      throw error;
    });
    if (!patch || diffVersion(patch) !== publication.version) throw new PublicationError('The approved patch is unavailable.');
    const temporary = await mkdtemp(join(root, 'github-publish-'));
    try {
      const destination = join(temporary, 'repository');
      const commit = await prepareGitHubCommit({
        repository: repo.fullName, branch: publication.base, revision: publication.baseRevision, token,
        destination, parent: temporary, patch, message: publication.title, date: publication.createdAt, testRemote,
      });
      if (publication.commit && publication.createdAt && commit !== publication.commit) {
        throw new PublicationError('Could not reproduce the approved commit.');
      }
      update({ status: 'prepared', commit });
      await pushGitHubCommit({ destination, branch: publication.branch, token });
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  update({ status: 'pushed' });
  await checkBase();
  if ((await readBranch())?.sha !== publication.commit) throw new PublicationError('GitHub has a different commit on the publishing branch. Check GitHub before continuing.');
  const pullRequest = await client.createPullRequest(repo.fullName, {
    title: publication.title, body: publication.body, head: publication.branch, base: publication.base,
    expectedCommit: hosted ? publication.commit : undefined,
  });
  return update({ status: 'created', pullRequest });
}
