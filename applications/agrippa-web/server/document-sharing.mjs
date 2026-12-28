import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KnowledgeError } from './document-source.mjs';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const ownerId = /^[a-f0-9]{64}$/;

export class DocumentSharing {
  constructor(directory) { this.directory = directory; }

  read(id) {
    if (!uuid.test(id)) return null;
    try { return JSON.parse(readFileSync(join(this.directory, id + '.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  save(grant) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = join(this.directory, grant.id + '.json');
    writeFileSync(file + '.tmp', JSON.stringify(grant), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    return grant;
  }

  view(grant) {
    return { count: grant?.readers.length ?? 0, invite: grant?.expiresAt > Date.now() ? grant.invite : null };
  }

  ownerFor(id, reader) {
    if (!ownerId.test(reader)) return null;
    const grant = this.read(id);
    return grant?.readers.includes(reader) ? grant.owner : null;
  }

  list(reader) {
    if (!ownerId.test(reader)) return [];
    let files;
    try { files = readdirSync(this.directory); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return files.filter(name => name.endsWith('.json')).map(name => this.read(name.slice(0, -5)))
      .filter(grant => grant?.readers.includes(reader));
  }

  manage(id, owner, action) {
    if (!ownerId.test(owner)) throw new KnowledgeError('Document sharing requires a hosted account.', 403);
    const current = this.read(id) ?? { id, owner, readers: [] };
    if (current.owner !== owner) throw new KnowledgeError('Document not found.', 404);
    if (action === 'invite') return this.view(this.save({ ...current, invite: id + '.' + randomUUID(), expiresAt: Date.now() + 7 * 86_400_000 }));
    if (action === 'revoke') return this.view(this.save({ id, owner, readers: [] }));
    throw new KnowledgeError('Choose a sharing action.');
  }

  join(reader, code) {
    const grant = typeof code === 'string' && code.length === 73 ? this.read(code.slice(0, 36)) : null;
    if (!ownerId.test(reader) || !grant || grant.invite !== code || grant.expiresAt <= Date.now()) throw new KnowledgeError('Document invite is invalid or expired.', 404);
    if (reader === grant.owner || grant.readers.includes(reader)) return grant;
    if (grant.readers.length >= 50 || this.list(reader).length >= 50) throw new KnowledgeError('Document sharing limit reached.', 409);
    return this.save({ ...grant, readers: [...grant.readers, reader] });
  }
}
