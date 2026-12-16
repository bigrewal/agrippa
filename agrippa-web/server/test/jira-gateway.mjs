import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const dir = await mkdtemp(join(tmpdir(),'agrippa-jira-gateway-'));
const log = join(dir,'requests.ndjson');
let gateway, origin;
async function start() {
  gateway = spawn(process.execPath,['server/local.mjs'],{env:{...process.env, NODE_OPTIONS:`--import=${resolve('server/test/jira-fetch-fixture.mjs')}`,
    AGRIPPA_CODEX_BIN:resolve('server/test/jira-codex.mjs'), AGRIPPA_AGENT_PORT:'0', AGRIPPA_MODEL_PROVIDER:'xai', AGRIPPA_MODEL:'grok-4.7', XAI_API_KEY:'fixture',
    AGRIPPA_DATA_DIR:dir, AGRIPPA_JIRA_BASE_URL:'https://fixture.atlassian.net', AGRIPPA_JIRA_EMAIL:'fixture@example.invalid', AGRIPPA_JIRA_API_TOKEN:'fixture-token', JIRA_FIXTURE_LOG:log},stdio:['ignore','pipe','inherit']});
  const [output] = await once(gateway.stdout,'data'); origin = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin,output.toString());
}
async function stop() { gateway.kill(); await once(gateway,'close'); gateway = null; }
const json = (method, payload) => ({method,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
async function createDraft() {
  const id = randomUUID();
  const response = await fetch(`${origin}/api/agent/sessions/${id}/turns`,json('POST',{requestId:randomUUID(),prompt:'@Jira Draft a ticket',modelId:'direct-xai:grok-4.7'}));
  assert.equal(response.status,200); const events=(await response.text()).trim().split('\n').map(JSON.parse);
  const draft=events.find(event=>event.type==='jira_draft')?.draft; assert(draft,JSON.stringify(events));
  return draft;
}
try {
  await start();
  const status = await (await fetch(`${origin}/api/agent/status`)).json();
  assert.equal(status.capabilities.find(item => item.id === 'jira')?.status, 'Drafts and Jira creation available');
  const draft=await createDraft();
  await assert.rejects(readFile(log),{code:'ENOENT'});
  const state=await (await fetch(`${origin}/api/agent/jira`)).json(); assert(state.configured); assert(state.drafts.some(item=>item.id===draft.id));
  const url=`${origin}/api/agent/jira/drafts/${draft.sessionId}/${draft.id}`;
  const edit=await fetch(url,json('PATCH',{...draft,summary:'Reviewed issue',version:draft.version})); assert.equal(edit.status,200);
  const reviewed=(await edit.json()).draft;
  assert.equal((await fetch(`${url}/create`,json('POST',{version:draft.version}))).status,409);
  await assert.rejects(readFile(log),{code:'ENOENT'});
  const [one,two] = await Promise.all([fetch(`${url}/create`,json('POST',{version:reviewed.version})),fetch(`${url}/create`,json('POST',{version:reviewed.version}))]);
  assert.deepEqual([one.status,two.status].sort(),[200,409]);
  assert.equal((await readFile(log,'utf8')).trim().split('\n').length,1);
  assert.equal((await (one.status===200 ? one : two).json()).draft.issue.key,'ENG-123');
  assert.equal((await fetch(`${url}/create`,json('POST',{version:reviewed.version}))).status,409);
  const unknown=await createDraft();
  const unknownUrl=`${origin}/api/agent/jira/drafts/${unknown.sessionId}/${unknown.id}`;
  const changed=await (await fetch(unknownUrl,json('PATCH',{...unknown,summary:'Unknown result',version:unknown.version}))).json();
  assert.equal((await fetch(`${unknownUrl}/create`,json('POST',{version:changed.draft.version}))).status,502);
  const interrupted = await createDraft();
  await stop();
  const fs = await import('node:fs/promises');
  const pendingPath = join(dir,'chats',interrupted.sessionId,'jira',`${interrupted.id}.json`);
  const pending = JSON.parse(await fs.readFile(pendingPath,'utf8'));
  pending.state = 'creating';
  await fs.writeFile(pendingPath,JSON.stringify(pending));
  await start();
  const restored=await (await fetch(`${origin}/api/agent/jira`)).json(); assert.equal(restored.drafts.find(item=>item.id===unknown.id).state,'uncertain');
  assert.equal(restored.drafts.find(item=>item.id===interrupted.id).state,'uncertain');
  assert.equal((await fetch(`${origin}/api/agent/jira/drafts/${unknown.sessionId}/${unknown.id}/create`,json('POST',{version:changed.draft.version}))).status,409);
  assert.equal((await readFile(log,'utf8')).trim().split('\n').length,2);
  const unresolvedUrl=`${origin}/api/agent/jira/drafts/${interrupted.sessionId}/${interrupted.id}/resolve`;
  assert.equal((await fetch(unresolvedUrl,json('POST',{version:interrupted.version,resolution:'created',issueKey:'OTHER-99'}))).status,400);
  const linked=await fetch(unresolvedUrl,json('POST',{version:interrupted.version,resolution:'created',issueKey:'ENG-99'}));
  assert.equal((await linked.json()).draft.issue.key,'ENG-99');
  const reopen=await fetch(`${origin}/api/agent/jira/drafts/${unknown.sessionId}/${unknown.id}/resolve`,json('POST',{version:changed.draft.version,resolution:'not-created'}));
  assert.equal((await reopen.json()).draft.state,'draft');
  assert.equal((await readFile(log,'utf8')).trim().split('\n').length,2);
  console.log('Passed: harness draft, reviewed create, concurrent duplicate prevention and uncertain recovery.');
} finally { if(gateway) await stop(); await rm(dir,{recursive:true,force:true}); }
