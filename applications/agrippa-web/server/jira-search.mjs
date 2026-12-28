const issueKey = /^[A-Z][A-Z0-9_]*-\d+$/i;
export class JiraReadError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const searchFields = ['summary', 'status', 'assignee', 'project', 'description', 'issuetype', 'priority', 'timeoriginalestimate'];

export const jiraReadTools = [
  { name: 'jira_search', description: 'Search accessible Jira issues by text or issue key. Results include Jira links. Read-only.', inputSchema: { type: 'object', additionalProperties: false, required: ['query'], properties: {
    query: { type: 'string', description: 'Search text or an exact issue key.' }, limit: { type: 'integer', minimum: 1, maximum: 25 }, nextPageToken: { type: 'string', description: 'Token returned by a previous search.' },
  } } },
  { name: 'jira_get_issue', description: 'Read an accessible Jira issue by exact issue key, including its description and link. Read-only.', inputSchema: { type: 'object', additionalProperties: false, required: ['key'], properties: { key: { type: 'string' } } } },
];

export function adfText(node, depth = 0) {
  if (!node || depth > 30) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(child => adfText(child, depth + 1)).join('');
  if (typeof node !== 'object') return '';
  if (node.type === 'text') return typeof node.text === 'string' ? node.text : '';
  if (node.type === 'hardBreak') return '\n';
  const text = adfText(node.content, depth + 1);
  return ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(node.type) ? `${text}\n` : text;
}

function normalize(issue, base, storyPointField) {
  if (typeof issue?.key !== 'string' || !issueKey.test(issue.key)) return null;
  const fields = issue.fields ?? {};
  return { key: issue.key, url: `${base}/browse/${encodeURIComponent(issue.key)}`, summary: String(fields.summary ?? '').slice(0, 1000),
    status: fields.status?.name ?? null, assignee: fields.assignee?.displayName ?? null, project: fields.project?.key ?? null,
    issueType: fields.issuetype?.name ?? null, priority: fields.priority?.name ?? null,
    originalEstimateSeconds: Number.isSafeInteger(fields.timeoriginalestimate) && fields.timeoriginalestimate > 0 ? fields.timeoriginalestimate : null,
    description: adfText(fields.description).trim().slice(0, 12000),
    ...(storyPointField && { storyPoints: Number.isFinite(fields[storyPointField]) && fields[storyPointField] > 0 && fields[storyPointField] <= 1000 ? fields[storyPointField] : null }) };
}

export async function searchJira(config, input, request = fetch, signal) {
  if (!config) throw new JiraReadError('Jira is not configured on the gateway.', 503);
  const query = typeof input?.query === 'string' ? input.query.trim() : '';
  if (!query || query.length > 200 || /[\u0000-\u001f]/.test(query)) throw new Error('Jira search must contain 1–200 printable characters.');
  const limit = input.limit ?? 10;
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error('Jira search limit must be between 1 and 25.');
  const token = input.nextPageToken;
  if (token !== undefined && (typeof token !== 'string' || !token || token.length > 2048)) throw new Error('Invalid Jira search page token.');
  // Quote the whole search term as a Jira text-search phrase, then escape it as a JQL string literal.
  const phrase = `"${query.replace(/[\\"+\-&|!(){}\[\]^~*?:/]/g, '\\$&')}"`;
  const jql = issueKey.test(query) ? `key = ${query.toUpperCase()}` : `text ~ "${phrase.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" ORDER BY updated DESC`;
  return queryJira(config, jql, limit, token, request, signal);
}

async function queryJira(config, jql, limit, token, request, signal, fields = searchFields, storyPointField) {
  let response;
  try { response = await (config.request ?? request)(`${config.base}/rest/api/3/search/jql`, { method: 'POST', redirect: 'error', signal: signal ?? AbortSignal.timeout(20_000),
    headers: { ...(config.authorization && { Authorization: config.authorization }), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, fields, maxResults: limit, ...(token ? { nextPageToken: token } : {}) }) }); }
  catch (error) {
    if (error instanceof JiraReadError) throw error;
    throw new JiraReadError('Jira is unavailable. Please try again.', 502);
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new JiraReadError('Jira access was denied. Check the configured credentials and permissions.', 403);
    if (response.status === 429) throw new JiraReadError('Jira rate limit reached. Please try again later.', 429);
    throw new JiraReadError(`Jira search failed (${response.status}).`, 502);
  }
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.issues)) throw new JiraReadError('Jira returned an unexpected search response.', 502);
  return { jql, issues: body.issues.slice(0, limit).map(issue => normalize(issue, config.base, storyPointField)).filter(Boolean),
    isLast: body.isLast === true, nextPageToken: typeof body.nextPageToken === 'string' ? body.nextPageToken : null };
}

export async function getJiraIssue(config, input, request = fetch, signal) {
  const key = typeof input?.key === 'string' ? input.key.trim() : '';
  if (!issueKey.test(key) || key.length > 80) throw new JiraReadError('Enter a valid Jira issue key, such as TEAM-123.', 400);
  if (!config) throw new JiraReadError('Jira is not configured on the gateway.', 503);
  const result = await queryJira(config, 'key = ' + key.toUpperCase(), 1, undefined, request, signal);
  return { issue: result.issues.find(issue => issue.key.toUpperCase() === key.toUpperCase()) ?? null };
}

export async function searchJiraKeywords(config, terms, signal) {
  const escapes = terms.map(term => 'text ~ "' + term.replaceAll('-', ' ') + '"');
  const result = await queryJira(config, escapes.join(' OR ') + ' ORDER BY updated DESC', 3, undefined, fetch, signal);
  return result.issues;
}

export async function assignedJiraIssues(config, token, signal) {
  if (token !== undefined && (typeof token !== 'string' || !token || token.length > 2048)) {
    throw new JiraReadError('Invalid Jira page token.', 400);
  }
  const { issues, nextPageToken, isLast } = await queryJira(config, 'assignee = currentUser() ORDER BY updated DESC', 25, token, fetch, signal,
    ['summary', 'status', 'issuetype']);
  return { issues: issues.map(({ key, url, summary, status, issueType }) => ({ key, url, summary, status, issueType })),
    nextPageToken: isLast || nextPageToken === token ? null : nextPageToken };
}

export async function getPlanningIssues(config, keys, storyPointField, request = fetch) {
  if (!config) return [];
  const results = [];
  for (let index = 0; index < keys.length; index += 20) {
    const batch = keys.slice(index, index + 20);
    if (batch.some(key => !issueKey.test(key))) throw new JiraReadError('Invalid Jira issue key.', 400);
    const found = new Map();
    const tokens = new Set();
    let cursor;
    do {
      const fields = storyPointField ? [...searchFields, storyPointField] : searchFields;
      const page = await queryJira(config, `key in (${batch.join(', ')})`, batch.length, cursor, request, undefined, fields, storyPointField);
      for (const issue of page.issues) if (batch.includes(issue.key)) found.set(issue.key, issue);
      cursor = page.isLast || found.size === batch.length ? null : page.nextPageToken;
      if (cursor && (tokens.has(cursor) || tokens.size >= 4)) throw new JiraReadError('Jira returned an incomplete issue page. Try again.', 502);
      if (cursor) tokens.add(cursor);
    } while (cursor);
    results.push(...found.values());
  }
  return results;
}
