import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:http';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-mcp-test-'));
const repository = join(root, 'repo');
await mkdir(join(repository, '.agents', 'skills', 'fixture-skill'), { recursive: true });
await writeFile(join(repository, '.agents', 'skills', 'fixture-skill', 'SKILL.md'), '---\nname: fixture-skill\ndescription: A fixture skill for testing.\n---\n\nUse this skill for the fixture.\n');
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q'); git('add', '.');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture');
const config = join(root, 'mcp.toml');
await writeFile(config, `[mcp_servers.fixture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(resolve('server/test/fixture-mcp.mjs'))}]\n`);
const fixture = createBedrockFixture().listen(0, '127.0.0.1');
await once(fixture, 'listening');
const httpMcp = createServer(async (request, response) => {
  let text = ''; for await (const chunk of request) text += chunk;
  if (request.method !== 'POST') { response.writeHead(405).end(); return; }
  const message = JSON.parse(text);
  if (message.id === undefined) { response.writeHead(202).end(); return; }
  const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '1' } }
    : message.method === 'tools/list' ? { tools: [] } : {};
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
}).listen(0, '127.0.0.1');
await once(httpMcp, 'listening');
let declarations;
const modelInputs = [];
fixture.on('fixtureToolDeclarations', tools => { declarations ??= tools; });
fixture.on('fixtureModelInput', input => modelInputs.push(input));
const gatewayEnv = { ...process.env,
  AGRIPPA_REPO_DIR: repository, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MCP_CONFIG: config,
  AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
  AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`,
  AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_SESSION_TOKEN: '', AWS_BEARER_TOKEN_BEDROCK: '',
};
let logs = '';
function launch() { const child = spawn(process.execPath, ['server/local.mjs'], { env:gatewayEnv, stdio:['ignore','pipe','pipe'] }); child.stderr.on('data', chunk => { logs += chunk; }); return child; }
let gateway = launch();
try {
  const [startup] = await once(gateway.stdout, 'data');
  let origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const sessionId = randomUUID();
  const discovery = await fetch(`${origin}/api/agent/discover`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryPath: repository }) });
  assert.equal(discovery.status, 200, await discovery.clone().text());
  assert((await discovery.json()).skills.some(skill => skill.name === 'fixture-skill'));
  const response = await fetch(`${origin}/api/agent/sessions/${sessionId}/turns`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ requestId: randomUUID(), prompt: 'Use the MCP fixture', modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7', mode: 'code', repositoryPath: repository }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const events = (await response.text()).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).status, 'completed', JSON.stringify(events));
  assert(events.some(event => event.type === 'tool' && event.tool === 'MCP' && event.detail.includes('lookup') && event.status === 'completed'), JSON.stringify({ events, declarations }));
  const status = await fetch(`${origin}/api/agent/sessions/${sessionId}/capabilities`, { signal: AbortSignal.timeout(15000) });
  assert.equal(status.status, 200, await status.clone().text());
  const capabilities = await status.json();
  assert(capabilities.mcpServers.some(server => server.name === 'fixture' && server.tools.some(tool => tool.includes('lookup'))), JSON.stringify(capabilities));
  assert(capabilities.skills.some(skill => skill.name === 'fixture-skill'), JSON.stringify(capabilities));
  const skillTurn = await fetch(`${origin}/api/agent/sessions/${sessionId}/turns`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ requestId: randomUUID(), prompt: 'Use this skill', skills: ['fixture-skill'], followup: true, modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7' }) });
  assert.equal(skillTurn.status, 200, await skillTurn.clone().text());
  const skillEvents = (await skillTurn.text()).trim().split('\n').map(JSON.parse);
  assert.equal(skillEvents.at(-1).status, 'completed', JSON.stringify(skillEvents));
  assert(modelInputs.some(input => JSON.stringify(input).includes('Use this skill for the fixture.')), 'The selected skill was not included in model context.');
  const requestId = randomUUID();
  const elicitation = await fetch(`${origin}/api/agent/sessions/${sessionId}/turns`, { method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(30000), body:JSON.stringify({requestId,prompt:'MCP request fixture',followup:true,modelId:'amazon-bedrock-runtime:global.xai.grok-4.7'}) });
  assert.equal(elicitation.status, 200);
  const reader = elicitation.body.pipeThrough(new TextDecoderStream()).getReader();
  let elicitationText = '';
  while (!elicitationText.includes('"type":"interaction"')) { const part = await reader.read(); assert(!part.done, elicitationText); elicitationText += part.value; }
  const interaction = elicitationText.trim().split('\n').map(JSON.parse).find(event => event.type === 'interaction').interaction;
  assert.equal(interaction.kind, 'elicitation');
  const responseToMcp = await fetch(`${origin}/api/agent/sessions/${sessionId}/respond`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({requestId,interactionId:interaction.id,action:'accept',content:{count:'42'}}) });
  assert.equal(responseToMcp.status, 200, await responseToMcp.clone().text());
  while (true) { const part = await reader.read(); if (part.done) break; elicitationText += part.value; }
  assert(modelInputs.some(input => JSON.stringify(input).includes('MCP_ELICITATION_OK')), elicitationText);
  const added = await fetch(`${origin}/api/agent/mcp/servers`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({name:'http_fixture',url:`http://127.0.0.1:${httpMcp.address().port}/mcp`}) });
  assert.equal(added.status, 201, await added.clone().text());
  const reload = await fetch(`${origin}/api/agent/sessions/${sessionId}/mcp-refresh`, { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
  assert.equal(reload.status, 200, await reload.clone().text());
  const afterReload = await (await fetch(`${origin}/api/agent/sessions/${sessionId}/capabilities`)).json();
  assert(afterReload.mcpServers.some(server => server.name === 'http_fixture'), JSON.stringify(afterReload));
  const removed = await fetch(`${origin}/api/agent/mcp/servers/fixture`, { method:'DELETE' });
  assert.equal(removed.status, 200, await removed.clone().text());
  assert(JSON.parse(await readFile(join(root, 'data', 'mcp-disabled.json'), 'utf8')).includes('fixture'));
  assert((await readFile(config,'utf8')).includes('[mcp_servers.fixture]'), 'Removing an external server must not rewrite the source config.');
  const afterRemoval = await fetch(`${origin}/api/agent/sessions/${sessionId}/turns`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({requestId:randomUUID(),prompt:'Use the MCP fixture',followup:true,modelId:'amazon-bedrock-runtime:global.xai.grok-4.7'}) });
  const afterEvents=(await afterRemoval.text()).trim().split('\n').map(JSON.parse);
  assert(!afterEvents.some(event=>event.type==='tool' && event.tool==='MCP' && event.detail.includes('fixture · lookup')), JSON.stringify(afterEvents));
  gateway.kill(); await once(gateway,'close'); gateway=launch();
  const [restarted] = await once(gateway.stdout,'data'); origin = restarted.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  const statusAfterRestart = await (await fetch(`${origin}/api/agent/mcp/servers`)).json();
  assert(statusAfterRestart.servers.some(server => server.name === 'fixture' && server.removed));
  const restore = await fetch(`${origin}/api/agent/mcp/servers/fixture/restore`, { method:'POST' });
  assert.equal(restore.status, 200, await restore.clone().text());
  const restoredStatus = await (await fetch(`${origin}/api/agent/mcp/servers`)).json();
  assert(restoredStatus.servers.some(server => server.name === 'fixture' && !server.removed));
  console.log('Passed: native MCP activity, discovery, elicitation, reload and explicit skill input.');
} catch (error) {
  console.error(logs.slice(-12000));
  throw error;
} finally {
  gateway.kill(); await once(gateway, 'close');
  fixture.closeAllConnections(); fixture.close();
  httpMcp.closeAllConnections(); httpMcp.close();
  await rm(root, { recursive: true, force: true });
}
