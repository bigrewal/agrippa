import assert from 'node:assert/strict';
import { getJiraIssue, searchJira } from '../jira-search.mjs';

const config = { base: 'https://example.atlassian.net', authorization: 'Basic fixture' };
let requests = [];
const fixture = async (url, options) => {
  requests.push({ url, options, body: JSON.parse(options.body) });
  return Response.json({ issues: [{ key: 'TEAM-123', fields: { summary: 'Example', status: { name: 'Open' }, project: { key: 'TEAM' }, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Details' }] }] } } }], isLast: false, nextPageToken: 'page-2' });
};
const result = await searchJira(config, { query: 'a" OR project = SECRET', limit: 2 }, fixture);
assert.equal(result.issues[0].description, 'Details');
assert.equal(result.issues[0].url, 'https://example.atlassian.net/browse/TEAM-123');
assert.equal(result.nextPageToken, 'page-2');
assert.equal(requests[0].url, 'https://example.atlassian.net/rest/api/3/search/jql');
assert.equal(requests[0].options.redirect, 'error');
assert.match(requests[0].body.jql, /^text ~ "/);
await searchJira(config, { query: 'abc', nextPageToken: 'page-2' }, fixture);
assert.equal(requests[1].body.nextPageToken, 'page-2');
assert.equal((await getJiraIssue(config, { key: 'team-123' }, fixture)).issue.key, 'TEAM-123');
assert.equal(requests[2].body.jql, 'key = TEAM-123');
assert.equal((await getJiraIssue(config, { key: 'team-124' }, fixture)).issue, null);
await assert.rejects(searchJira(null, { query: 'test' }), /not configured/);
await assert.rejects(getJiraIssue(config, { key: 'TEAM-123 OR project = SECRET' }), /valid Jira issue key/);
await assert.rejects(searchJira(config, { query: 'test', limit: 26 }, fixture), /limit/);
for (const [status, message] of [[401, /access was denied/], [403, /access was denied/], [429, /rate limit/], [500, /failed/]]) {
  await assert.rejects(searchJira(config, { query: 'test' }, async () => new Response('', { status })), message);
}
console.log('Passed: Jira search, issue lookup, paging and error handling.');
