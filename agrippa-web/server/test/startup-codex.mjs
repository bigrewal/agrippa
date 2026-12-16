#!/usr/bin/env node
import { createInterface } from 'node:readline';

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const session = process.env.CODEX_HOME.includes('/chats/');
let turn = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    if (!session || process.env.AGRIPPA_TEST_HANG !== 'initialize') send({ id: message.id, result: {} });
  } else if (message.method === 'model/list') {
    send({ id: message.id, result: { data: [{ model: 'grok-4.7', displayName: 'Grok', supportedReasoningEfforts: [], defaultReasoningEffort: null }], nextCursor: null } });
  } else if (message.method === 'thread/start' || message.method === 'thread/resume') {
    send({ id: message.id, result: { thread: { id: 'fixture-thread' }, modelProvider: 'direct-xai', model: 'grok-4.7' } });
  } else if (message.method === 'turn/start') {
    if (process.env.AGRIPPA_TEST_HANG === 'turn-start') continue;
    turn++;
    send({ id: message.id, result: { turn: { id: `turn-${turn}` } } });
    send({ method: 'turn/completed', params: { threadId: 'fixture-thread', turn: { id: `turn-${turn}`, status: 'completed' } } });
  }
}
