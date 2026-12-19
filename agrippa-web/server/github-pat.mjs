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
      response = await fetch(new URL(path, this.#base), { ...options, redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { 'Accept': 'application/vnd.github+json', 'Authorization': `Bearer ${this.#token}`, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Agrippa', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
    } catch { throw new Error('Could not reach GitHub. Check the connection and try again.'); }
    if (!response.ok) {
      const error = new Error(response.status === 401 ? 'GitHub rejected the token. Check or replace it.' : response.status === 403 ? 'GitHub denied access. Check the token permissions.' : response.status === 404 ? 'GitHub repository or branch was not found or is inaccessible.' : 'GitHub could not complete the request.');
      error.status = response.status; throw error;
    }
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

  async repository(repository) {
    const [owner, repo] = githubRepo(repository);
    const item = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
    if (typeof item.full_name !== 'string' || item.full_name.toLowerCase() !== repository.toLowerCase() || typeof item.default_branch !== 'string') throw new Error('GitHub returned unexpected repository metadata.');
    return { fullName: item.full_name, private: item.private === true, defaultBranch: item.default_branch, canPush: item.permissions?.push === true };
  }

  async branch(repository, branch) {
    const [owner, repo] = githubRepo(repository);
    if (typeof branch !== 'string' || !branch || branch.length > 255) throw new Error('Invalid GitHub branch.');
    const result = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches/${encodeURIComponent(branch)}`);
    if (result.name !== branch || !/^[0-9a-f]{40}$/i.test(result.commit?.sha)) throw new Error('GitHub returned unexpected branch metadata.');
    return { name: result.name, sha: result.commit.sha };
  }

  async pullRequests(repository, head, base) {
    const [owner, repo] = githubRepo(repository);
    const params = new URLSearchParams({state:'open',head:`${owner}:${head}`,base,per_page:'100'});
    const result = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?${params}`);
    if (!Array.isArray(result)) throw new Error('GitHub returned an unexpected pull request list.');
    return result.filter(pr => pr?.head?.ref === head && pr?.base?.ref === base).map(pr => this.#pullRequest(pr, repository));
  }

  #pullRequest(pr, repository) {
    const [owner, repo] = githubRepo(repository);
    if (!Number.isSafeInteger(pr?.number) || pr.number < 1 || pr.html_url !== `https://github.com/${owner}/${repo}/pull/${pr.number}`) throw new Error('GitHub returned unexpected pull request metadata.');
    return { number:pr.number, url:pr.html_url, draft:pr.draft === true };
  }

  async createPullRequest(repository, { title, body, head, base }) {
    const [owner, repo] = githubRepo(repository);
    const result = await this.#request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`, { method:'POST', body:JSON.stringify({title,body,head,base,draft:true}) });
    return this.#pullRequest(result, repository);
  }
}
