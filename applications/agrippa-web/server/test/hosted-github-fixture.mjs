import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

export const fixtureGitHubRepository = 'tester/agrippa-fixture';
export const secondaryGitHubRepository = 'tester/service-fixture';
export const privateGitHubRepository = 'tester/private-fixture';
export const fixtureGitHubToken = 'hosted-fixture-token-not-for-worker';
export const fixtureProvisioningToken = 'hosted-fixture-project-provisioning';

export async function hostedGitHubFixture(root, { failCreate = true, multiRepository = false, codeIndex = false, greenfield = false } = {}) {
  const seed = join(root, 'github-seed'), remote = join(root, 'github.git');
  await mkdir(seed);
  const git = (...args) => execFileSync('git', args, { cwd: seed, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  await writeFile(join(seed, 'README.md'), 'AgentCore worker fixture\n');
  git('add', 'README.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Initial');
  const revision = git('rev-parse', 'HEAD');
  git('clone', '-q', '--bare', seed, remote);
  const remoteGit = (...args) => git('--git-dir', remote, ...args);
  const repositories = new Map([[fixtureGitHubRepository, { revision, git: remoteGit }]]);
  let secondaryRemote;
  let privateRemote;
  if (multiRepository || codeIndex) {
    await writeFile(join(seed, 'service.txt'), 'Secondary fixture service\n');
    if (codeIndex) {
      await mkdir(join(seed, 'src'));
      await writeFile(join(seed, 'src', 'retry.ts'), 'export function retrySettlement() { return true; }\n');
    }
    git('add', '--all');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Add service');
    secondaryRemote = join(root, 'github-service.git');
    git('clone', '-q', '--bare', seed, secondaryRemote);
    repositories.set(secondaryGitHubRepository, { revision: git('rev-parse', 'HEAD'), git: (...args) => git('--git-dir', secondaryRemote, ...args) });
  }
  if (codeIndex) {
    await writeFile(join(seed, 'src', 'private.ts'), 'export function classifiedOverride() { return false; }\n');
    git('add', '--all');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Add private symbols');
    privateRemote = join(root, 'github-private.git');
    git('clone', '-q', '--bare', seed, privateRemote);
    repositories.set(privateGitHubRepository, { revision: git('rev-parse', 'HEAD'), git: (...args) => git('--git-dir', privateRemote, ...args) });
  }
  const drafts = [];
  const project = { created: null, team: null, creates: 0 };
  const requests = [];
  let writeAccess = true, baseMoved = false, release;
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const json = (status, data) => response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      const provisioning = greenfield && request.headers.authorization === `Bearer ${fixtureProvisioningToken}`;
      if (!provisioning) assert.equal(request.headers.authorization, `Bearer ${fixtureGitHubToken}`);
      if (greenfield && url.pathname === '/repos/tester/template' && request.method === 'GET') {
        assert(provisioning);
        return json(200, { is_template: true });
      }
      if (greenfield && url.pathname === '/repos/tester/template/generate' && request.method === 'POST') {
        assert(provisioning && !project.created);
        const parts = [];
        for await (const part of request) parts.push(part);
        const body = JSON.parse(Buffer.concat(parts));
        assert.equal(body.owner, 'tester');
        assert.equal(body.name, 'new-service');
        assert.equal(body.private, true);
        project.creates++;
        project.created = { id: 42, full_name: 'tester/new-service', private: true, description: body.description };
        repositories.set('tester/new-service', { revision, git: remoteGit });
        return json(201, project.created);
      }
      if (greenfield && request.method === 'PUT' && url.pathname === '/orgs/tester/teams/platform/repos/tester/new-service') {
        assert(provisioning && project.created);
        project.team = 'platform';
        return json(204);
      }
      if (greenfield && provisioning && url.pathname === '/repos/tester/new-service') return json(project.created ? 200 : 404, project.created);
      requests.push(url.pathname);
      const repository = /^\/repos\/([^/]+\/[^/]+)/.exec(url.pathname)?.[1];
      const target = repositories.get(repository);
      if (!target) return json(404, {});
      const prefix = '/repos/' + repository;
      if (request.method === 'GET' && url.pathname === prefix) return json(200, {
        full_name: repository, private: true, default_branch: 'main', permissions: { push: writeAccess },
      });
      if (request.method === 'GET' && url.pathname === prefix + '/issues/41') return json(200, {
        number: 41, title: 'Worker marker feedback', body: 'GITHUB_FIXTURE_FEEDBACK', state: 'open',
        html_url: `https://github.com/${fixtureGitHubRepository}/issues/41`,
      });
      if (request.method === 'GET' && url.pathname.startsWith(prefix + '/branches/')) {
        const name = decodeURIComponent(url.pathname.slice((prefix + '/branches/').length));
        if (name === 'main' && baseMoved) return json(200, { name, commit: { sha: 'b'.repeat(40) } });
        try { return json(200, { name, commit: { sha: target.git('rev-parse', '--verify', 'refs/heads/' + name) } }); }
        catch { return json(404, {}); }
      }
      if (url.pathname === prefix + '/pulls' && request.method === 'GET') {
        assert.equal(url.searchParams.get('state'), 'all');
        return json(200, drafts.filter(item => item.head.repo.full_name === repository && url.searchParams.get('head') === 'tester:' + item.head.ref && url.searchParams.get('base') === item.base.ref));
      }
      if (url.pathname === prefix + '/pulls' && request.method === 'POST') {
        assert(writeAccess);
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const payload = JSON.parse(Buffer.concat(chunks));
        assert.equal(payload.draft, true);
        assert.equal(payload.base, 'main');
        assert.match(payload.head, /^codex\/agrippa-[a-f0-9-]{36}$/);
        assert.equal(target.git('rev-parse', `${payload.head}^`), target.revision);
        const item = {
          ...payload, number: drafts.length + 1, html_url: `https://github.com/${repository}/pull/${drafts.length + 1}`,
          head: { ref: payload.head, sha: target.git('rev-parse', payload.head), repo: { full_name: repository } },
          base: { ref: payload.base, repo: { full_name: repository } },
        };
        drafts.push(item);
        if (failCreate) {
          await new Promise(resolve => { release = resolve; server.emit('draftAccepted'); });
          return json(500, {});
        }
        return json(201, item);
      }
      return json(404, {});
    } catch (error) {
      console.error('GitHub fixture:', error.message);
      response.writeHead(500).end();
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    revision, remote, remoteGit, secondaryRemote, privateRemote, repositories, requests, drafts, project, server, endpoint: `http://127.0.0.1:${server.address().port}`,
    setWriteAccess: value => { writeAccess = value; },
    setBaseMoved: value => { baseMoved = value; },
    setRejectPush: value => remoteGit('config', value ? '--add' : '--unset', 'receive.hideRefs', 'refs/heads/codex/'),
    loseResponse: () => release?.(),
    close() { release?.(); server.closeAllConnections(); server.close(); },
  };
}
