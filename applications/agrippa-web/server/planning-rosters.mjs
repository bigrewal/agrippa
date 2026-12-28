import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const inviteLifetime = 7 * 24 * 60 * 60 * 1000;

class RosterError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function visible(roster, owner) {
  const editable = roster.owner === owner;
  return {
    id: roster.id, name: roster.name, version: roster.version, members: roster.members, editable,
    ...(editable && { invite: roster.invite?.expiresAt > Date.now() ? roster.invite : null, readerCount: roster.readers.length }),
  };
}

export class PlanningRosters {
  constructor(directory, validateMembers) {
    this.directory = directory;
    this.validateMembers = validateMembers;
  }

  get(id) {
    if (!uuid.test(id)) return null;
    try { return JSON.parse(readFileSync(join(this.directory, id + '.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  list(owner) {
    let entries;
    try { entries = readdirSync(this.directory); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return entries.filter(file => file.endsWith('.json')).map(file => this.get(file.slice(0, -5)))
      .filter(roster => roster && (roster.owner === owner || roster.readers.includes(owner)))
      .sort((left, right) => left.name.localeCompare(right.name));
  }

  save(roster) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = join(this.directory, roster.id + '.json');
    const next = { ...roster, version: roster.version + 1 };
    writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(file + '.tmp', file);
    return next;
  }

  fields(data) {
    const name = typeof data?.name === 'string' ? data.name.trim() : '';
    if (!name || name.length > 100) throw new RosterError('Enter a roster name of up to 100 characters.');
    const members = this.validateMembers(data?.members);
    if (!members.length) throw new RosterError('Add at least one team member.');
    return { name, members };
  }

  join(code, owner) {
    const [id, secret, extra] = typeof code === 'string' && code.length === 73 ? code.split('.') : [];
    const roster = secret && extra === undefined ? this.get(id) : null;
    if (!roster?.invite || roster.invite.code !== code || roster.invite.expiresAt <= Date.now()) {
      throw new RosterError('Roster invite is invalid or expired.', 404);
    }
    if (roster.owner === owner || roster.readers.includes(owner)) return roster;
    if (roster.readers.length >= 50) throw new RosterError('This roster has reached its sharing limit.', 409);
    return this.save({ ...roster, readers: [...roster.readers, owner] });
  }

  async route(request, response, { body, json, owner: signedOwner }) {
    const root = '/api/agent/plans/rosters';
    const path = request.url;
    if (path !== root && !path.startsWith(root + '/')) return false;
    const owner = signedOwner ?? 'local';
    const method = request.method;
    try {
      if (path === root && method === 'GET') {
        json(response, 200, { rosters: this.list(owner).map(roster => visible(roster, owner)) });
        return true;
      }
      if (!['POST', 'PATCH'].includes(method)) throw new RosterError('Method unavailable.', 405);
      const data = await body(request);
      if (path === root && method === 'POST') {
        if (this.list(owner).filter(roster => roster.owner === owner).length >= 30) throw new RosterError('You can save up to 30 rosters.', 409);
        const roster = this.save({ id: randomUUID(), owner, version: 0, readers: [], invite: null, ...this.fields(data) });
        json(response, 201, { roster: visible(roster, owner) });
        return true;
      }
      if (path === root + '/join' && method === 'POST' && signedOwner) {
        json(response, 200, { roster: visible(this.join(data?.code, owner), owner) });
        return true;
      }
      const [id, action, extra] = path.slice(root.length + 1).split('/');
      const roster = this.get(id);
      if (!roster || roster.owner !== owner || extra !== undefined) throw new RosterError('Roster not found.', 404);
      if (data?.version !== roster.version) throw new RosterError('This roster changed. Refresh the roster list before saving.', 409);
      if (!action && method === 'PATCH') {
        json(response, 200, { roster: visible(this.save({ ...roster, ...this.fields(data) }), owner) });
        return true;
      }
      if (action === 'share' && method === 'POST' && signedOwner) {
        if (!['invite', 'revoke'].includes(data.action)) throw new RosterError('Choose a sharing action.');
        const next = data.action === 'invite'
          ? { ...roster, invite: { code: roster.id + '.' + randomUUID(), expiresAt: Date.now() + inviteLifetime } }
          : { ...roster, invite: null, readers: [] };
        json(response, 200, { roster: visible(this.save(next), owner) });
        return true;
      }
      throw new RosterError('Method unavailable.', 405);
    } catch (error) {
      if (!error.status) throw error;
      json(response, error.status, { error: error.message });
    }
    return true;
  }
}
