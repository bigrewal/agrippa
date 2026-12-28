import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToAdf } from './jira-adf.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const jiraDraftTool = {
  name: 'draft_jira_ticket',
  description: 'Prepare a Jira ticket for user review. Describe the required behavior and testable acceptance criteria. Leave code locations, filenames, and implementation steps out of the Jira description. This saves a draft only.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['summary', 'description'], properties: {
    summary: { type: 'string', description: 'Concise ticket title.' }, description: { type: 'string', description: 'Plain text ticket description and acceptance criteria.' },
    projectKey: { type: 'string', description: 'Jira project key if known.' }, issueType: { type: 'string', description: 'Jira issue type, such as Task, Story, or Bug.' },
  } },
};

function clean(value, name, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new Error(`${name} must be ${required ? '1' : '0'}–${max} characters.`);
  return value.trim();
}
function fields(input, defaults = {}) {
  const projectKey = clean(input?.projectKey ?? defaults.projectKey ?? '', 'Project key', 40, false).toUpperCase();
  if (projectKey && !/^[A-Z][A-Z0-9_]*$/.test(projectKey)) throw new Error('Enter a valid Jira project key.');
  const summary = clean(input?.summary, 'Summary', 255);
  if (/[\r\n]/.test(summary)) throw new Error('Summary must be a single line.');
  return { projectKey, issueType: clean(input?.issueType || defaults.issueType || 'Task', 'Issue type', 80), summary,
    description: clean(input?.description, 'Description', 30_000) };
}
function version(draft) { return createHash('sha256').update(JSON.stringify([draft.projectKey, draft.issueType, draft.summary, draft.description])).digest('hex'); }

export class JiraDrafts {
  constructor(store, defaults = {}) { this.store = store; this.defaults = defaults; }
  path(sessionId, id) {
    if (!uuid.test(sessionId) || !uuid.test(id)) throw new Error('Invalid ticket identifier.');
    return join(this.store.dir(sessionId), 'jira', `${id}.json`);
  }
  save(draft) {
    const path = this.path(draft.sessionId, draft.id);
    mkdirSync(join(this.store.dir(draft.sessionId), 'jira'), { recursive: true, mode: 0o700 });
    const temp = `${path}.tmp`;
    writeFileSync(temp, JSON.stringify(draft), { mode: 0o600 });
    renameSync(temp, path);
    return { ...draft, version: version(draft) };
  }
  get(sessionId, id) {
    try { const draft = JSON.parse(readFileSync(this.path(sessionId, id), 'utf8')); return { ...draft, version: version(draft) }; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  list(sessionId) {
    try { return readdirSync(join(this.store.dir(sessionId), 'jira')).filter(name => /^[0-9a-f-]+\.json$/i.test(name)).map(name => this.get(sessionId, name.slice(0, -5))).filter(Boolean).sort((a,b) => b.createdAt.localeCompare(a.createdAt)); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  create(sessionId, runId, input) {
    const draft = { id: randomUUID(), sessionId, runId, ...fields(input, this.defaults), state: 'draft', createdAt: new Date().toISOString() };
    return this.save(draft);
  }
  update(sessionId, id, input, expectedVersion) {
    const draft = this.get(sessionId, id);
    if (!draft) throw new Error('Draft not found.');
    if (draft.state !== 'draft') throw new Error('This ticket can no longer be edited.');
    if (draft.version !== expectedVersion) throw new Error('This draft has changed. Refresh it before saving.');
    const { version: _, ...current } = draft;
    return this.save({ ...current, ...fields(input) });
  }
  transition(draft, patch) { const { version: _, ...current } = draft; return this.save({ ...current, ...patch }); }
}

export function jiraConfig(env) {
  const base = env.AGRIPPA_JIRA_BASE_URL?.trim();
  const email = env.AGRIPPA_JIRA_EMAIL?.trim();
  const token = env.AGRIPPA_JIRA_API_TOKEN?.trim();
  if (!base || !email || !token) return null;
  const url = new URL(base);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/' || !/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/i.test(url.hostname)) throw new Error('AGRIPPA_JIRA_BASE_URL must be an HTTPS Jira Cloud site such as https://example.atlassian.net.');
  return { base: url.origin, authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}` };
}

export function jiraCreateFields(draft) {
  const value = fields(draft);
  if (!value.projectKey) throw new Error('Enter a Jira project key before creating the ticket.');
  return { project: { key: value.projectKey }, issuetype: { name: value.issueType }, summary: value.summary, description: markdownToAdf(value.description) };
}

export async function createIssue(config, draft, request = fetch) {
  if (!config) throw new Error('Jira is not configured. Set the Jira Cloud URL, email, and API token on the gateway.');
  const payload = jiraCreateFields(draft);
  let response;
  try {
    response = await request(`${config.base}/rest/api/3/issue`, { method:'POST', redirect:'error', signal:AbortSignal.timeout(20_000),
      headers:{ Authorization:config.authorization, Accept:'application/json', 'Content-Type':'application/json' },
      body:JSON.stringify({ fields: payload }) });
  } catch { const error = new Error('Jira did not confirm whether the ticket was created. Check Jira before trying again.'); error.uncertain = true; throw error; }
  if (!response.ok) {
    const details = await response.json().catch(() => null);
    const messages = [...(Array.isArray(details?.errorMessages) ? details.errorMessages : []), ...Object.values(details?.errors ?? {})].filter(value => typeof value === 'string').join(' ');
    const error = new Error(`Jira rejected the ticket (${response.status}).${messages ? ` ${messages.slice(0, 1000)}` : ''}`);
    error.uncertain = ![400,401,403,404,422].includes(response.status);
    if (error.uncertain) error.message = `Jira returned ${response.status} without confirming whether the ticket was created. Check Jira before trying again.`;
    throw error;
  }
  const result = await response.json().catch(() => null);
  if (!result || typeof result.key !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/i.test(result.key)) { const error = new Error('Jira returned an unexpected response. Check Jira before trying again.'); error.uncertain = true; throw error; }
  return { key: result.key, url: `${config.base}/browse/${encodeURIComponent(result.key)}` };
}
