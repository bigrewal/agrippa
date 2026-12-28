import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const embeddingModel = 'amazon.titan-embed-text-v2:0';
const dimensions = 256;
const fingerprint = text => createHash('sha256').update(text).digest('hex');

function dot(left, right) {
  let dotProduct = 0, length = 0;
  for (let i = 0; i < dimensions; i++) {
    const value = right.readInt8(i);
    dotProduct += left[i] * value;
    length += value * value;
  }
  return length ? dotProduct / Math.sqrt(length) : 0;
}

export class SemanticSearch {
  constructor(directory, { region, client, onError = () => {} } = {}) {
    this.directory = directory;
    this.client = client ?? new BedrockRuntimeClient({ region, maxAttempts: 2, requestHandler: new NodeHttpHandler() });
    this.onError = onError;
    this.pending = new Map();
    this.cache = new Map();
    this.abort = new AbortController();
  }

  async embed(text, signal) {
    const timeout = AbortSignal.timeout(9000);
    const response = await this.client.send(new InvokeModelCommand({ modelId: embeddingModel,
      contentType: 'application/json', accept: 'application/json',
      body: Buffer.from(JSON.stringify({ inputText: text.slice(0, 4000), dimensions, normalize: true })),
    }), { abortSignal: AbortSignal.any([this.abort.signal, timeout, ...(signal ? [signal] : [])]) });
    const { embedding } = JSON.parse(Buffer.from(response.body).toString('utf8'));
    if (!Array.isArray(embedding) || embedding.length !== dimensions || !embedding.every(Number.isFinite)) throw new Error('Embedding response invalid.');
    const norm = Math.hypot(...embedding);
    if (!norm) throw new Error('Embedding response empty.');
    return embedding.map(value => value / norm);
  }

  file(scope) { return join(this.directory, fingerprint(scope) + '.json'); }

  async load(scope) {
    const cached = this.cache.get(scope);
    if (cached) return cached;
    try {
      const data = JSON.parse(await readFile(this.file(scope), 'utf8'));
      if (data.model === embeddingModel && Array.isArray(data.rows)) return data;
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    return { model: embeddingModel, rows: [], complete: false };
  }

  async save(scope, item) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const name = this.file(scope);
    const temp = name + '.' + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(item), { mode: 0o600 });
      this.abort.signal.throwIfAborted();
      await rename(temp, name);
      this.cache.delete(scope);
      this.cache.set(scope, item);
      if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value);
    } finally { await rm(temp, { force: true }); }
  }

  schedule(scope, revision, entries) {
    if (this.abort.signal.aborted || !entries.length || this.pending.get(scope)?.revision === revision ||
        (this.current?.scope === scope && this.current.revision === revision) ||
        (this.cache.get(scope)?.revision === revision && this.cache.get(scope)?.complete)) return;
    if (this.pending.size >= 120 && !this.pending.has(scope)) return;
    this.pending.set(scope, { revision, entries });
    if (!this.running) this.running = this.drain().finally(() => { this.running = null; });
  }

  async drain() {
    while (!this.abort.signal.aborted && this.pending.size) {
      const [scope, { revision, entries }] = this.pending.entries().next().value;
      this.pending.delete(scope);
      this.current = { scope, revision };
      try {
        const previous = await this.load(scope);
        if (previous.revision === revision && previous.complete) {
          this.cache.set(scope, previous);
          if (this.cache.size > 24) this.cache.delete(this.cache.keys().next().value);
          continue;
        }
        const prior = new Map(previous.rows.map(row => [row.id, row]));
        const rows = [];
        for (let start = 0; start < entries.length; start += 4) {
          if (this.pending.has(scope) || this.abort.signal.aborted) break;
          const batch = await Promise.all(entries.slice(start, start + 4).map(async entry => {
            const match = prior.get(entry.id);
            if (match?.tag === entry.tag) return match;
            const vector = await this.embed(entry.text);
            const encoded = Buffer.alloc(dimensions);
            vector.forEach((value, index) => encoded.writeInt8(Math.round(value * 127), index));
            return { id: entry.id, tag: entry.tag, vector: encoded.toString('base64') };
          }));
          rows.push(...batch);
          if (rows.length % 32 === 0 || rows.length === entries.length) await this.save(scope, { model: embeddingModel, revision, rows, complete: rows.length === entries.length });
        }
      } catch (error) {
        if (!this.abort.signal.aborted) this.onError(error);
      } finally { this.current = null; }
    }
  }

  async scores(scope, entries, vector) {
    const { rows } = await this.load(scope);
    const tags = new Map(entries.map(entry => [entry.id, entry.tag]));
    return rows.flatMap(row => {
      if (tags.get(row.id) !== row.tag) return [];
      const stored = Buffer.from(row.vector, 'base64');
      const score = stored.length === dimensions ? dot(vector, stored) : 0;
      return score >= .42 ? [{ id: row.id, score }] : [];
    }).sort((a, b) => b.score - a.score);
  }

  stop() { this.abort.abort(); return this.running; }
}
