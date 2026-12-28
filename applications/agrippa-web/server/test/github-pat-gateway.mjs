import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = await mkdtemp(join(tmpdir(), 'agrippa-github-pat-'));
const repo = join(root,'repo'), remote = join(root,'remote.git'); await mkdir(repo);
const git = (...args) => execFileSync('git',args,{cwd:repo,stdio:['ignore','pipe','pipe']}).toString().trim();
git('init','-q','-b','main'); await writeFile(join(repo,'README.md'),'Fixture repository.\n'); git('add','README.md');
git('-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','Initial');
const revision = git('rev-parse','HEAD'); git('clone','-q','--bare',repo,remote); git('remote','add','origin','https://github.com/tester/example.git');
const token = 'fixture-secret-not-for-ui';
let createdPull = null, createCalls = 0;
const api = createServer((request, response) => {
  assert.equal(request.headers.authorization, `Bearer ${token}`);
  response.setHeader('Content-Type','application/json');
  if (request.url.startsWith('/user/repos?')) response.end(JSON.stringify([{full_name:'tester/example',private:true,default_branch:'main'}]));
  else if (request.url.startsWith('/repos/tester/example/branches?')) response.end(JSON.stringify([{name:'main',commit:{sha:revision}}]));
  else if (request.url.startsWith('/repos/tester/example/branches/')) {
    const name = decodeURIComponent(request.url.slice('/repos/tester/example/branches/'.length));
    try { const sha=execFileSync('git',['--git-dir',remote,'rev-parse','--verify',`refs/heads/${name}`],{stdio:['ignore','pipe','ignore']}).toString().trim(); response.end(JSON.stringify({name,commit:{sha}})); }
    catch { response.statusCode=404; response.end('{}'); }
  }
  else if (request.url === '/repos/tester/example') response.end(JSON.stringify({full_name:'tester/example',private:true,default_branch:'main',permissions:{push:true}}));
  else if (request.method === 'GET' && request.url.startsWith('/repos/tester/example/pulls?')) response.end(JSON.stringify(createdPull ? [createdPull] : []));
  else if (request.method === 'POST' && request.url === '/repos/tester/example/pulls') {
    let body = ''; request.on('data', chunk => { body += chunk; }); request.on('end', () => {
      const input = JSON.parse(body); assert.equal(input.draft,true); createCalls++;
      createdPull = {number:createCalls,html_url:'https://github.com/tester/example/pull/' + createCalls,draft:true,head:{ref:input.head},base:{ref:input.base}};
      // Simulate the upstream creating the PR but losing its response.
      response.statusCode=500; response.end('{}');
    });
  }
  else { response.statusCode=403; response.end('{}'); }
}).listen(0,'127.0.0.1'); await once(api,'listening');
const gateway = spawn(process.execPath,['server/local.mjs'],{env:{...process.env,AGRIPPA_CODEX_BIN:resolve('server/test/interactive-codex.mjs'),AGRIPPA_AGENT_PORT:'0',AGRIPPA_REPO_DIR:repo,AGRIPPA_MODEL_PROVIDER:'xai',XAI_API_KEY:'fixture',AGRIPPA_DATA_DIR:root,AGRIPPA_GITHUB_TOKEN:token,AGRIPPA_TEST_FAIL_GITHUB_ENV:'1',AGRIPPA_GITHUB_TEST:'1',AGRIPPA_GITHUB_TEST_API:`http://127.0.0.1:${api.address().port}`,AGRIPPA_GITHUB_TEST_REMOTE:remote},stdio:['ignore','pipe','inherit']});
try {
  const [start] = await once(gateway.stdout,'data'); const origin=start.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  assert.deepEqual(await (await fetch(`${origin}/api/agent/github/pat/status`)).json(),{configured:true});
  const discover = data => fetch(`${origin}/api/agent/github/pat/discover`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const repos = await discover({kind:'repositories'}); assert.equal(repos.status,200); const list = await repos.json();
  assert.deepEqual(list.repositories,[{fullName:'tester/example',private:true,defaultBranch:'main'}]);
  assert(!JSON.stringify(list).includes(token));
  assert.deepEqual((await (await discover({kind:'branches',repository:'tester/example'})).json()).branches,[{name:'main',sha:revision}]);
  assert.equal((await discover({kind:'branches',repository:'../bad'})).status,400);
  const prepare = data => fetch(`${origin}/api/agent/github/pat/prepare`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  assert.equal((await prepare({repository:'tester/example',branch:'main',sha:'0'.repeat(40)})).status,409);
  const preparedResponse = await prepare({repository:'tester/example',branch:'main',sha:revision}); assert.equal(preparedResponse.status,201);
  const prepared = await preparedResponse.json();
  assert.equal(await readFile(join(prepared.path,'README.md'),'utf8'),'Fixture repository.\n');
  assert(!(await readFile(join(prepared.path,'.git','config'),'utf8')).includes(token));
  assert(!JSON.stringify(prepared).includes(token));
  const id = randomUUID(), requestId = randomUUID();
  const turn = await fetch(`${origin}/api/agent/sessions/${id}/turns`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId,prompt:'question',mode:'code',repositoryPath:prepared.path,modelId:'direct-xai:grok-4.7'})});
  const reader = turn.body.pipeThrough(new TextDecoderStream()).getReader(); let stream = '';
  while (!stream.includes('"type":"interaction"')) { const part = await reader.read(); assert(!part.done,stream); stream += part.value; }
  const interaction = stream.trim().split('\n').map(JSON.parse).find(event => event.type === 'interaction').interaction;
  assert.equal((await fetch(`${origin}/api/agent/sessions/${id}/respond`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({requestId,interactionId:interaction.id,answers:{}})})).status,200);
  while (!(await reader.read()).done) {}
  const chat = await (await fetch(`${origin}/api/agent/sessions/${id}`)).json();
  assert.equal(chat.github.repository,'tester/example'); assert.equal(chat.github.revision,revision);
  assert(!JSON.stringify(chat).includes(token));
  const agentFile = join(root,'chats',id,'workspace','README.md');
  await writeFile(agentFile,'Fixture repository.\nAgent change.\n');
  const diff = await (await fetch(`${origin}/api/agent/sessions/${id}/diff`)).json();
  const publish = version => fetch(`${origin}/api/agent/sessions/${id}/publish`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({version,title:'Test reviewed change',body:'Fixture draft'})});
  assert.equal((await publish('0'.repeat(64))).status,409);
  assert.equal((await publish(diff.version)).status,502);
  const pending = await (await fetch(`${origin}/api/agent/sessions/${id}`)).json();
  assert.equal(pending.publication.status,'pushed');
  assert.equal(execFileSync('git',['--git-dir',remote,'show',`${pending.publication.branch}:README.md`]).toString(),'Fixture repository.\nAgent change.\n');
  const retried = await publish(diff.version); assert.equal(retried.status,200,await retried.clone().text());
  assert.equal((await retried.json()).publication.pullRequest.url,'https://github.com/tester/example/pull/1');
  assert.equal(createCalls,1);
  assert.equal((await publish(diff.version)).status,200); assert.equal(createCalls,1);
  const request = (url, method, body) => fetch(origin + url, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const proposalPath = '/api/agent/proposals';
  const created = (await (await request(proposalPath, 'POST', { title: 'GitHub proposal', description: 'Add fixture review context.' })).json()).proposal;
  const update = async (proposal, action, fields, expected) => {
    const response = await request(proposalPath + '/' + proposal.id, 'PATCH', { version: proposal.version, action, ...fields });
    assert.equal(response.status, expected, await response.clone().text());
    return (await response.json()).proposal;
  };
  const scope = { scope: 'Add the reviewed line.', criteria: 'README contains the line.', risk: '' };
  const submitted = await update(created, 'submit', scope, 200);
  const approved = await update(submitted, 'approve', scope, 200);
  const targets = await (await fetch(origin + proposalPath + '/' + approved.id + '/implementation-targets')).json();
  assert.deepEqual(targets.github, [{ repository: 'tester/example', branch: 'main', revision }]);
  await update(approved, 'implement', { target: 'github', repository: 'tester/another', branch: 'main' }, 409);
  await update(approved, 'implement', { target: 'github', repository: 'tester/example', branch: 'wrong' }, 409);
  const implementation = await update(approved, 'implement', { target: 'github', ...targets.github[0] }, 202);
  const sessionPath = '/api/agent/sessions/' + implementation.implementation.sessionId;
  let active, question;
  for (let i = 0; i < 60; i++) {
    active = await (await fetch(origin + sessionPath)).json();
    question = active.events.find(record => record.event?.type === 'interaction')?.event.interaction;
    if (question || !active.running) break;
    await delay(50);
  }
  assert(question, JSON.stringify(active.events));
  assert.equal(active.proposal.id, approved.id);
  assert.equal((await request(sessionPath + '/respond', 'POST', {
    requestId: active.activeRunId, interactionId: question.id, answers: {},
  })).status, 200);
  for (let i = 0; i < 60; i++) {
    active = await (await fetch(origin + sessionPath)).json();
    if (!active.running) break;
    await delay(50);
  }
  assert.equal(active.implementationStatus, 'completed');
  await writeFile(join(root, 'chats', active.id, 'workspace', 'README.md'), 'Fixture repository.\nReviewed proposal change.\n');
  const checked = await (await fetch(origin + sessionPath + '/diff')).json();
  assert.equal((await request(sessionPath + '/apply', 'POST', { version: checked.version })).status, 409);
  const publishBody = { version: checked.version, title: 'Implement fixture proposal', body: 'Reviewed GitHub proposal' };
  assert.equal((await request(sessionPath + '/publish', 'POST', publishBody)).status, 502);
  const published = await request(sessionPath + '/publish', 'POST', publishBody);
  assert.equal(published.status, 200, await published.clone().text());
  const { publication } = await published.json();
  assert.equal(publication.pullRequest.number, 2);
  const linked = (await (await fetch(origin + proposalPath)).json()).proposals.find(item => item.id === approved.id);
  assert.deepEqual(linked.implementation.pullRequest, publication.pullRequest);
  assert.equal(execFileSync('git',['--git-dir',remote,'show',`${publication.branch}:README.md`]).toString(), 'Fixture repository.\nReviewed proposal change.\n');
  assert.equal((await fetch(origin + sessionPath, { method: 'DELETE' })).status, 204);
  const afterDeletion = (await (await fetch(origin + proposalPath)).json()).proposals.find(item => item.id === approved.id);
  assert.deepEqual(afterDeletion.implementation.pullRequest, publication.pullRequest);
  console.log('Passed: PAT discovery, reviewed publishing, and proposal-to-PR linkage.');
} finally { gateway.kill(); await once(gateway,'close'); api.close(); await rm(root,{recursive:true,force:true}); }
