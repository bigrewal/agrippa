import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Local single-gateway store. Its interface keeps persistence independent of HTTP
// and can later be implemented by a shared database and object storage.
export class SessionStore {
  constructor(root) {
    this.root = root;
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  dir(id) { return join(this.root, id); }
  delete(id) { rmSync(this.dir(id), { recursive: true, force: true }); }
  get(id) {
    try { return JSON.parse(readFileSync(join(this.dir(id), 'session.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  save(session) {
    const dir = this.dir(session.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dir, 'session.json.tmp');
    writeFileSync(temporary, JSON.stringify(session), { mode: 0o600 });
    renameSync(temporary, join(dir, 'session.json'));
  }
  append(id, record) {
    appendFileSync(join(this.dir(id), 'events.ndjson'), JSON.stringify(record) + '\n', { mode: 0o600 });
  }
  events(id) {
    let content;
    try { content = readFileSync(join(this.dir(id), 'events.ndjson'), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    // A crash can leave a partial final line; completed lines remain usable.
    const records = content.split('\n').slice(0, -1).map(line => JSON.parse(line));
    const edits = this.get(id)?.edits ?? [];
    const superseded = new Set(edits.map(edit => edit.previousRequestId));
    const committed = new Set(edits.map(edit => edit.requestId));
    return records.filter(record => !superseded.has(record.requestId) && (!record.editTransaction || committed.has(record.editTransaction)));
  }
  list() {
    return readdirSync(this.root, { withFileTypes: true }).filter(item => item.isDirectory())
      .map(item => this.get(item.name)).filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  recover(session) {
    if (!session.activeRunId) return session;
    const log = join(this.dir(session.id), 'events.ndjson');
    try {
      const bytes = readFileSync(log);
      if (bytes.length && bytes.at(-1) !== 10) truncateSync(log, bytes.lastIndexOf(10) + 1);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const events = this.events(session.id);
    const terminal = events.findLast(record => record.requestId === session.activeRunId && record.event?.type === 'done');
    if (!terminal) {
      this.append(session.id, { requestId: session.activeRunId, event: { type: 'done', status: 'interrupted', message: 'The gateway stopped before this run finished.' } });
    }
    session.activeRunId = null;
    if (session.proposal) session.implementationStatus = terminal?.event.status ?? 'interrupted';
    session.updatedAt = new Date().toISOString();
    this.save(session);
    return session;
  }
}
