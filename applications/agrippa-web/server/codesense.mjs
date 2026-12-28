import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { SignatureV4 } from '@smithy/signature-v4';
import { Hash } from '@smithy/hash-node';

const catalogPath = '/svc/repos';
const queryPath = '/svc/stateless/chat';
const maxQuestion = 2000;
const maxAnswer = 16_000;
const maxPayload = 1024 * 1024;
const fallback = 'Use the checkout to answer if you can.';
const repoPattern = /^[\w.-]+(?:\/[\w.-]+)?$/;

export const codeSenseTool = {
  name: 'query_codesense',
  description: 'Ask the CodeSense index about the current repository’s architecture, behavior, dependencies, or call paths. Indexed context may be older than the checkout.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['question'],
    properties: {
      question: { type: 'string', maxLength: maxQuestion, description: 'A focused repository question. Include only relevant code concepts and file names.' },
      repo_name: { type: 'string', maxLength: 200, description: 'Optional exact indexed name of the current repository. Omit to use the configured index.' },
    },
  },
};

export function codeSenseConfig(env, defaultRepo) {
  if (!/^(1|true|yes)$/i.test(env.CODESENSE_ENABLED?.trim() ?? '')) return null;
  let base;
  try { base = new URL(env.CODESENSE_API_URL?.trim()); } catch { throw new Error('Set CODESENSE_API_URL to the HTTPS CodeSense service URL.'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) {
    throw new Error('CODESENSE_API_URL must be an HTTPS service URL without credentials, query parameters, or a fragment.');
  }
  const repo = env.CODESENSE_REPO_NAME?.trim() || defaultRepo;
  if (!repoPattern.test(repo) || repo.length > 200) throw new Error('Set CODESENSE_REPO_NAME to the exact indexed repository name.');
  const apiKey = env.CODESENSE_API_KEY?.trim();
  const secretName = env.CODESENSE_SECRET_NAME?.trim();
  if (!apiKey && !secretName) throw new Error('Configure CODESENSE_SECRET_NAME or CODESENSE_API_KEY on the gateway.');
  return {
    base: base.href.replace(/\/+$/, ''), region: env.CODESENSE_REGION?.trim() || 'eu-west-2',
    secretRegion: env.CODESENSE_SECRET_REGION?.trim() || env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1',
    secretName, apiKey, repo, lambdaName: env.CODESENSE_LAMBDA_NAME?.trim(),
  };
}

class CodeSenseError extends Error {}

function responseError(status) {
  if (status === 401 || status === 403) return new CodeSenseError('CodeSense authorization failed.');
  if (status === 429) return new CodeSenseError('CodeSense is busy. Try again later.');
  return new CodeSenseError('CodeSense returned an unsuccessful response.');
}

async function readJson(response, signal) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > maxPayload) throw new CodeSenseError('CodeSense returned too much data.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function answerFrom(payload, repo) {
  const answer = (typeof payload === 'string' ? payload : payload?.response || payload?.message);
  if (typeof answer !== 'string' || !answer.trim()) throw new CodeSenseError('CodeSense returned no usable answer.');
  const text = answer.trim();
  const citations = [];
  if (Array.isArray(payload?.citations)) {
    for (const entry of payload.citations.slice(0, 20)) {
      const path = typeof entry === 'string' ? entry : entry?.path;
      if (typeof path !== 'string' || !path || path.length > 300 || /[\\:\u0000-\u001f]/.test(path) ||
          path.split('/').some(segment => !segment || segment === '.' || segment === '..')) continue;
      const line = Number.isSafeInteger(entry?.line) && entry.line > 0 ? entry.line : undefined;
      citations.push({ path, ...(line && { line }) });
    }
  }
  return { repo_name: repo, answer: text.slice(0, maxAnswer), truncated: text.length > maxAnswer, ...(citations.length && { citations }) };
}

export class CodeSense {
  #keyCache;
  #catalog;

  constructor(config, { request = fetch, now = Date.now } = {}) {
    this.config = config;
    this.request = request;
    this.now = now;
    if (!config) return;
    this.secrets = new SecretsManagerClient({ region: config.secretRegion, maxAttempts: 1 });
    this.signer = new SignatureV4({
      credentials: this.secrets.config.credentials, region: config.region, service: 'execute-api',
      sha256: Hash.bind(null, 'sha256'),
    });
    if (config.lambdaName) this.lambda = new LambdaClient({ region: config.region, maxAttempts: 1, credentials: this.secrets.config.credentials });
  }

  async apiKey(signal) {
    const { apiKey, secretName } = this.config;
    if (apiKey) return apiKey;
    if (this.#keyCache?.expires > this.now()) return this.#keyCache.value;
    try {
      const result = await this.secrets.send(new GetSecretValueCommand({ SecretId: secretName }), { abortSignal: signal });
      const key = JSON.parse(result.SecretString)?.api_key;
      if (typeof key !== 'string' || !key.trim()) throw new Error('Invalid key.');
      this.#keyCache = { value: key.trim(), expires: this.now() + 900_000 };
      return this.#keyCache.value;
    } catch {
      signal.throwIfAborted();
      throw new CodeSenseError('Could not load the CodeSense API key.');
    }
  }

  async http(path, signal, payload) {
    const url = new URL(this.config.base + path);
    const method = payload ? 'POST' : 'GET';
    const body = payload ? JSON.stringify(payload) : undefined;
    const key = await this.apiKey(signal);
    const signed = await this.signer.sign({
      method, protocol: url.protocol, hostname: url.hostname, path: url.pathname,
      ...(url.port && { port: Number(url.port) }),
      headers: { host: url.host, 'content-type': 'application/json', accept: 'application/json', 'x-api-key': key },
      ...(body && { body }),
    });
    signal.throwIfAborted();
    const response = await this.request(url, { method, headers: signed.headers, body, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw responseError(response.status);
    }
    return readJson(response, signal);
  }

  async catalog(signal) {
    if (this.#catalog?.expires > this.now()) return this.#catalog.repos;
    const data = await this.http(catalogPath, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    const names = Array.isArray(data) ? data : data?.repos;
    if (!Array.isArray(names)) throw new CodeSenseError('CodeSense returned an invalid repository catalog.');
    const repos = new Set(names.filter(name => typeof name === 'string' && name.length <= 200 && repoPattern.test(name)));
    this.#catalog = { repos, expires: this.now() + 300_000 };
    return repos;
  }

  async queryLambda(payload, signal) {
    const event = {
      httpMethod: 'POST', resource: queryPath, body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
      requestContext: { resourcePath: queryPath }, pathParameters: null, queryStringParameters: null,
    };
    const result = await this.lambda.send(new InvokeCommand({
      FunctionName: this.config.lambdaName, InvocationType: 'RequestResponse', Payload: Buffer.from(JSON.stringify(event)),
    }), { abortSignal: signal });
    if (result.FunctionError) throw new CodeSenseError('The CodeSense Lambda could not complete the query.');
    if (!result.Payload?.byteLength || result.Payload.byteLength > maxPayload) throw new CodeSenseError('CodeSense returned an invalid Lambda response.');
    const envelope = JSON.parse(Buffer.from(result.Payload).toString('utf8'));
    if (envelope?.statusCode !== 200) throw responseError(envelope?.statusCode);
    if (typeof envelope.body !== 'string') return envelope.body;
    try { return JSON.parse(envelope.body); } catch { return envelope.body; }
  }

  async query(args, turnSignal) {
    if (!this.config) throw new Error(`CodeSense is unavailable for this chat. ${fallback}`);
    const question = typeof args?.question === 'string' ? args.question.trim() : '';
    if (!question || question.length > maxQuestion) throw new Error(`Enter a CodeSense question between 1 and ${maxQuestion} characters.`);
    const { repo } = this.config;
    if (args.repo_name !== undefined && args.repo_name !== repo) {
      throw new Error(`CodeSense can query only the index configured for this workspace. ${fallback}`);
    }
    const deadline = AbortSignal.timeout(this.lambda ? 100_000 : 25_000);
    const signal = turnSignal ? AbortSignal.any([turnSignal, deadline]) : deadline;
    try {
      const repos = await this.catalog(signal);
      if (!repos.has(repo)) throw new CodeSenseError('This repository is not indexed by CodeSense.');
      const payload = { message: question, repo_name: repo };
      const answer = this.lambda ? await this.queryLambda(payload, signal) : await this.http(queryPath, signal, payload);
      signal.throwIfAborted();
      return answerFrom(answer, repo);
    } catch (error) {
      if (turnSignal?.aborted) throw new Error('CodeSense query stopped.');
      if (error.name === 'TimeoutError' || deadline.aborted) throw new Error(`CodeSense took too long. ${fallback}`);
      throw new Error(`${error instanceof CodeSenseError ? error.message : 'CodeSense is unavailable.'} ${fallback}`);
    }
  }
}
