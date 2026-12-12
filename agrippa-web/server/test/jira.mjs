import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JiraDrafts, createIssue, jiraConfig } from '../jira.mjs';
import { markdownToAdf } from '../jira-adf.mjs';
import { SessionStore } from '../session-store.mjs';

const root = await mkdtemp(join(tmpdir(), 'agrippa-jira-'));
try {
  const store = new SessionStore(root);
  const sessionId = randomUUID(), runId = randomUUID();
  store.save({ id: sessionId, title: 'Test', updatedAt: new Date().toISOString() });
  const drafts = new JiraDrafts(store, { projectKey:'eng', issueType:'Task' });
  const draft = drafts.create(sessionId, runId, { summary:'Investigate bug', description:'Context\n\nAcceptance criteria' });
  assert.equal(draft.projectKey, 'ENG');
  assert.equal(drafts.list(sessionId).length, 1);
  assert.throws(() => drafts.update(sessionId, draft.id, { ...draft, summary:'New' }, 'stale'), /changed/);
  const edited = drafts.update(sessionId, draft.id, { ...draft, summary:'Revised' }, draft.version);
  assert.notEqual(edited.version, draft.version);
  assert.equal(drafts.get(sessionId, draft.id).summary, 'Revised');
  const adf = markdownToAdf('## Acceptance criteria\n\n- **Works** with `code`\n- See [docs](https://example.com)\n\n```js\ncheck()\n```');
  assert.equal(adf.content[0].type, 'heading');
  assert.equal(adf.content[1].type, 'bulletList');
  assert(adf.content[1].content[0].content[0].content.some(item => item.marks?.some(mark => mark.type === 'strong')));
  assert(adf.content[1].content[1].content[0].content.some(item => item.marks?.some(mark => mark.type === 'link')));
  assert.equal(adf.content[2].type, 'codeBlock');
  assert.equal(jiraConfig({}), null);
  assert.throws(() => jiraConfig({AGRIPPA_JIRA_BASE_URL:'http://evil.example', AGRIPPA_JIRA_EMAIL:'x', AGRIPPA_JIRA_API_TOKEN:'x'}), /HTTPS Jira Cloud/);
  const config = jiraConfig({ AGRIPPA_JIRA_BASE_URL:'https://example.atlassian.net', AGRIPPA_JIRA_EMAIL:'test@example.invalid', AGRIPPA_JIRA_API_TOKEN:'fixture' });
  let calls = 0;
  const issue = await createIssue(config, edited, async (url, options) => {
    calls++;
    assert.equal(url, 'https://example.atlassian.net/rest/api/3/issue');
    assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.equal(body.fields.project.key, 'ENG'); assert.equal(body.fields.summary, 'Revised');
    assert.equal(body.fields.description.type, 'doc'); assert.equal(body.fields.description.content[0].content[0].text, 'Context');
    return new Response(JSON.stringify({key:'ENG-42'}),{status:201});
  });
  assert.equal(calls, 1); assert.equal(issue.url,'https://example.atlassian.net/browse/ENG-42');
  await assert.rejects(createIssue(config, edited, async () => new Response(JSON.stringify({errors:{summary:'Invalid summary'}}),{status:400})), /Invalid summary/);
  await assert.rejects(createIssue(config, edited, async () => { throw new Error('timeout'); }), error => error.uncertain === true);
  await assert.rejects(createIssue(config, edited, async () => new Response('{}',{status:201})), error => error.uncertain === true);
  const pending = drafts.transition(edited,{state:'creating'});
  assert.throws(() => drafts.update(sessionId, draft.id, edited, pending.version), /no longer be edited/);
  console.log('Passed: draft validation, versioning, Jira Cloud payload, and uncertain outcomes.');
} finally { await rm(root,{recursive:true,force:true}); }
