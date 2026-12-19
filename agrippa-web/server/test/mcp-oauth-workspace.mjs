// Local OAuth and MCP integration test; all credentials and repositories are disposable.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const registered = process.env.AGRIPPA_TEST_REGISTERED_OAUTH === '1';
const clientSecret = 'fixture-client-secret-keep-private';
const root = await mkdtemp(join(tmpdir(), 'agrippa-oauth-'));
const repo = join(root, 'repo'); await mkdir(repo);
await writeFile(join(repo, 'README.md'), 'OAuth fixture.\n');
for (const args of [['init','-q'],['add','.'],['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','Fixture']]) execFileSync('git', args, { cwd:repo, stdio:'ignore' });
let issuer, challenge, validToken, tokenCounter = 0, authenticatedCalls = 0, lookupCalls = 0, registrations = 0, refreshToken, grants = [], invalidGrants = 0;
const oauth = createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  const url = new URL(req.url, issuer);
  const json = (status, value, headers = {}) => res.writeHead(status, {'content-type':'application/json',...headers}).end(JSON.stringify(value));
  if (url.pathname === '/.well-known/oauth-protected-resource/mcp' || url.pathname === '/.well-known/oauth-protected-resource') return json(200,{resource:`${issuer}/mcp`,authorization_servers:[issuer]});
  if (url.pathname === '/.well-known/oauth-authorization-server') return json(200,{issuer,authorization_endpoint:`${issuer}/authorize`,token_endpoint:`${issuer}/token`,...(registered ? {authorization_response_iss_parameter_supported:true} : {registration_endpoint:`${issuer}/register`}),response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],token_endpoint_auth_methods_supported:registered ? ['client_secret_basic','client_secret_post'] : ['none'],code_challenge_methods_supported:['S256']});
  if (url.pathname === '/register') { const registration=JSON.parse(body); registrations++; return json(201,{client_id:'fixture-client',redirect_uris:registration.redirect_uris,token_endpoint_auth_method:'none'}); }
  if (url.pathname === '/authorize') { challenge=url.searchParams.get('code_challenge'); const callback=new URL(url.searchParams.get('redirect_uri')); callback.searchParams.set('code','fixture-code'); callback.searchParams.set('state',url.searchParams.get('state')); if(registered) callback.searchParams.set('iss',issuer); res.writeHead(302,{location:callback.href}).end(); return; }
  if (url.pathname === '/token') { const form=new URLSearchParams(body); if (registered && req.headers.authorization !== `Basic ${Buffer.from(`fixture-client:${clientSecret}`).toString('base64')}` && (form.get('client_id') !== 'fixture-client' || form.get('client_secret') !== clientSecret)) return json(401,{error:'invalid_client'}); grants.push(form.get('grant_type')); if (form.get('grant_type') === 'authorization_code') { const digest=createHash('sha256').update(form.get('code_verifier') || '').digest('base64url'); if (digest !== challenge) return json(400,{error:'invalid_grant'}); } else if (form.get('refresh_token') !== refreshToken) { invalidGrants++; return json(400,{error:'invalid_grant'}); } validToken=`fixture-access-${++tokenCounter}`; refreshToken=`fixture-refresh-${tokenCounter}`; return json(200,{access_token:validToken,token_type:'Bearer',refresh_token:refreshToken,expires_in:3600}); }
  if (url.pathname === '/mcp') {
    if (req.headers.authorization !== `Bearer ${validToken}` || !validToken) return json(401,{error:'unauthorized'},{'www-authenticate':`Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"`});
    authenticatedCalls++;
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const message=JSON.parse(body || '{}'); if (message.id === undefined) { res.writeHead(202).end(); return; }
    if (message.method === 'tools/call') lookupCalls++;
    const result=message.method === 'initialize' ? {protocolVersion:message.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'oauth-fixture',version:'1'}} : message.method === 'tools/list' ? {tools:[{name:'lookup',description:'Fixture lookup',inputSchema:{type:'object',properties:{}}}]} : message.method === 'tools/call' ? {content:[{type:'text',text:'OAUTH_MCP_OK'}]} : {};
    return json(200,{jsonrpc:'2.0',id:message.id,result});
  }
  json(404,{error:'not_found'});
}).listen(0,'127.0.0.1');
await once(oauth,'listening'); issuer=`http://127.0.0.1:${oauth.address().port}`;
const bedrock=createBedrockFixture().listen(0,'127.0.0.1'); await once(bedrock,'listening');
const gatewayEnv={...process.env,AGRIPPA_REPO_DIR:repo,AGRIPPA_DATA_DIR:join(root,'data'),AGRIPPA_AGENT_PORT:'0',AGRIPPA_MODEL_PROVIDER:'bedrock',AGRIPPA_MODEL:'global.xai.grok-4.7',AGRIPPA_BEDROCK_ENDPOINT:`http://127.0.0.1:${bedrock.address().port}/openai/v1`,AWS_REGION:'us-east-1',AWS_ACCESS_KEY_ID:'fixture',AWS_SECRET_ACCESS_KEY:'fixture',AWS_SESSION_TOKEN:'',AWS_BEARER_TOKEN_BEDROCK:''};
let logs='';
function launch() { const child=spawn(process.execPath,['server/local.mjs'],{env:gatewayEnv,stdio:['ignore','pipe','pipe']}); child.stderr.on('data',chunk=>{logs+=chunk;}); return child; }
let gateway=launch();
try {
  const [startup]=await once(gateway.stdout,'data'); let origin=startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  const req=(path,method='GET',payload)=>fetch(`${origin}${path}`,{method,...(payload?{headers:{'content-type':'application/json'},body:JSON.stringify(payload)}:{}),signal:AbortSignal.timeout(40000)});
  async function checked(response, status=200) { assert.equal(response.status,status,await response.clone().text()); return response.json(); }
  async function turn(id,followup=false) { const response=await req(`/api/agent/sessions/${id}/turns`,'POST',{requestId:randomUUID(),prompt:'Use the MCP fixture',followup,mode:'code',repositoryPath:repo,modelId:'amazon-bedrock-runtime:global.xai.grok-4.7'}); assert.equal(response.status,200,await response.clone().text()); const events=(await response.text()).trim().split('\n').map(JSON.parse); assert.equal(events.at(-1).status,'completed',JSON.stringify(events.at(-1))); return events; }
  const first=randomUUID(), second=randomUUID();
  for (const id of [first,second]) { const events=await turn(id); assert(!events.some(event=>event.type==='tool' && event.tool==='MCP')); }
  const connection={name:'oauth_fixture',url:`${issuer}/mcp`,...(registered ? {clientId:'fixture-client',clientSecret,scopes:'read:user',callbackUrl:'http://127.0.0.1/callback'} : {})};
  assert.equal((await req('/api/agent/mcp/servers','POST',{name:'invalid',url:`${issuer}/mcp`,clientSecret:'secret-without-id'})).status,400);
  assert.equal((await req('/api/agent/mcp/servers','POST',{name:'invalid',url:`${issuer}/mcp`,clientId:'fixture-client',callbackUrl:'https://example.com/callback'})).status,400, 'Callbacks must stay on loopback.');
  await checked(await req('/api/agent/mcp/servers','POST',connection),201);
  if (registered) assert.equal((await stat(join(root,'data','mcp-servers.toml'))).mode & 0o777, 0o600, 'Client configuration must be private.');
  if (registered) {
    const status=await checked(await req('/api/agent/mcp/servers')); const entry=status.servers.find(server=>server.name==='oauth_fixture');
    assert.equal(entry.hasClientSecret,true); assert(!JSON.stringify(entry).includes(clientSecret));
    await checked(await req('/api/agent/mcp/servers','PUT',{...connection,clientSecret:'',scopes:'read:user'}));
    assert((await readFile(join(root,'data','mcp-servers.toml'),'utf8')).includes(clientSecret),'Editing without a secret must preserve it.');
  }
  async function denyLogin() {
    const denied = await checked(await req('/api/agent/mcp/servers/oauth_fixture/login','POST',{}));
    const deniedUrl = new URL(denied.authorizationUrl), deniedCallback = new URL(deniedUrl.searchParams.get('redirect_uri'));
    deniedCallback.searchParams.set('error','access_denied'); deniedCallback.searchParams.set('state',deniedUrl.searchParams.get('state'));
    if (registered) deniedCallback.searchParams.set('iss',issuer);
    await fetch(deniedCallback.href,{signal:AbortSignal.timeout(10000)}).catch(() => {});
    let deniedStatus;
    for (let i=0;i<100;i++) { const result=await checked(await req('/api/agent/mcp/servers')); deniedStatus=result.servers.find(server=>server.name==='oauth_fixture')?.login?.status; if (deniedStatus==='error') break; await new Promise(resolve=>setTimeout(resolve,100)); }
    assert.equal(deniedStatus,'error','An OAuth denial must be surfaced and allow retry.');
  }
  await denyLogin();
  assert.equal(tokenCounter,0,'An OAuth denial must not store a token.');
  async function login() {
    const result=await checked(await req('/api/agent/mcp/servers/oauth_fixture/login','POST',{}));
    if (registered) assert.equal(new URL(new URL(result.authorizationUrl).searchParams.get('redirect_uri')).pathname, '/callback', 'Use the exact registered callback path.');
    const auth=await fetch(result.authorizationUrl,{signal:AbortSignal.timeout(20000)}); assert(auth.ok);
    for (let i=0;i<100;i++) { const {servers}=await checked(await req('/api/agent/mcp/servers')); const current=servers.find(server=>server.name==='oauth_fixture'); if (current?.login?.status==='connected') return; if (current?.login?.status==='error') throw new Error('OAuth completion failed'); await new Promise(resolve=>setTimeout(resolve,100)); }
    throw new Error('OAuth completion timed out');
  }
  await login(); assert.equal(tokenCounter,1);
  const connectedStatus = (await checked(await req('/api/agent/mcp/servers'))).servers.find(server => server.name === 'oauth_fixture');
  assert.equal(connectedStatus.authStatus, 'oAuth');
  assert(!JSON.stringify(connectedStatus).includes('fixture-access-') && !JSON.stringify(connectedStatus).includes('fixture-refresh-') && !JSON.stringify(connectedStatus).includes(clientSecret), 'Credentials must not be exposed in connection status.');
  for (const id of [first,second]) { const events=await turn(id,true); assert(events.some(event=>event.type==='tool' && event.tool==='MCP' && event.detail.includes('lookup')),JSON.stringify(events)); }
  assert(authenticatedCalls>0);
  const stored=JSON.parse(await readFile(join(root,'data','mcp-oauth','.credentials.json'),'utf8')); assert(Object.values(stored).some(entry=>entry.server_name==='oauth_fixture'));
  gateway.kill(); await once(gateway,'close');
  gateway=launch(); const [restarted]=await once(gateway.stdout,'data'); origin=restarted.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  const restored=await turn(first,true); assert(restored.some(event=>event.type==='tool' && event.tool==='MCP' && event.status==='completed'));
  assert.equal(tokenCounter,1,'A gateway restart should reuse the existing authorization.');
  validToken='expired-fixture-token';
  const previousLookups = lookupCalls;
  const refreshed = await Promise.all([turn(first,true),turn(second,true)]);
  assert(refreshed.every(events=>events.some(event=>event.type==='tool' && event.tool==='MCP' && event.status==='completed' && !event.output)));
  assert.equal(lookupCalls,previousLookups + 2,'Both chats must complete their authenticated tool call.');
  assert.equal(invalidGrants,0,`Concurrent refresh must not reuse an invalidated token: ${grants.join(', ')}`);
  const previousTokens = tokenCounter;
  await denyLogin();
  const afterDeniedReconnect=await turn(first,true);
  assert(afterDeniedReconnect.some(event=>event.type==='tool' && event.tool==='MCP' && event.status==='completed' && !event.output), 'A cancelled reconnect must preserve the existing authorization.');
  await login(); assert.equal(tokenCounter,previousTokens + 1); if (registered) assert.equal(registrations,0); else assert(registrations>=2);
  const reconnected=await turn(first,true); assert(reconnected.some(event=>event.type==='tool' && event.tool==='MCP'));
  const heldId=randomUUID(), started=once(bedrock,'fixtureRunStarted');
  const held=await req(`/api/agent/sessions/${first}/turns`,'POST',{requestId:heldId,prompt:'hold this run',followup:true,modelId:'amazon-bedrock-runtime:global.xai.grok-4.7'});
  assert.equal(held.status,200); await started;
  assert.equal((await req('/api/agent/mcp/servers/oauth_fixture','DELETE')).status,409,'A live run must not retain access after a reported removal.');
  await checked(await req(`/api/agent/sessions/${first}/interrupt`,'POST',{requestId:heldId}),202);
  const stopped=(await held.text()).trim().split('\n').map(JSON.parse); assert.equal(stopped.at(-1).status,'interrupted');
  await checked(await req('/api/agent/mcp/servers/oauth_fixture','DELETE'));
  if (registered) assert(!(await readFile(join(root,'data','mcp-servers.toml'),'utf8')).includes(clientSecret), 'Removal must clear the managed client secret.');
  if (registered) for (const id of [first,second]) assert(!(await readFile(join(root,'data','chats',id,'codex','config.toml'),'utf8')).includes(clientSecret), 'Removal must clear the generated chat configuration.');
  const removed=await checked(await req('/api/agent/mcp/servers')); assert(!removed.servers.some(server=>server.name==='oauth_fixture'));
  const after=await turn(second,true); assert(!after.some(event=>event.type==='tool' && event.tool==='MCP'));
  const credentials=await readFile(join(root,'data','mcp-oauth','.credentials.json'),'utf8').catch(error=>{if(error.code==='ENOENT')return '{}';throw error;}); assert(!Object.values(JSON.parse(credentials)).some(entry=>entry.server_name==='oauth_fixture'));
  await checked(await req('/api/agent/mcp/servers','POST',connection),201);
  const beforeRelogin=tokenCounter;
  await login(); assert.equal(tokenCounter,beforeRelogin + 1,'A removed connection must require a fresh authorization.');
  const readded=await turn(second,true); assert(readded.some(event=>event.type==='tool' && event.tool==='MCP' && event.status==='completed'));
  console.log('Passed: OAuth PKCE sign-in, shared credentials across chats, reconnect, removal and credential cleanup.');
} catch (error) { console.error(logs.slice(-10000)); throw error; }
finally { gateway.kill(); await once(gateway,'close'); bedrock.closeAllConnections(); bedrock.close(); oauth.closeAllConnections(); oauth.close(); await rm(root,{recursive:true,force:true}); }
