import assert from 'node:assert/strict';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const issueFixturePath = process.env.ATLASSIAN_FIXTURE_ISSUE_PATH;
const planningFixturePath = process.env.ATLASSIAN_FIXTURE_PLANNING_STATE;
const reviewedChanges = process.env.ATLASSIAN_FIXTURE_REVIEWED === '1';
const canWrite = issueFixturePath || planningFixturePath || reviewedChanges || process.env.ATLASSIAN_FIXTURE_TOOL_DRAFT === '1';
const changeFields = { summary: 'Original Jira summary', description: null, status: { id: '1', name: 'Open' } };
const grantedScopes = ['read:content-details:confluence', 'read:page:confluence', 'read:jira-work', ...(canWrite ? ['write:jira-work'] : [])];
const origin = 'https://fixture.atlassian.net';
const sites = [
  { id: 'secondary', name: 'Secondary site', url: 'https://secondary.atlassian.net', scopes: grantedScopes },
  { id: 'engineering', name: 'Engineering', url: origin, scopes: grantedScopes },
  { id: 'jira-only', name: 'Jira only', url: 'https://jira-only.atlassian.net', scopes: ['read:jira-work'] },
];
const retryPage = { id: '100', type: 'page', status: 'current', title: 'Retry design', _links: { webui: '/spaces/ENG/pages/100/Retry+design' } };

function log(event) {
  appendFileSync(process.env.ATLASSIAN_FIXTURE_LOG, JSON.stringify(event) + '\n');
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (!['https://api.atlassian.com', 'https://auth.atlassian.com'].includes(url.origin)) return realFetch(input, options);
  assert.equal(options.redirect, 'error');
  if (url.origin === 'https://auth.atlassian.com') {
    assert.equal(url.pathname, '/oauth/token');
    assert.equal(options.method, 'POST');
    const exchange = JSON.parse(options.body);
    assert.equal(exchange.client_id, 'fixture-atlassian-client');
    assert.equal(exchange.client_secret, 'fixture-atlassian-secret');
    assert.equal(exchange.grant_type, 'authorization_code');
    assert.equal(exchange.redirect_uri, process.env.ATLASSIAN_CALLBACK_URL);
    assert(['alice', 'bob', 'no-site', 'expired'].includes(exchange.code));
    log({ exchange: exchange.code });
    return Response.json({ access_token: 'fixture-atlassian-token-' + exchange.code, expires_in: exchange.code === 'expired' ? 0.2 : 3600 });
  }
  const account = new Headers(options.headers).get('authorization')?.match(/^Bearer fixture-atlassian-token-(alice|bob|no-site|expired)$/)?.[1];
  assert(account, 'Requests must use the caller’s OAuth grant');
  log({ account, path: url.pathname });
  if (reviewedChanges && url.pathname === '/ex/jira/engineering/rest/api/3/issue/ENG-41') {
    if (account !== 'alice') return Response.json({}, { status: 404 });
    if (options.method === 'GET' || options.method === undefined) return Response.json({ id: '41', fields: changeFields });
    assert.equal(options.method, 'PUT');
    const { fields } = JSON.parse(options.body);
    assert.deepEqual(fields, { summary: 'Reviewed Jira summary' });
    Object.assign(changeFields, fields);
    return new Response(null, { status: 204 });
  }
  if (planningFixturePath && url.pathname.startsWith('/ex/jira/engineering/rest/api/3/')) {
    const state = JSON.parse(readFileSync(planningFixturePath, 'utf8'));
    const keys = Object.keys(state.estimates);
    if (url.pathname.endsWith('/search/jql')) {
      const { jql, fields } = JSON.parse(options.body);
      assert(jql.startsWith('key in (') || jql.includes('release dashboard'));
      const issues = keys.filter(key => jql.includes('release dashboard') || jql.includes(key)).map(key => ({ key, fields: {
        summary: `Release dashboard ${key}`, description: 'Update the release dashboard and verify rollbacks.',
        status: { name: 'Open' }, priority: { name: 'High' }, timeoriginalestimate: state.estimates[key],
        ...(fields.includes('customfield_10016') && { customfield_10016: key === 'PLAN-4' ? 2 : null }),
      } }));
      return Response.json({ isLast: true, issues: account === 'alice' ? issues : [] });
    }
    const key = /\/issue\/(PLAN-\d+)$/.exec(url.pathname)?.[1];
    assert(key && keys.includes(key));
    if (account !== 'alice') return Response.json({}, { status: 404 });
    if (options.method !== 'PUT') {
      const field = url.searchParams.get('fields');
      assert(['labels', 'timeoriginalestimate'].includes(field));
      return Response.json({ fields: { [field]: field === 'labels' ? state.labels[key] ?? [] : state.estimates[key] } });
    }
    const payload = JSON.parse(options.body);
    if (payload.fields) {
      const duration = payload.fields?.timetracking?.originalEstimate;
      assert.match(duration, /^\d+m$/);
      assert.deepEqual(payload, { fields: { timetracking: { originalEstimate: duration } } });
      state.estimates[key] = parseInt(duration, 10) * 60;
      state.writes.push({ key, duration });
    } else {
      const [operation] = payload.update.labels;
      const labels = state.labels[key] ?? [];
      state.labels[key] = operation.add ? [...new Set([...labels, operation.add])] : labels.filter(label => label !== operation.remove);
    }
    writeFileSync(planningFixturePath, JSON.stringify(state));
    return key === 'PLAN-3' && payload.fields ? Response.json({}, { status: 502 }) : new Response(null, { status: 204 });
  }
  if (process.env.ATLASSIAN_FIXTURE_TOOL_DRAFT === '1' && url.pathname === '/ex/jira/engineering/rest/api/3/issue') {
    assert.equal(account, 'alice');
    assert.equal(options.method, 'POST');
    const { fields } = JSON.parse(options.body);
    assert.equal(fields.project.key, 'ENG');
    assert.equal(fields.description.type, 'doc');
    return Response.json({ key: 'ENG-42' }, { status: 201 });
  }
  if (issueFixturePath && url.pathname === '/ex/jira/engineering/rest/api/3/issue/ENG-41') {
    if (account !== 'alice') return Response.json({}, { status: 404 });
    const state = JSON.parse(readFileSync(issueFixturePath, 'utf8'));
    if (options.method === 'GET') {
      assert.equal(url.searchParams.get('fields'), 'summary,description');
      return Response.json({ id: '10041', key: 'ENG-41', fields: state.fields });
    }
    assert.equal(options.method, 'PUT');
    const { fields } = JSON.parse(options.body);
    assert.deepEqual(Object.keys(fields).sort(), ['description', 'summary']);
    assert.equal(fields.description.type, 'doc');
    assert.equal(fields.description.content.at(-1).type, 'bulletList');
    assert.doesNotMatch(JSON.stringify(fields), /README\.md|src\/|fixtureScopeEvidence/);
    if (state.denyWrite) return Response.json({}, { status: 403 });
    writeFileSync(issueFixturePath, JSON.stringify({ ...state, fields, writes: state.writes + 1 }));
    return state.loseResponse ? Response.json({}, { status: 503 }) : new Response(null, { status: 204 });
  }
  if (/^\/ex\/jira\/(engineering|jira-only)\/rest\/api\/3\/search\/jql$/.test(url.pathname)) {
    assert.equal(options.method, 'POST');
    const { jql, nextPageToken, fields } = JSON.parse(options.body);
    if (process.env.ATLASSIAN_FIXTURE_CODE_INDEX === '1') {
      assert(['key = ENG-41', 'assignee = currentUser() ORDER BY updated DESC'].includes(jql));
      return Response.json({ isLast: true, issues: account === 'alice' ? [{ key: 'ENG-41', fields: {
        summary: 'Recover from a failed settlement attempt',
        description: 'Try a settlement again after an intermittent failure. INDEX_JIRA_REQUIREMENT',
        status: { name: 'Open' }, issuetype: { name: 'Task' },
      } }] : [] });
    }
    if (process.env.ATLASSIAN_FIXTURE_JIRA_WORK === '1') {
      const tickets = [
        { key: 'ENG-41', fields: { summary: 'Update the service and gateway', description: 'MULTI_REPO_JIRA_REQUIREMENT: update tester/service-fixture and the gateway.',
          status: { name: 'Open' }, issuetype: { name: 'Task' } } },
        { key: 'ENG-42', fields: { summary: 'Check the fallback', description: 'TICKET_FROM_CHAT_REQUIREMENT: check the fallback behavior.',
          status: { name: 'In progress' }, issuetype: { name: 'Story' } } },
        { key: 'ENG-43', fields: { summary: 'Bob’s private task', description: 'BOB_ONLY_REQUIREMENT', status: { name: 'Open' } } },
      ];
      if (jql === 'assignee = currentUser() ORDER BY updated DESC') {
        assert.deepEqual(fields, ['summary', 'status', 'issuetype']);
        if (account === 'bob') return Response.json({ isLast: true, issues: [tickets[2]] });
        assert(!nextPageToken || nextPageToken === 'alice-next-page');
        return nextPageToken ? Response.json({ isLast: true, issues: [tickets[1]] })
          : Response.json({ isLast: false, nextPageToken: 'alice-next-page', issues: [tickets[0]] });
      }
      assert.match(jql, /^key = ENG-4[123]$/);
      return Response.json({ isLast: true, issues: (account === 'alice' ? tickets.slice(0, 2) : tickets.slice(2))
        .filter(issue => jql === 'key = ' + issue.key) });
    }
    const knowledgeSearch = process.env.ATLASSIAN_FIXTURE_CHAT_KNOWLEDGE === '1' && jql.startsWith('text ~');
    const automaticSearch = process.env.ATLASSIAN_FIXTURE_AUTO_CHAT === '1' && jql.startsWith('text ~') && jql.includes('worker marker');
    if (automaticSearch) assert.match(jql, /worker marker.*ORDER BY updated DESC/);
    else assert.equal(jql, knowledgeSearch ? 'text ~ "deployment" OR text ~ "retries" OR text ~ "design" OR text ~ "knowledge" ORDER BY updated DESC' : 'key = ENG-41');
    return Response.json({ isLast: true, issues: account === 'alice' ? [{
      key: 'ENG-41', fields: {
        summary: 'Document the worker marker', description: 'Run the proposal scope fixture for the README.',
        status: { name: 'Open' }, issuetype: { name: 'Task' }, project: { key: 'ENG' },
      },
    }] : [] });
  }
  assert.equal(options.method, 'GET');
  if (url.pathname === '/oauth/token/accessible-resources') return Response.json(account === 'no-site' ? [] : sites);
  if (url.pathname === '/ex/confluence/engineering/wiki/rest/api/search') {
    if (process.env.ATLASSIAN_FIXTURE_AUTO_CHAT === '1' && url.searchParams.get('cql') === 'type = page AND text ~ "retry design"') {
      assert.equal(url.searchParams.get('limit'), '3');
    } else if (process.env.ATLASSIAN_FIXTURE_CHAT_KNOWLEDGE === '1') {
      assert.equal(url.searchParams.get('cql'), 'type = page AND text ~ "deployment retries design"');
      assert.equal(url.searchParams.get('limit'), '3');
    } else {
      assert.equal(url.searchParams.get('cql'), 'type = page AND text ~ "why \\"retry\\" matters" AND space = "ENG"');
      assert.equal(url.searchParams.get('limit'), '4');
    }
    return Response.json({ results: account === 'alice' ? [{ content: retryPage, excerpt: 'The <strong>retry</strong> design &amp; rationale' }] : [] });
  }
  if (url.pathname === '/ex/confluence/engineering/wiki/api/v2/pages/100') {
    assert.equal(url.searchParams.get('body-format'), 'storage');
    if (account !== 'alice') return Response.json({ message: 'FIXTURE_PRIVATE_UPSTREAM_ERROR' }, { status: 404 });
    return Response.json({ ...retryPage, body: { storage: {
      value: '<h2>Rationale</h2><p>FIXTURE_CONFIDENTIAL_DESIGN &amp; evidence.</p><script>FIXTURE_SCRIPT</script>',
    } }, version: { number: 7 } });
  }
  assert.fail('Unexpected Atlassian fixture request ' + url.pathname);
};
