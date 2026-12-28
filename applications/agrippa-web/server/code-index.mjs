import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { setImmediate as yieldToGateway } from 'node:timers/promises';
import { githubBranch, githubRepo } from './github-pat.mjs';
import { indexGitRevision, maxSnapshotBytes } from './code-index-git.mjs';
import { repositoryGit } from './github-workspaces.mjs';

const format = 1;
const maxQueryLength = 200;
const deniedStatuses = new Set([401, 403, 404, 410, 451]);
const stopWords = new Set(['a', 'an', 'and', 'find', 'for', 'from', 'in', 'is', 'it', 'of', 'on', 'or', 'the', 'to', 'where', 'with']);
const words = value => value.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').replace(/([a-z\d])([A-Z])/g, '$1 $2')
  .toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function searchQuery(query) {
  const text = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!text || text.length > maxQueryLength || /[\x00-\x1f]/.test(text)) throw new Error('Enter a focused file or symbol search of 1–200 characters.');
  const extension = /\.([a-z\d]{1,12})$/.exec(text)?.[1];
  const terms = [...new Set(words(query).filter(word => word.length > 1 && word !== extension && !stopWords.has(word)))].slice(0, 12);
  const minimum = /\s/.test(text) ? (terms.length > 2 ? 2 : 1) : Math.max(terms.length, 1);
  return { text, terms, minimum };
}

function score(text, query, weight, exact) {
  if (exact === query.text) return weight + 100;
  if (exact.includes(query.text)) return weight + 30;
  const tokens = words(text);
  const matched = query.terms.filter(word => tokens.includes(word)).length;
  if (matched < query.minimum) return 0;
  return weight + matched * 12 + (matched === query.terms.length ? 24 : 0);
}

function bestMatches(files, query, limit) {
  const hits = [];
  for (const { path, symbols } of files) {
    const file = basename(path);
    let rank = Math.max(score(file, query, 18, file.toLowerCase()), score(path, query, 10, path.toLowerCase()));
    let symbol;
    for (const item of symbols) {
      const next = score(item.name, query, 25, item.name.toLowerCase());
      if (next > rank) { rank = next; symbol = item; }
    }
    if (rank) hits.push({ rank, path, ...(symbol && { symbol: symbol.name, line: symbol.line }) });
  }
  return hits.sort((a, b) => b.rank - a.rank || a.path.localeCompare(b.path)).slice(0, limit);
}

export class CodeIndex {
  constructor({ directory, gitDirectory, repositories, github, token, testRemote, pollMs = 300_000, semantic, onError = () => {} }) {
    this.directory = directory;
    this.gitDirectory = gitDirectory;
    this.repositories = new Map(repositories.map(target => [target.repository.toLowerCase(), { target, status: 'pending', verified: false }]));
    this.github = github;
    this.token = token;
    this.testRemote = testRemote;
    this.pollMs = pollMs;
    this.semantic = semantic;
    this.onError = onError;
    this.abort = new AbortController();
    this.cached = new Map();
  }

  key(repo) { return createHash('sha256').update(repo.toLowerCase()).digest('hex'); }

  track(target) {
    const key = target.repository.toLowerCase();
    if (!this.repositories.has(key)) this.repositories.set(key, { target, status: 'pending', verified: false });
  }

  filename(repo) { return join(this.directory, this.key(repo) + '.json'); }

  entries(snapshot, includeText = false) {
    return snapshot.files.filter(file => file.context).slice(0, 1200).map(file => ({
      id: file.path, tag: file.blob, ...(includeText && { text: [file.path, file.symbols.map(symbol => symbol.name).join(' '), file.context].join('\n') }),
    }));
  }

  queueSemantic(key, snapshot) {
    this.semantic?.schedule('repository/' + key, snapshot.revision, this.entries(snapshot, true));
  }

  remember(key, snapshot) {
    this.cached.delete(key);
    this.cached.set(key, snapshot);
    if (this.cached.size > 8) this.cached.delete(this.cached.keys().next().value);
    return snapshot;
  }

  async snapshot(key) {
    if (this.cached.has(key)) return this.remember(key, this.cached.get(key));
    try {
      const saved = JSON.parse(await readFile(this.filename(key), 'utf8'));
      if (this.cached.has(key)) return this.remember(key, this.cached.get(key));
      return saved.format === format && saved.repository?.toLowerCase() === key && /^[a-f0-9]{40}$/.test(saved.revision) &&
        Array.isArray(saved.files) ? this.remember(key, saved) : null;
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async save(key, snapshot) {
    const contents = JSON.stringify(snapshot);
    if (Buffer.byteLength(contents) > maxSnapshotBytes) throw new Error('Repository exceeds the 24 MiB code index limit.');
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const file = this.filename(key);
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      await writeFile(temp, contents, { mode: 0o600 });
      this.abort.signal.throwIfAborted();
      await rename(temp, file);
      this.remember(key, snapshot);
    } finally { await rm(temp, { force: true }); }
  }

  async update(key, state) {
    const signal = this.abort.signal;
    let previous;
    try {
      previous = await this.snapshot(key);
      const repository = await this.github.repository(state.target.repository, signal);
      const branch = await this.github.branch(repository.fullName, githubBranch(repository.defaultBranch), signal);
      state.verified = true;
      const revision = (state.target.revision ?? branch.sha).toLowerCase();
      const ref = { format, repository: repository.fullName, branch: state.target.branch ?? (state.target.revision ? null : branch.name), revision, semantic: !!this.semantic };
      const sameMode = !!previous?.semantic === ref.semantic;
      if (previous?.revision === revision && sameMode) {
        if (previous.branch !== ref.branch || previous.repository !== ref.repository) await this.save(key, { ...previous, ...ref });
        state.status = 'ready';
        this.queueSemantic(key, previous);
        return { reused: previous.files.length, parsed: 0, deleted: 0 };
      }
      state.status = previous ? 'stale' : 'pending';
      const directory = join(this.gitDirectory, this.key(key));
      const { files, stats } = await indexGitRevision({ directory, repository: repository.fullName, revision,
        token: this.token, testRemote: this.testRemote?.(key), previous: sameMode ? previous : null, signal, semantic: ref.semantic });
      await this.save(key, { ...ref, files });
      state.status = 'ready';
      this.queueSemantic(key, { ...ref, files });
      state.updates = (state.updates ?? 0) + 1;
      if (state.updates % 12 === 0) {
        await repositoryGit(directory, ['gc', '--prune=now', '--quiet'], { signal }).catch(error => {
          if (!signal.aborted) this.onError(key, error);
        });
      }
      return stats;
    } catch (error) {
      if (signal.aborted) return;
      if (deniedStatuses.has(error.status)) state.verified = false;
      state.status = state.verified && previous ? 'stale' : 'unavailable';
      this.onError(key, error);
    }
  }

  refresh() {
    return this.running ??= (async () => {
      const updates = new Map();
      for (const [key, state] of this.repositories) {
        if (this.abort.signal.aborted) break;
        updates.set(key, await this.update(key, state));
      }
      return updates;
    })().finally(() => { this.running = null; });
  }

  start() {
    const tick = async () => {
      try { await this.refresh(); }
      catch (error) { this.onError(null, error); }
      if (!this.abort.signal.aborted) this.timer = setTimeout(tick, this.pollMs).unref();
    };
    void tick();
  }

  stop() {
    this.abort.abort();
    clearTimeout(this.timer);
    return this.running;
  }

  async search(input, allowed, signal) {
    const query = searchQuery(input.query);
    const repository = input.repository === undefined ? null : githubRepo(input.repository).join('/').toLowerCase();
    const limit = input.limit ?? 8;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new Error('Choose a search limit of 1–20.');
    const hits = [];
    const authorizedKeys = [...this.repositories.keys()].filter(key => (!repository || repository === key) && allowed(key));
    const vector = authorizedKeys.length && this.semantic ? await this.semantic.embed(query.text, signal).catch(() => null) : null;
    const coverage = { ready: 0, pending: 0, stale: 0, unavailable: 0 };
    for (const key of authorizedKeys) {
      const state = this.repositories.get(key);
      signal.throwIfAborted();
      if ((repository && repository !== key) || !allowed(key)) continue;
      coverage[state.status]++;
      if (state.status !== 'ready' && state.status !== 'stale') continue;
      const snapshot = await this.snapshot(key);
      if (!snapshot || !state.verified) continue;
      const perRepo = repository ? limit : Math.min(limit, 5);
      const matches = bestMatches(snapshot.files, query, perRepo);
      if (vector) {
        const scored = await this.semantic.scores('repository/' + key, this.entries(snapshot), vector).catch(() => []);
        const lexicalPaths = new Set(matches.map(match => match.path));
        matches.push(...scored.filter(item => !lexicalPaths.has(item.id)).slice(0, perRepo)
          .map(item => ({ path: item.id, rank: 24 + item.score * 45 })));
      }
      for (const hit of matches.sort((a, b) => b.rank - a.rank).slice(0, perRepo)) {
        const path = hit.path.split('/').map(encodeURIComponent).join('/');
        const url = `https://github.com/${snapshot.repository}/blob/${snapshot.revision}/${path}` + (hit.line ? '#L' + hit.line : '');
        hits.push({ ...hit, repository: snapshot.repository, branch: snapshot.branch, revision: snapshot.revision, url,
          ...(state.status === 'stale' && { stale: true }) });
      }
      await yieldToGateway();
    }
    hits.sort((left, right) => right.rank - left.rank || left.repository.localeCompare(right.repository) || left.path.localeCompare(right.path));
    const authorized = hits.filter(hit => {
      const key = hit.repository.toLowerCase();
      return this.repositories.get(key)?.verified && allowed(key);
    });
    return { matches: authorized.slice(0, limit).map(({ rank, ...hit }) => hit), coverage };
  }
}
