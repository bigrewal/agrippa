import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';

const hour = 3600;
const sprint24 = { id: 24, name: 'Sprint 24', endDate: '2026-08-20T00:00:00Z' };
const sprint25 = { id: 25, name: 'Sprint 25', endDate: '2026-09-03T00:00:00Z' };
const jiraOrigin = 'https://fixture.atlassian.net';
const authorization = 'Basic ' + Buffer.from('fixture@example.invalid:fixture-token').toString('base64');
const issue = (key, estimate, logged, { sprints = [sprint24], subtasks = [], subtask = false } = {}) => ({
  key, fields: {
    summary: key === 'ENG-1' ? 'Private fixture title' : 'Analytics issue ' + key,
    timeoriginalestimate: estimate === null ? null : estimate * hour,
    timespent: logged === null ? null : logged * hour,
    customfield_10020: sprints, customfield_10001: { name: 'Platform team' },
    assignee: { displayName: 'Private fixture assignee' }, issuetype: { subtask },
    subtasks: subtasks.map(key => ({ key })),
  },
});
const issues = [
  issue('ENG-1', 16, 20, { subtasks: ['ENG-11', 'ENG-12'] }),
  issue('ENG-2', 12, 10, { sprints: [sprint24, sprint25] }),
  issue('ENG-3', null, 11, { sprints: [sprint25] }),
  issue('ENG-4', 0, 4, { sprints: [sprint25], subtasks: ['ENG-19'] }),
  issue('ENG-5', 5, 0, { subtask: true }),
  issue('ENG-6', 5, null, { sprints: ['com.atlassian.greenhopper.service.sprint.Sprint@[id=25,rapidViewId=3,state=CLOSED,name=Sprint 25,endDate=<null>]'] }),
];
const children = [
  { key: 'ENG-11', fields: { parent: { key: 'ENG-1' }, timeoriginalestimate: 6 * hour } },
  { key: 'ENG-12', fields: { parent: { key: 'ENG-1' }, timeoriginalestimate: 8 * hour } },
  { key: 'ENG-13', fields: { parent: { key: 'ENG-2' }, timeoriginalestimate: 10 * hour } },
  { key: 'ENG-14', fields: { parent: { key: 'ENG-2' }, timeoriginalestimate: null } },
];
const byProject = {
  ENG: issues,
  BIG: Array.from({ length: 63 }, (_, i) => issue('BIG-' + (i + 1), 1, 0)),
  EMPTY: [],
};

function list(issues, nextPageToken, maxResults) {
  const offset = Number(nextPageToken ?? 0);
  // Short responses exercise search pagination, even though the gateway asks for more.
  const page = issues.slice(offset, offset + Math.min(22, maxResults));
  const next = offset + page.length;
  return Response.json({ issues: page, isLast: next >= issues.length, ...(next < issues.length && { nextPageToken: String(next) }) });
}

const original = globalThis.fetch;
globalThis.fetch = async function jiraAnalyticsFixture(input, options = {}) {
  const url = new URL(input);
  if (url.origin !== jiraOrigin) return original(input, options);
  const { method } = options;
  assert.equal(new Headers(options.headers).get('authorization'), authorization);
  const payload = options.body && JSON.parse(options.body);
  if (process.env.JIRA_FIXTURE_LOG) {
    appendFileSync(process.env.JIRA_FIXTURE_LOG, JSON.stringify({ method, path: url.pathname + url.search, ...payload }) + '\n');
  }
  if (method === 'GET' && url.pathname === '/rest/api/3/field') {
    return Response.json([
      { id: 'customfield_10020', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
      { id: 'customfield_10001', name: 'Team' },
    ]);
  }
  if (method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
    const query = /^project = "([A-Z]+)" AND (?:sprint IS NOT EMPTY|sprint = (\d+)) ORDER BY (?:updated DESC|key ASC)$/.exec(payload.jql);
    if (query) {
      const [, project, sprint] = query;
      const rows = byProject[project];
      assert(rows, payload.jql);
      const filtered = sprint ? rows.filter(row => row.fields.customfield_10020.some(entry =>
        typeof entry === 'string' ? entry.includes('[id=' + sprint + ',') : String(entry.id) === sprint)) : rows;
      return list(filtered, payload.nextPageToken, payload.maxResults);
    }
    const parents = /^parent in \(([A-Z]+-\d+(?:, [A-Z]+-\d+)*)\)$/.exec(payload.jql);
    assert(parents, payload.jql);
    const keys = new Set(parents[1].split(', '));
    return list(children.filter(item => keys.has(item.fields.parent.key)), payload.nextPageToken, payload.maxResults);
  }
  const match = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/worklog$/.exec(url.pathname);
  assert(method === 'GET' && match, 'Unexpected Jira request ' + method + ' ' + url.pathname);
  const [, key] = match;
  const offset = Number(url.searchParams.get('startAt'));
  if (key === 'ENG-4') return Response.json({}, { status: 403 });
  const entries = key === 'ENG-1' ? [7, 13] : key === 'ENG-2' ? [10] : key === 'ENG-3' ? [1, 2, 2, 6] : key === 'ENG-6' ? [6] : [];
  const page = entries.slice(offset, offset + 1).map((duration, i) => ({
    id: String(offset + i + 1), timeSpentSeconds: duration * hour, comment: 'Private fixture worklog',
  }));
  return Response.json({ startAt: offset, total: entries.length, worklogs: page });
};
