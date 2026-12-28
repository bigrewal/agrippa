import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export class ProposalError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function field(value, label, limit, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > limit || (!optional && !value.trim())) {
    throw new ProposalError(`${label} must contain ${optional ? 'at most ' : '1–'}${limit} characters.`);
  }
  return value.trim();
}

export function scopeFields(data) {
  return {
    scope: field(data?.scope, 'Implementation scope', 8000),
    criteria: field(data?.criteria, 'Acceptance criteria', 8000),
    risk: field(data?.risk, 'Risks and dependencies', 4000, true),
  };
}

export class Proposals {
  constructor(directory) {
    this.directory = directory;
  }

  save(ticket) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, ticket.id + '.json');
    writeFileSync(path + '.tmp', JSON.stringify(ticket), { mode: 0o600 });
    renameSync(path + '.tmp', path);
    return ticket;
  }

  get(id) {
    if (!idPattern.test(id)) return null;
    try { return JSON.parse(readFileSync(join(this.directory, id + '.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  list() {
    let files;
    try { files = readdirSync(this.directory); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return files.filter(name => name.endsWith('.json'))
      .map(name => this.get(name.slice(0, -5))).filter(Boolean)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  findByJira(url) {
    return this.list().find(ticket => ticket.jiraIssue?.url === url);
  }

  importJira(issue, context, repository, revision) {
    // Lookup and save are synchronous within the single gateway process.
    const existing = this.findByJira(issue.url);
    if (existing) return { proposal: existing, created: false };
    const proposal = this.create({
      title: issue.summary,
      description: issue.description || issue.summary,
    }, repository, revision, {
      jiraIssue: { key: issue.key, url: issue.url, status: issue.status, issueType: issue.issueType, priority: issue.priority },
      context: field(context, 'Additional context', 4000, true),
    });
    return { proposal, created: true };
  }

  create(data, repository, revision, source) {
    const id = randomUUID();
    const updatedAt = new Date().toISOString();
    return this.save({
      id, key: 'PROP-' + id.slice(0, 8).toUpperCase(),
      title: field(data?.title, 'Title', source ? 1000 : 160),
      description: field(data?.description, 'Work request', source ? 12_000 : 8000),
      repository, revision, version: 1, updatedAt, stage: 'Submitted',
      scope: '', criteria: '', risk: '', files: [],
      scopeRunId: null, scopeError: null, revisionNotes: '',
      ...source,
      activity: [{ at: updatedAt, text: source ? `Imported ${source.jiraIssue.key} from Jira.` : 'Proposal created.' }],
    });
  }

  change(ticket, patch, text) {
    const updatedAt = new Date().toISOString();
    return this.save({
      ...ticket, ...patch, updatedAt, version: ticket.version + 1,
      activity: [{ at: updatedAt, text }, ...ticket.activity].slice(0, 100),
    });
  }

  review(ticket, data) {
    const { action } = data;
    const editable = ['Submitted', 'Needs revision', 'Scope failed', 'In review'];
    if (action === 'submit' && editable.includes(ticket.stage)) {
      return this.change(ticket, { ...scopeFields(data), stage: 'In review', scopeError: null }, 'Scope submitted for review.');
    }
    if (action === 'approve' && ticket.stage === 'In review') {
      return this.change(ticket, { ...scopeFields(data), stage: 'Ready to build' }, 'Scope approved.');
    }
    if (action === 'revise' && ticket.stage === 'In review') {
      const revisionNotes = field(data.notes, 'Revision notes', 4000);
      return this.change(ticket, { ...scopeFields(data), revisionNotes, stage: 'Needs revision' }, 'Revision requested: ' + revisionNotes);
    }
    throw new ProposalError('This action is unavailable at the current proposal stage.', 409);
  }

  recover() {
    for (const ticket of this.list()) {
      if (ticket.stage !== 'Scoping') continue;
      this.change(ticket, { stage: 'Scope failed', scopeRunId: null, scopeError: 'The gateway stopped during scoping. Run it again to continue.' }, 'Scoping interrupted by gateway restart.');
    }
  }
}
