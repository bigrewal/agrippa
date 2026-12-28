import { appendFileSync } from 'node:fs';
const originalFetch = globalThis.fetch;
let editedIssueReads = 0;
const planningLabels = new Map();
const planningIssues = ['PLAN-1', 'PLAN-2', 'PLAN-3', 'PLAN-4'];
function planningIssue(key) {
  return { key, fields: {
    summary: 'Release dashboard ' + key, status: { name: 'To Do' },
    priority: { name: 'High' }, timeoriginalestimate: key === 'PLAN-1' ? 57600 : null,
  } };
}
globalThis.fetch = async function(input, options) {
  if (String(input) === 'https://fixture.atlassian.net/rest/api/3/search/jql') {
    if (options.headers.Authorization !== `Basic ${Buffer.from('fixture@example.invalid:fixture-token').toString('base64')}`) throw new Error('Unexpected Jira authorization');
    const { jql } = JSON.parse(options.body);
    if (jql.startsWith('key in (') || jql.includes('release dashboard')) {
      const matching = planningIssues.filter(key => jql.includes('release dashboard') || jql.includes(key));
      return Response.json({ issues: matching.map(planningIssue), isLast: true });
    }
    const key = /^key = (ENG-\d+)$/.exec(jql)?.[1];
    if (key === 'ENG-429') return new Response('', { status: 429 });
    if (!['ENG-123', 'ENG-124'].includes(key)) return Response.json({ issues: [], isLast: true });
    const summary = key === 'ENG-124' && ++editedIssueReads > 1 ? 'Updated scope' : 'Existing issue';
    return Response.json({
      issues: [{ key, fields: {
        summary, status: { name: 'To Do' }, issuetype: { name: 'Task' }, priority: { name: 'Normal' },
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Existing details' }] }] },
      } }],
      isLast: true,
    });
  }
  const planMatch = /^https:\/\/fixture\.atlassian\.net\/rest\/api\/3\/issue\/(PLAN-\d+)(?:\?fields=(labels|timeoriginalestimate))?$/.exec(String(input));
  if (planMatch) {
    if (options.headers.Authorization !== `Basic ${Buffer.from('fixture@example.invalid:fixture-token').toString('base64')}`) throw new Error('Unexpected Jira authorization');
    const [, key] = planMatch;
    const previous = planningLabels.get(key) ?? [];
    if (planMatch[2] === 'timeoriginalestimate') return Response.json({ fields: { timeoriginalestimate: planningIssue(key).fields.timeoriginalestimate } });
    if (options.method !== 'PUT') return Response.json({ fields: { labels: previous } });
    const [operation] = JSON.parse(options.body).update.labels;
    planningLabels.set(key, operation.add ? [...new Set([...previous, operation.add])] : previous.filter(label => label !== operation.remove));
    appendFileSync(process.env.JIRA_FIXTURE_LOG, JSON.stringify({ key, ...operation }) + '\n');
    if (key === 'PLAN-2' && operation.add) return new Response('', { status: 502 });
    return new Response(null, { status: 204 });
  }
  if (String(input) !== 'https://fixture.atlassian.net/rest/api/3/issue') return originalFetch(input, options);
  if (options.headers.Authorization !== `Basic ${Buffer.from('fixture@example.invalid:fixture-token').toString('base64')}`) throw new Error('Unexpected Jira authorization');
  const fields = JSON.parse(options.body).fields;
  appendFileSync(process.env.JIRA_FIXTURE_LOG, JSON.stringify({summary:fields.summary,project:fields.project.key}) + '\n');
  await new Promise(resolve => setTimeout(resolve, 100));
  if (fields.summary === 'Unknown result') throw new Error('simulated disconnect');
  if (fields.summary === 'Rejected') return new Response(JSON.stringify({errors:{summary:'Bad summary'}}),{status:400});
  return new Response(JSON.stringify({key:'ENG-123'}),{status:201});
};
