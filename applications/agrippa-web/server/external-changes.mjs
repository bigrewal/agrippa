import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const externalChangesPath = '/api/agent/changes';

export class ChangeError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export function changeText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) throw new ChangeError(`Enter ${label} of up to ${max} characters.`);
  return value.trim();
}

export class ExternalChanges {
  constructor(directory, adapters) {
    this.directory = directory;
    this.adapters = adapters;
    this.running = new Set();
    this.targets = new Set();
  }

  file(owner, id) { return join(this.directory, owner, id + '.json'); }

  save(owner, change, patch) {
    const next = { ...change, ...patch, version: change.version + 1, updatedAt: Date.now() };
    mkdirSync(join(this.directory, owner), { recursive: true, mode: 0o700 });
    const file = this.file(owner, change.id);
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    return next;
  }

  get(owner, id) {
    if (!uuid.test(id)) return null;
    try {
      const change = JSON.parse(readFileSync(this.file(owner, id), 'utf8'));
      if (change.status === 'applying' && !this.running.has(id)) return this.save(owner, change, {
        status: 'uncertain', error: 'Publishing was interrupted. Check the external record before continuing.',
      });
      return change;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  list(owner) {
    let files;
    try { files = readdirSync(join(this.directory, owner)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return files.filter(file => file.endsWith('.json')).map(file => this.get(owner, file.slice(0, -5))).filter(Boolean)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  view(change) {
    const { internal, ...view } = change;
    return view.status === 'pending' && view.expiresAt <= Date.now() ? { ...view, status: 'expired' } : view;
  }

  async propose(owner, system, input, { signal, sessionId } = {}) {
    const adapter = this.adapters[system];
    if (!owner || !adapter?.enabled(owner)) throw new ChangeError('This integration is unavailable for reviewed changes.', 403);
    const proposal = await adapter.prepare(owner, input, signal);
    signal?.throwIfAborted();
    if (this.list(owner).filter(item => this.view(item).status === 'pending').length >= 50) throw new ChangeError('Review your outstanding changes before creating another.', 409);
    const change = this.save(owner, { id: randomUUID(), version: 0, system, sessionId, createdAt: Date.now(),
      expiresAt: Date.now() + 7 * 86_400_000, ...proposal }, { status: 'pending' });
    return this.view(change);
  }

  async decide(owner, id, input) {
    const change = this.get(owner, id);
    if (!change || !this.visible(owner, change)) throw new ChangeError('Change not found.', 404);
    if (input?.version !== change.version) throw new ChangeError('This review changed. Open it again.', 409);
    const status = this.view(change).status;
    if (!['pending', 'uncertain'].includes(status)) throw new ChangeError('This change no longer needs approval.', 409);
    if (input.action === 'reject' && status === 'pending') return this.view(this.save(owner, change, { status: 'rejected', decidedAt: Date.now() }));
    if (input.action !== 'approve') throw new ChangeError('Choose an available review action.');
    const adapter = this.adapters[change.system];
    if (!adapter?.enabled(owner)) throw new ChangeError('You no longer have permission to apply this change.', 403);
    const target = [change.system, change.internal.site ?? '', change.internal.target].join(':').toLowerCase();
    if (this.targets.has(target)) throw new ChangeError('Another reviewed change is being applied to this record.', 409);
    this.running.add(id);
    this.targets.add(target);
    try {
      const applying = this.save(owner, change, { status: 'applying', decidedAt: change.decidedAt ?? Date.now(), error: null });
      const checkpoint = internal => this.save(owner, this.get(owner, id), { internal });
      try {
        const result = await adapter.apply(owner, applying, { reconcile: status === 'uncertain', checkpoint });
        return this.view(this.save(owner, this.get(owner, id), { status: 'applied', result }));
      } catch (error) {
        const current = this.get(owner, id);
        const code = error.status;
        const state = error instanceof ChangeError && code === 409 ? 'conflict'
          : status === 'uncertain' || ![400, 401, 403, 404, 422].includes(code) || current.internal.created ? 'uncertain' : 'failed';
        const message = code && typeof error.message === 'string' ? error.message : 'Could not confirm the external write. Check its outcome before retrying.';
        return this.view(this.save(owner, current, { status: state, error: message }));
      }
    } finally {
      this.running.delete(id);
      this.targets.delete(target);
    }
  }

  visible(owner, change) {
    const adapter = this.adapters[change.system];
    return adapter?.enabled(owner) && (adapter.visible?.(owner, change) ?? true);
  }

  async route(request, response, url, { owner, body, json }) {
    try {
      if (!owner) throw new ChangeError('Sign in to review external changes.', 401);
      if (url.pathname === externalChangesPath && request.method === 'GET') {
        return json(response, 200, { changes: this.list(owner).filter(change => this.visible(owner, change)).map(change => this.view(change)),
          templates: this.adapters.github?.templates(owner) ?? [] });
      }
      if (url.pathname === externalChangesPath && request.method === 'POST') {
        return json(response, 201, { change: await this.propose(owner, 'github', await body(request)) });
      }
      const match = /^\/api\/agent\/changes\/([a-f0-9-]{36})$/.exec(url.pathname);
      if (match && request.method === 'POST') {
        return json(response, 200, { change: await this.decide(owner, match[1], await body(request)) });
      }
      throw new ChangeError('Change not found.', 404);
    } catch (error) {
      json(response, error.status ?? 502, { error: error.status ? error.message : 'Could not complete the change request.' });
    }
  }
}
