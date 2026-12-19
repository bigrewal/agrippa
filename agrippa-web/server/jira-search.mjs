const issueKey = /^[A-Z][A-Z0-9_]*-\d+$/i;
const searchFields = ['summary', 'status', 'assignee', 'project', 'description'];

export const jiraReadTools = [
  { name: 'jira_search', description: 'Search accessible Jira issues by text or issue key. Results include Jira links. Read-only.', inputSchema: { type: 'object', additionalProperties: false, required: ['query'], properties: {
    query: { type: 'string', description: 'Search text or an exact issue key.' }, limit: { type: 'integer', minimum: 1, maximum: 25 }, nextPageToken: { type: 'string', description: 'Token returned by a previous search.' },
  } } },
  { name: 'jira_get_issue', description: 'Read an accessible Jira issue by exact issue key, including its description and link. Read-only.', inputSchema: { type: 'object', additionalProperties: false, required: ['key'], properties: { key: { type: 'string' } } } },
];

function adfText(node, depth = 0) {
  if (!node || depth > 30) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(child => adfText(child, depth + 1)).join('');
  if (typeof node !== 'object') return '';
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : '';
  if (node.type === 'hardBreak') return '\n';
  const text = adfText(node.content, depth + 1);
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${text}\n` : text;
}

function normalize(issue, base) {
  if (typeof issue?.key !== 'string' || !issueKey.test(issue.key)) return null;
  const fields = issue.fields ?? {};
  return { key: issue.key, url: `${base}/browse/${encodeURIComponent(issue.key)}`, summary: String(fields.summary ?? '').slice(0, 1000),
    status: fields.status?.name ?? null, assignee: fields.assignee?.displayName ?? null, project: fields.project?.key ?? null,
    description: adfText(fields.description).trim().slice(0, 12000) };
}

export async function searchJira(config, input, request = fetch) {
  if (!config) throw new Error('Jira is not configured on the gateway.');
  const query = typeof input?.query === 'string' ? input.query.trim() : '';
  if (!query || query.length > 200 || /[\u0000-\u001f]/.test(query)) throw new Error('Jira search must contain 1–200 printable characters.');
  const limit = input.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error('Jira search limit must be between 1 and 25.');
  const token = input.nextPageToken;
  if (token !== undefined && (typeof token !== 'string' || !token || token.length > 2048)) throw new Error('Invalid Jira search page token.');
  // Quote the whole search term as a Jira text-search phrase, then escape it as a JQL string literal.
  const phrase = `"${query.replace(/[\\"+\-&|!(){}\[\]^~*?:/]/g, '\\$&')}"`;
  const jql = issueKey.test(query) ? `key = ${query.toUpperCase()}` : `text ~ "${phrase.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" ORDER BY updated DESC`;
  let response;
  try { response = await request(`${config.base}/rest/api/3/search/jql`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { Authorization: config.authorization, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, fields: searchFields, maxResults: limit, ...(token ? { nextPageToken: token } : {}) }) }); }
  catch { throw new Error('Jira is unavailable. Please try again.'); }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error('Jira access was denied. Check the configured credentials and permissions.');
    if (response.status === 429) throw new Error('Jira rate limit reached. Please try again later.');
    throw new Error(`Jira search failed (${response.status}).`);
  }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.issues)) throw new Error('Jira returned an unexpected search response.');
  return { jql, issues: body.issues.slice(0, limit).map(issue => normalize(issue, config.base)).filter(Boolean),
    isLast: body.isLast === true, nextPageToken: typeof body.nextPageToken === 'string' ? body.nextPageToken : null };
}

export async function getJiraIssue(config, input, request = fetch) {
  const key = typeof input?.key === 'string' ? input.key.trim() : '';
  if (!issueKey.test(key)) throw new Error('Enter a valid Jira issue key, such as TEAM-123.');
  const result = await searchJira(config, { query: key, limit: 1 }, request);
  return { issue: result.issues.find(issue => issue.key.toUpperCase() === key.toUpperCase()) ?? null };
}
