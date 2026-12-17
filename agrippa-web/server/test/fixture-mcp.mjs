#!/usr/bin/env node
import { createInterface } from 'node:readline';

let pendingCall;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.id === undefined) continue;
  if (!message.method && message.id === 'fixture-elicitation' && pendingCall !== undefined) {
    const text = message.result?.action === 'accept' && message.result?.content?.count === 42 ? 'MCP_ELICITATION_OK' : 'MCP_ELICITATION_FAILED';
    process.stdout.write(`${JSON.stringify({ jsonrpc:'2.0', id:pendingCall, result:{content:[{type:'text',text}]} })}\n`);
    pendingCall = undefined;
    continue;
  }
  let result;
  if (message.method === 'initialize') {
    result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'agrippa-fixture', version: '1.0.0' } };
  } else if (message.method === 'tools/list') {
    result = { tools: [{ name: 'lookup', description: 'Look up the fixture value', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, { name:'ask_fixture', description:'Ask for fixture input', inputSchema:{type:'object',properties:{},additionalProperties:false} }] };
  } else if (message.method === 'tools/call') {
    if (message.params.name === 'ask_fixture') {
      pendingCall = message.id;
      process.stdout.write(`${JSON.stringify({ jsonrpc:'2.0', id:'fixture-elicitation', method:'elicitation/create', params:{mode:'form',message:'Provide a count',requestedSchema:{type:'object',properties:{count:{type:'integer'}},required:['count']}} })}\n`);
      continue;
    }
    result = { content: [{ type: 'text', text: 'MCP_FIXTURE_VALUE' }] };
  } else if (message.method === 'resources/list' || message.method === 'resources/templates/list' || message.method === 'prompts/list') {
    result = { [message.method === 'prompts/list' ? 'prompts' : message.method === 'resources/list' ? 'resources' : 'resourceTemplates']: [] };
  } else {
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unknown method' } })}\n`);
    continue;
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`);
}
