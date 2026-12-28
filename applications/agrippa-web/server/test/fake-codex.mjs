#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const models = { 'direct-xai': ['grok-4.7'], 'direct-anthropic': ['claude-sonnet-5.5', 'claude-opus-5.5'], 'amazon-bedrock-runtime': ['global.xai.grok-4.7'] };
let home;
let turns = 0;
const emit = message => process.stdout.write(`${JSON.stringify(message)}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (!request.id) continue;
  const reply = result => emit({ id: request.id, result });
  if (request.method === 'initialize') reply({});
  else if (request.method === 'model/list') reply({ data: models[request.params.modelProvider].map(model => ({ model, displayName: model, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' })), nextCursor: null });
  else if (request.method === 'thread/start') {
    const config = readFileSync(join(process.env.CODEX_HOME, 'config.toml'), 'utf8');
    if (!config.includes('[model_providers.direct-xai]') || !config.includes('[model_providers.direct-anthropic]') || !process.env.XAI_API_KEY || !process.env.ANTHROPIC_API_KEY) throw new Error('Missing provider configuration or credentials');
    home = request.params.modelProvider;
    reply({ thread: { id: 'thread' }, modelProvider: home, model: request.params.model });
  } else if (request.method === 'turn/start') {
    turns++;
    const { model, effort } = request.params;
    const provider = model.startsWith('claude') ? 'direct-anthropic' : model === 'grok-4.7' ? 'direct-xai' : home;
    const params = { threadId: 'thread', turnId: `turn-${turns}` };
    reply({ turn: { id: params.turnId } });
    emit({ method: 'item/completed', params: { ...params, item: { type: 'agentMessage', id: `message-${turns}`, text: `${provider}|${model}|${effort}|${turns}` } } });
    emit({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: params.turnId, status: 'completed' } } });
  } else throw new Error(`Unexpected method ${request.method}`);
}
