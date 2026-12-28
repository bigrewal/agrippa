// Read-only GitHub discovery through the configured Codex MCP connection.
// Only these named tools can be invoked; arbitrary browser-provided MCP calls
// are never passed through to the server.
const part = /^[A-Za-z0-9_.-]{1,100}$/;

function parseToolResult(result) {
  if (result?.isError) throw new Error('GitHub could not complete the request. Check the connection and its repository permissions.');
  if (result?.structuredContent && typeof result.structuredContent === 'object') return result.structuredContent;
  const blocks = (result?.content || []).filter(item => item.type === 'text' && typeof item.text === 'string');
  if (blocks.length !== 1 || blocks[0].text.length > 2_000_000) throw new Error('GitHub returned an unexpected response.');
  try { return JSON.parse(blocks[0].text); } catch { throw new Error('GitHub returned an unexpected response.'); }
}

export function githubServerName(servers) {
  const entries = Object.entries(servers).filter(([, config]) => {
    try { const url = new URL(config.url); return url.protocol === 'https:' && url.hostname === 'api.githubcopilot.com' && /^\/mcp\/?$/.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash; }
    catch { return false; }
  });
  if (entries.length !== 1) throw new Error(entries.length ? 'More than one GitHub connection is configured. Keep one connection enabled.' : 'Connect GitHub under MCP to browse repositories.');
  return entries[0][0];
}

export async function githubRepositories(call, page = 1) {
  if (!Number.isInteger(page) || page < 1 || page > 10) throw new Error('Invalid repository page.');
  const user = parseToolResult(await call('get_me', {}));
  if (typeof user.login !== 'string' || !part.test(user.login)) throw new Error('GitHub did not return a valid account.');
  const result = parseToolResult(await call('search_repositories', { query: `user:${user.login}`, page, perPage: 100, minimal_output: false }));
  if (!Array.isArray(result.items)) throw new Error('GitHub returned an unexpected repository list.');
  const repositories = result.items.flatMap(item => {
    const fullName = item.full_name || item.fullName;
    if (typeof fullName !== 'string' || fullName.split('/').length !== 2 || !fullName.split('/').every(value => part.test(value) && value !== '.' && value !== '..')) return [];
    return [{ fullName, private: !!item.private, defaultBranch: typeof item.default_branch === 'string' ? item.default_branch : null }];
  });
  return { account: user.login, repositories, nextPage: result.items.length === 100 && page < 10 ? page + 1 : null };
}

export async function githubBranches(call, fullName, page = 1) {
  if (typeof fullName !== 'string') throw new Error('Invalid repository name.');
  const parts = fullName.split('/');
  if (parts.length !== 2 || !parts.every(value => part.test(value) && value !== '.' && value !== '..')) throw new Error('Invalid repository name.');
  if (!Number.isInteger(page) || page < 1 || page > 10) throw new Error('Invalid branch page.');
  const result = parseToolResult(await call('list_branches', { owner: parts[0], repo: parts[1], page, perPage: 100 }));
  const items = Array.isArray(result) ? result : result.branches;
  if (!Array.isArray(items)) throw new Error('GitHub returned an unexpected branch list.');
  return { branches: items.flatMap(item => typeof item.name === 'string' && item.name.length <= 255 ? [{ name: item.name, sha: typeof item.commit?.sha === 'string' && /^[0-9a-f]{40}$/i.test(item.commit.sha) ? item.commit.sha : null }] : []), nextPage: items.length === 100 && page < 10 ? page + 1 : null };
}
