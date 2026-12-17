import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const data = await mkdtemp(join(tmpdir(), 'agrippa-interactions-'));
const mcpConfig = join(data, 'mcp.toml');
await writeFile(mcpConfig, '[mcp_servers.fixture]\nurl = "https://example.com/mcp"\n');
const gateway = spawn(process.execPath, ['server/local.mjs'], {env:{...process.env, AGRIPPA_CODEX_BIN:resolve('server/test/interactive-codex.mjs'), AGRIPPA_AGENT_PORT:'0', AGRIPPA_MODEL_PROVIDER:'xai', AGRIPPA_MODEL:'grok-4.7', XAI_API_KEY:'fixture', AGRIPPA_DATA_DIR:data, AGRIPPA_MCP_CONFIG:mcpConfig}, stdio:['ignore','pipe','inherit']});
try {
  const [start] = await once(gateway.stdout,'data');
  const origin = start.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const session = randomUUID();
  const post = (op, body) => fetch(`${origin}/api/agent/sessions/${session}/${op}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const requestId = randomUUID();
  const response = await post('turns',{requestId,prompt:'question',mode:'code',repositoryPath:process.cwd(),modelId:'direct-xai:grok-4.7'});
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  while (!text.includes('"type":"interaction"')) { const chunk = await reader.read(); assert(!chunk.done); text += chunk.value; }
  const interaction = text.trim().split('\n').map(JSON.parse).find(e=>e.type==='interaction').interaction;
  // Disconnecting the streaming browser does not cancel the underlying run.
  await reader.cancel();
  const saved = await (await fetch(`${origin}/api/agent/sessions/${session}`)).json();
  assert(saved.running && saved.events.some(record => record.event?.interaction?.id === interaction.id));
  assert.equal((await post('respond',{requestId,interactionId:interaction.id,answers:{style:'Minimal',secret:'private-answer'}})).status,200);
  assert.equal((await post('respond',{requestId,interactionId:interaction.id,answers:{style:'Minimal'}})).status,409);
  let finished;
  for (let i=0;i<100;i++) { finished=await (await fetch(`${origin}/api/agent/sessions/${session}`)).json(); if (!finished.running) break; await new Promise(resolve=>setTimeout(resolve,20)); }
  assert(!finished.running);
  const resolution = finished.events.find(record=>record.event?.type==='interaction_resolved').event;
  assert.deepEqual(resolution.summary.map(item=>item.answer),['Minimal','Hidden']);
  assert(!JSON.stringify(finished.events).includes('private-answer'), 'Secret answers must not appear in Agrippa events');
  const mcpStatus = await (await fetch(`${origin}/api/agent/sessions/${session}/capabilities`)).json();
  assert.equal(mcpStatus.mcpServers[0].authStatus, 'notLoggedIn');
  assert.equal((await post('mcp-login',{name:'missing'})).status,404);
  const login = await post('mcp-login',{name:'fixture'});
  assert.equal(login.status,200);
  assert.equal((await login.json()).authorizationUrl,'https://example.com/oauth');
  const addMcp = body => fetch(`${origin}/api/agent/mcp/servers`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
  assert.equal((await addMcp({name:'example',url:'https://mcp.example.com/server'})).status,201);
  assert.equal((await addMcp({name:'example',url:'https://mcp.example.com/server'})).status,409);
  assert.equal((await addMcp({name:'secret',url:'https://mcp.example.com/?token=secret'})).status,400);
  assert.equal((await post('mcp-refresh',{})).status,200);
  const elicitId = randomUUID();
  const elicitResponse = await post('turns',{requestId:elicitId,prompt:'mcp elicitation',followup:true,modelId:'direct-xai:grok-4.7'});
  const elicitReader = elicitResponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let elicitText = '';
  while (!elicitText.includes('"type":"interaction"')) { const chunk=await elicitReader.read(); assert(!chunk.done); elicitText+=chunk.value; }
  const elicit = elicitText.trim().split('\n').map(JSON.parse).find(event=>event.type==='interaction').interaction;
  assert.equal(elicit.kind,'elicitation');
  assert.equal((await post('respond',{requestId:elicitId,interactionId:elicit.id,action:'accept',content:{count:'abc',secret:'private-value'}})).status,400);
  assert.equal((await post('respond',{requestId:elicitId,interactionId:elicit.id,action:'accept',content:{count:'42',secret:'private-value'}})).status,200);
  while (true) { const chunk=await elicitReader.read(); if (chunk.done) break; elicitText+=chunk.value; }
  assert(elicitText.includes('MCP response received.'));
  assert(!elicitText.includes('private-value'));
  const approvalId = randomUUID();
  const approvalResponse = await post('turns',{requestId:approvalId,prompt:'approval',followup:true,modelId:'direct-xai:grok-4.7'});
  const approvalReader = approvalResponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let approvalText = '';
  while (!approvalText.includes('"type":"interaction"')) { const chunk = await approvalReader.read(); assert(!chunk.done); approvalText += chunk.value; }
  const approval = approvalText.trim().split('\n').map(JSON.parse).find(e=>e.type==='interaction').interaction;
  assert.equal(approval.command,'printf hello');
  assert.equal((await post('respond',{requestId:approvalId,interactionId:approval.id,decision:'acceptForSession'})).status,400);
  assert.equal((await post('respond',{requestId:approvalId,interactionId:approval.id,decision:'decline'})).status,200);
  while (!(await approvalReader.read()).done) {}
  const stoppedId = randomUUID();
  const stoppedResponse = await post('turns',{requestId:stoppedId,prompt:'question again',followup:true,modelId:'direct-xai:grok-4.7'});
  const stoppedReader = stoppedResponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let stoppedText = '';
  while (!stoppedText.includes('"type":"interaction"')) { const chunk = await stoppedReader.read(); assert(!chunk.done); stoppedText += chunk.value; }
  const stoppedQuestion = stoppedText.trim().split('\n').map(JSON.parse).find(e=>e.type==='interaction').interaction;
  assert.equal((await post('interrupt',{requestId:stoppedId})).status,202);
  while (true) { const chunk=await stoppedReader.read(); if (chunk.done) break; stoppedText += chunk.value; }
  assert(stoppedText.includes('"outcome":"expired"'));
  assert.equal((await post('respond',{requestId:stoppedId,interactionId:stoppedQuestion.id,answers:{style:'Minimal'}})).status,409);
  const activityId = randomUUID();
  const activityResponse = await post('turns',{requestId:activityId,prompt:'native activity',followup:true,modelId:'direct-xai:grok-4.7'});
  const events = (await activityResponse.text()).trim().split('\n').map(JSON.parse);
  for (const tool of ['MCP', 'Agent', 'Search web', 'Plan']) {
    assert(events.some(event => event.type === 'tool' && event.tool === tool && event.status === 'running'));
    assert(events.some(event => event.type === 'tool' && event.tool === tool && event.status === 'completed'));
  }
  assert(events.some(event => event.type === 'tool_output' && event.text.includes('Loading fixture')));
  assert(events.some(event => event.type === 'tool' && event.tool === 'Plan' && event.output?.includes('✓ Inspect')));
  assert(events.some(event => event.type === 'tool' && event.tool === 'Usage' && event.detail === '123 input · 45 output tokens'));
  assert(events.some(event => event.type === 'tool' && event.itemId === 'agent:child-thread' && event.status === 'completed'));
  const goalId = randomUUID();
  const goalResponse = await post('turns',{requestId:goalId,prompt:'goal continuation fixture',goal:true,followup:true,modelId:'direct-xai:grok-4.7'});
  const goalEvents = (await goalResponse.text()).trim().split('\n').map(JSON.parse);
  assert(goalEvents.some(event => event.type === 'message' && event.text === 'Continued the goal.'));
  assert(goalEvents.some(event => event.type === 'goal' && event.goal?.status === 'complete'));
  assert.equal(goalEvents.at(-1).status,'completed');
  const raceId = randomUUID(), steerId = randomUUID();
  const raceResponse = await post('turns',{requestId:raceId,prompt:'steer race',followup:true,modelId:'direct-xai:grok-4.7'});
  const raceReader = raceResponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let raceText = '';
  while (!raceText.includes('Reading and reasoning')) { const chunk = await raceReader.read(); assert(!chunk.done); raceText += chunk.value; }
  assert.equal((await post('steer',{requestId:raceId,messageId:steerId,prompt:'Change course'})).status,202);
  while (true) { const chunk = await raceReader.read(); if (chunk.done) break; raceText += chunk.value; }
  const raceEvents = raceText.trim().split('\n').map(JSON.parse);
  assert.equal(raceEvents.at(-1).type, 'done');
  assert.equal(raceEvents.filter(event => event.type === 'steer' && event.itemId === steerId).length, 1);
  const hangingId = randomUUID();
  const hangingResponse = await post('turns',{requestId:hangingId,prompt:'hang interrupt',followup:true,modelId:'direct-xai:grok-4.7'});
  const hangingReader = hangingResponse.body.pipeThrough(new TextDecoderStream()).getReader();
  let hangingText = '';
  while (!hangingText.includes('"type":"interaction"')) { const chunk = await hangingReader.read(); assert(!chunk.done); hangingText += chunk.value; }
  assert.equal((await post('interrupt',{requestId:hangingId})).status,202);
  while (true) { const chunk = await hangingReader.read(); if (chunk.done) break; hangingText += chunk.value; }
  const hangingDone = hangingText.trim().split('\n').map(JSON.parse).at(-1);
  assert.equal(hangingDone.status, 'failed');
  assert.match(hangingDone.message, /Could not confirm/);
  console.log('Passed: request routing, refresh recovery, duplicate rejection, secret masking, approval decisions and interruption.');
} finally { gateway.kill(); await once(gateway,'close'); await rm(data,{recursive:true,force:true}); }
