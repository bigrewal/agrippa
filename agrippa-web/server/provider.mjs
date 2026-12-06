import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

const providers = new Map([
  ['bedrock', {
    id: 'amazon-bedrock-runtime',
    label: 'Amazon Bedrock',
    defaultModel: 'global.xai.grok-4.7',
  }],
  ['anthropic', {
    id: 'direct-anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-5.5',
    endpoint: 'https://api.anthropic.com/v1',
    key: 'ANTHROPIC_API_KEY',
  }],
  ['xai', {
    id: 'direct-xai',
    label: 'xAI',
    defaultModel: 'grok-4.7',
    endpoint: 'https://api.x.ai/v1',
    key: 'XAI_API_KEY',
  }],
]);

export async function loadProviders(env) {
  const preferred = env.AGRIPPA_MODEL_PROVIDER || 'bedrock';
  const enabled = (env.AGRIPPA_MODEL_PROVIDERS || preferred).split(',').map(name => name.trim());
  if (!enabled.includes(preferred)) throw new Error('Include AGRIPPA_MODEL_PROVIDER in AGRIPPA_MODEL_PROVIDERS.');
  const ordered = [...new Set([preferred, ...enabled])];
  return Promise.all(ordered.map(selection => loadProvider(env, selection, preferred)));
}

async function loadProvider(env, selection, preferred) {
  const provider = providers.get(selection);
  if (!provider) throw new Error('AGRIPPA_MODEL_PROVIDER must be bedrock, anthropic, or xai.');

  const model = (selection === preferred && env.AGRIPPA_MODEL)
    || (selection === 'bedrock' && env.AGRIPPA_BEDROCK_MODEL)
    || provider.defaultModel;

  const environment = { ...env };
  for (const { key } of providers.values()) {
    if (key && key !== provider.key) delete environment[key];
  }

  let overrides = '';
  if (provider.key) {
    if (!environment[provider.key]?.trim() && env.AGRIPPA_PROVIDER_ENV_FILE) {
      const contents = await readFile(env.AGRIPPA_PROVIDER_ENV_FILE, 'utf8');
      environment[provider.key] = parseEnv(contents)[provider.key];
    }
    if (!environment[provider.key]?.trim()) {
      throw new Error(`Set ${provider.key} or point AGRIPPA_PROVIDER_ENV_FILE to the file containing it.`);
    }
    overrides = [
      `[model_providers.${provider.id}]`,
      `name = ${JSON.stringify(provider.label)}`,
      `base_url = ${JSON.stringify(provider.endpoint)}`,
      `env_key = ${JSON.stringify(provider.key)}`,
      'wire_api = "responses"',
    ].join('\n');
  } else if (env.AGRIPPA_BEDROCK_ENDPOINT) {
    overrides = `[model_providers.${provider.id}]\nbase_url = ${JSON.stringify(env.AGRIPPA_BEDROCK_ENDPOINT)}`;
  }

  return { id: provider.id, label: provider.label, model, environment, overrides };
}
