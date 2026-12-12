import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const data = await mkdtemp(join(tmpdir(), 'agrippa-interactions-'));
const gateway = spawn(process.execPath, ['server/local.mjs'], {env:{...process.env, AGRIPPA_CODEX_BIN:resolve('server/test/interactive-codex.mjs'), AGRIPPA_AGENT_PORT:'0', AGRIPPA_MODEL_PROVIDER:'xai', AGRIPPA_MODEL:'grok-4.7', XAI_API_KEY:'fixture', AGRIPPA_DATA_DIR:data}, stdio:['ignore','pipe','inherit']});
try {
  const [start] = await once(gateway.stdout,'data');
  const origin = start.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const session = randomUUID();
  const post = (op, body) => fetch(`${origin}/api/agent/sessions/${session}/${op}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const requestId = randomUUID();
  const response = await post('turns',{requestId,prompt:'question',modelId:'direct-xai:grok-4.7'});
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
  console.log('Passed: request routing, refresh recovery, duplicate rejection, secret masking, approval decisions and interruption.');
} finally { gateway.kill(); await once(gateway,'close'); await rm(data,{recursive:true,force:true}); }
