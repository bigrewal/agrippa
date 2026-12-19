import { appendFileSync } from 'node:fs';
const originalFetch = globalThis.fetch;
globalThis.fetch = async function(input, options) {
  if (String(input) === 'https://fixture.atlassian.net/rest/api/3/search/jql') {
    if (options.headers.Authorization !== `Basic ${Buffer.from('fixture@example.invalid:fixture-token').toString('base64')}`) throw new Error('Unexpected Jira authorization');
    return Response.json({ issues: [{ key:'ENG-123', fields:{ summary:'Existing issue', description:{ type:'doc', content:[{type:'paragraph',content:[{type:'text',text:'Existing details'}]}] } } }], isLast:true });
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
