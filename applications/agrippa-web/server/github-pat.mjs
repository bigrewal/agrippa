// PAT-backed GitHub API access. The token remains in the gateway process;
// callers receive only explicitly selected repository metadata.
const namePart = /^[A-Za-z0-9_.-]{1,100}$/;

export function githubRepo(value) {
  if (typeof value !== 'string') throw new Error('Invalid GitHub repository.');
  const parts = value.split('/');
  if (parts.length !== 2 || parts.some(part => !namePart.test(part) || part === '.' || part === '..')) throw new Error('Invalid GitHub repository.');
  return parts;
}

export function githubPage(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 100) throw new Error('Invalid page.');
  return value;
}

export function githubBranch(branch) {
  if (typeof branch !== 'string' || !branch || branch.length > 255 || branch.startsWith('-') ||
      /[\x00-\x20\x7f~^:?*\[\\]/.test(branch) || branch.includes('..') || branch.includes('@{') ||
      branch === '@' || branch.endsWith('.') || branch.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error('Invalid GitHub branch.');
  }
  return branch;
}

export class GitHubPat {
  #token;
  #base;
  constructor(token, base = 'https://api.github.com') {
    if (typeof token !== 'string' || !token.trim() || /[\r\n]/.test(token)) throw new Error('GitHub token is not configured.');
    const url = new URL(base);
    if (url.href !== 'https://api.github.com/' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('Invalid GitHub API endpoint.');
    this.#base = url;
    this.#token = token.trim();
  }

  async #request(path, options = {}) {
    let response;
    try {
      const deadline = AbortSignal.timeout(20_000);
      response = await fetch(new URL(path, this.#base), { ...options, redirect: 'error', signal: options.signal ? AbortSignal.any([options.signal, deadline]) : deadline,
        headers: { 'Accept': 'application/vnd.github+json', 'Authorization': `Bearer ${this.#token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Agrippa', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
    } catch { throw new Error('Could not reach GitHub. Check the connection and try again.'); }
    if (!response.ok) {
      const error = new Error(response.status === 401 ? 'GitHub rejected the token. Check or replace it.' : response.status === 403 ? 'GitHub denied access. Check the token permissions.' : response.status === 404 ? 'GitHub repository or branch was not found or is inaccessible.' : 'GitHub could not complete the request.');
      error.status = response.status; throw error;
    }
    if (response.status === 204) return null;
    const raw = await response.text();
    if (raw.length > 4_000_000) throw new Error('GitHub returned too much data.');
    try { return JSON.parse(raw); } catch { throw new Error('GitHub returned an unexpected response.'); }
  }

  async repositories(page = 1) {
    githubPage(page);
    const items = await this.#request(`/user/repos?per_page=100&page=${page}&affiliation=owner,collaborator,organization_member&sort=updated`);
    if (!Array.isArray(items)) throw new Error('GitHub returned an unexpected repository list.');
    return { repositories: items.flatMap(item => {
      try { githubRepo(item.full_name); } catch { return []; }
      return [{ fullName: item.full_name, private: item.private === true, defaultBranch: typeof item.default_branch === 'string' ? item.default_branch : null }];
    }), nextPage: items.length === 100 && page < 100 ? page + 1 : null };
  }

  async branches(repository, page = 1) {
    const [owner, repo] = githubRepo(repository); githubPage(page);
    const items = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100&page=${page}`);
    if (!Array.isArray(items)) throw new Error('GitHub returned an unexpected branch list.');
    return { branches: items.flatMap(item => typeof item.name === 'string' && item.name.length <= 255 && /^[0-9a-f]{40}$/i.test(item.commit?.sha) ? [{ name: item.name, sha: item.commit.sha }] : []), nextPage: items.length === 100 && page < 100 ? page + 1 : null };
  }

  async repository(repository, signal) {
    const [owner, repo] = githubRepo(repository);
    const item = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { signal });
    if (typeof item.full_name !== 'string' || item.full_name.toLowerCase() !== repository.toLowerCase() || typeof item.default_branch !== 'string') throw new Error('GitHub returned unexpected repository metadata.');
    return { fullName: item.full_name, private: item.private === true, defaultBranch: item.default_branch, canPush: item.permissions?.push === true };
  }

  async repositoryRecord(repository, signal) {
    const [owner, repo] = githubRepo(repository);
    return this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { signal });
  }

  async generateRepository(template, payload) {
    const [owner, repo] = githubRepo(template);
    return this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/generate`, {
      method: 'POST', body: JSON.stringify(payload),
    });
  }

  async grantTeam(repository, team, permission) {
    const [owner, repo] = githubRepo(repository);
    return this.#request(`/orgs/${encodeURIComponent(owner)}/teams/${encodeURIComponent(team)}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
      method: 'PUT', body: JSON.stringify({ permission }),
    });
  }

  async issue(repository, number, signal) {
    const [owner, repo] = githubRepo(repository);
    if (!Number.isSafeInteger(number) || number < 1) throw new Error('Enter a GitHub issue or pull request number.');
    const item = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`, { signal });
    const kind = item?.pull_request ? 'pull' : 'issues';
    const url = `https://github.com/${owner}/${repo}/${kind}/${number}`;
    if (item?.number !== number || item.html_url?.toLowerCase() !== url.toLowerCase() || typeof item.title !== 'string') {
      throw new Error('GitHub returned an unexpected issue or pull request.');
    }
    return { number, title: item.title.slice(0, 255), url, state: String(item.state ?? '').slice(0, 30), body: typeof item.body === 'string' ? item.body.slice(0, 6000) : '' };
  }

  async branch(repository, branch, signal) {
    const [owner, repo] = githubRepo(repository);
    if (typeof branch !== 'string' || !branch || branch.length > 255) throw new Error('Invalid GitHub branch.');
    const result = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`, { signal });
    if (result.name !== branch || !/^[0-9a-f]{40}$/i.test(result.commit?.sha)) throw new Error('GitHub returned unexpected branch metadata.');
    return { name: result.name, sha: result.commit.sha };
  }

  async pullRequests(repository, head, base, expectedCommit) {
    const [owner, repo] = githubRepo(repository);
    const params = new URLSearchParams({state:expectedCommit ? 'all' : 'open',head:`${owner}:${head}`,base,per_page:'100'});
    const result = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${params}`);
    if (!Array.isArray(result)) throw new Error('GitHub returned an unexpected pull request list.');
    return result.filter(pr => pr?.head?.ref === head && pr?.base?.ref === base).map(pr => this.#pullRequest(pr, repository, expectedCommit));
  }

  #pullRequest(pr, repository, expectedCommit) {
    const [owner, repo] = githubRepo(repository);
    if (!Number.isSafeInteger(pr?.number) || pr.number < 1 || pr.html_url !== `https://github.com/${owner}/${repo}/pull/${pr.number}`) throw new Error('GitHub returned unexpected pull request metadata.');
    if (expectedCommit && (pr.head?.sha !== expectedCommit || pr.head.repo?.full_name !== repository || pr.base?.repo?.full_name !== repository)) {
      const error = new Error('GitHub returned a pull request for a different commit or repository. Check GitHub before continuing.');
      error.status = 409;
      throw error;
    }
    return { number:pr.number, url:pr.html_url, draft:pr.draft === true };
  }

  async createPullRequest(repository, { title, body, head, base, expectedCommit }) {
    const [owner, repo] = githubRepo(repository);
    const result = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, { method:'POST', body:JSON.stringify({title,body,head,base,draft:true}) });
    if (expectedCommit && (result.draft !== true || result.head?.ref !== head || result.base?.ref !== base)) throw new Error('GitHub did not return the requested draft pull request.');
    return this.#pullRequest(result, repository, expectedCommit);
  }
}
