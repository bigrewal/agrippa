import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { KnowledgeError } from './document-source.mjs';
import { numericId } from './jama.mjs';

const jiraProject = /^[A-Z][A-Z0-9_]{0,19}$/;
const jiraKey = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
const safeReject = new Set([400, 401, 403, 404, 409, 429, 503]);

function stored(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function save(path, data) {
  writeFileSync(path + '.new', JSON.stringify(data), { mode: 0o600 });
  renameSync(path + '.new', path);
}
function title(value, max = 150) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new KnowledgeError('Enter a title of 1 to ' + max + ' characters.');
  }
  return value.trim();
}
function adf(paragraphs, link) {
  const content = paragraphs.map(value => ({
    type: 'paragraph', content: value.split('\n').flatMap((line, index) => [
      ...(index ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : []),
    ]),
  }));
  content.push({ type: 'paragraph', content: [{ type: 'text', text: 'Open source in Agrippa',
    marks: [{ type: 'link', attrs: { href: link } }] }] });
  return { type: 'doc', version: 1, content };
}
function getPage(value) {
  const offset = Number(value ?? 0);
  if (!Number.isInteger(offset) || offset < 0 || offset > 100_000) throw new KnowledgeError('Invalid page.');
  return offset;
}

export class RequirementsPublishing {
  #jobs = new Set();
  constructor(jama, atlassian) {
    this.jama = jama;
    this.atlassian = atlassian;
  }

  async jiraOptions(owner, project, siteId) {
    if (!jiraProject.test(project ?? '')) throw new KnowledgeError('Enter a valid Jira project key.');
    const endpoint = '/rest/api/3';
    const { data, site } = await this.atlassian.jira(owner, endpoint + '/project/' + project, { siteId });
    const issueTypes = (data.issueTypes ?? []).filter(type => numericId(type.id));
    const creatable = new Set();
    for (let offset = 0; offset < 500;) {
      const { data: page } = await this.atlassian.jira(owner, endpoint + '/issue/createmeta/' + project +
        '/issuetypes?maxResults=50&startAt=' + offset, { siteId: site.id });
      const types = page.issueTypes ?? page.values ?? [];
      for (const type of types) creatable.add(String(type.id));
      offset += types.length;
      if (!types.length || page.isLast || offset >= Number(page.total)) break;
    }
    const options = level => issueTypes.filter(type => type.hierarchyLevel === level && creatable.has(String(type.id)))
      .map(({ id, name }) => ({ id: String(id), name }));
    const epics = options(1);
    const children = options(0);
    return { site: { id: site.id, name: site.name, url: site.url }, project, epics, children };
  }

  async browse(suffix, params, owner) {
    if (suffix === '/integrations') {
      return { jama: !!this.jama.config, jamaProjects: this.jama.config?.projects ?? [],
        jamaDestinations: this.jama.config?.destinations ?? [], jira: !!this.atlassian.config?.jiraWrites };
    }
    if (suffix === '/jama/search') {
      const query = title(params.get('q'), 160);
      return this.jama.search(params.get('project'), query, getPage(params.get('start')));
    }
    const item = /^\/jama\/items\/([1-9]\d{0,14})(?:\/(upstream|downstream))?$/.exec(suffix);
    if (item?.[2]) return this.jama.trace(item[1], item[2], getPage(params.get('start')));
    if (item) return { item: this.jama.view(await this.jama.item(item[1])) };
    if (suffix === '/jira/options') return this.jiraOptions(owner, params.get('project'));
    throw new KnowledgeError('Knowledge endpoint not found.', 404);
  }

  view(path) {
    const run = stored(path);
    if (!run || this.#jobs.has(path) || run.status !== 'running') return run;
    const active = run.entries.find(entry => entry.status === 'sending');
    if (active) {
      active.status = 'uncertain';
      active.error = 'The gateway restarted before the result was confirmed.';
    }
    run.status = 'paused';
    save(path, run);
    return run;
  }

  async approve(path, readReview, system, owner, data, origin) {
    if (this.view(path)) throw new KnowledgeError('This extraction already has a publishing batch for this destination.', 409);
    const review = readReview();
    if (review?.status !== 'ready' || review.version !== data?.version) throw new KnowledgeError('Save the current requirements review before publishing.', 409);
    const selected = new Map(review.candidates.filter(item => item.selected).map(item => [item.id, item]));
    if (!Array.isArray(data.items) || !data.items.length || data.items.length > 50 ||
        new Set(data.items.map(item => item?.id)).size !== data.items.length ||
        data.items.some(item => !selected.has(item?.id))) {
      throw new KnowledgeError('Choose up to 50 distinct requirements from the saved selection.');
    }
    let target;
    if (system === 'jama') target = { ...await this.jama.target(data.destination), tenant: this.jama.config.base };
    else {
      const options = await this.jiraOptions(owner, data.project, data.siteId);
      if (options.site.id !== data.siteId || !options.epics.some(item => item.id === data.epicType) ||
          !options.children.some(item => item.id === data.childType)) throw new KnowledgeError('Choose the Jira site and issue types from the project’s available options.');
      target = { site: options.site, project: options.project, epicType: data.epicType, childType: data.childType };
    }
    if (this.view(path) || readReview()?.version !== review.version) throw new KnowledgeError('The publishing batch or review changed. Reopen it and try again.', 409);
    const id = randomUUID();
    const entries = data.items.map(item => {
      const candidate = selected.get(item.id);
      const link = origin + '/knowledge?' + new URLSearchParams({ extraction: review.id, candidate: item.id });
      const marker = `Agrippa reference ${id}/${item.id}`;
      const description = system === 'jira' ? title(item.description, 3000) : candidate.text;
      return {
        id: item.id, title: title(item.title, system === 'jira' ? 255 : 150), status: 'pending', marker, link,
        paragraphs: [description, ...candidate.citations.map(cite => `${cite.document} · ${cite.location}\n${cite.quote}`), marker],
      };
    });
    if (system === 'jira') {
      const marker = `Agrippa reference ${id}/EPIC`;
      const link = origin + '/knowledge?' + new URLSearchParams({ extraction: review.id });
      const description = data.epicDescription;
      if (typeof description !== 'string' || description.length > 3000) throw new KnowledgeError('Keep the Epic description within 3,000 characters.');
      entries.unshift({ id: 'EPIC', title: title(data.epicTitle, 255), status: 'pending', marker, link,
        paragraphs: [description, marker].filter(Boolean) });
    }
    return this.start(path, { id, system, target, reviewVersion: review.version, entries }, owner);
  }

  start(path, run, owner) {
    if (this.#jobs.size >= 2) throw new KnowledgeError('Publishing is busy. Try again shortly.', 429);
    run.status = 'running';
    save(path, run);
    this.#jobs.add(path);
    const response = structuredClone(run);
    void this.execute(path, run, owner).catch(() => {
      console.error('Could not store a requirements publishing result.');
    }).finally(() => this.#jobs.delete(path));
    return response;
  }

  retry(path, owner) {
    const run = this.view(path);
    if (!run || run.status !== 'paused' || run.entries.some(entry => entry.status === 'uncertain')) {
      throw new KnowledgeError('Confirm uncertain results before resuming this batch.', 409);
    }
    return this.start(path, run, owner);
  }

  async execute(path, run, owner) {
    const { system, target } = run;
    try {
      if (system === 'jama') {
        if (this.jama.config?.base !== target.tenant) throw new KnowledgeError('Reconnect the original Jama tenant.', 409);
        await this.jama.target(target.id);
      } else if (this.atlassian.status(owner).site?.id !== target.site.id) {
        throw new KnowledgeError('Reconnect the original Jira site in Knowledge.', 401);
      }
      delete run.error;
      for (const entry of run.entries) {
        if (entry.status === 'created') continue;
        entry.status = 'sending';
        delete entry.error;
        save(path, run);
        try {
          const created = system === 'jama' ? await this.jama.create(target, entry) : await this.createIssue(run, owner, entry);
          Object.assign(entry, created, { status: 'created' });
          save(path, run);
        } catch (error) {
          entry.status = safeReject.has(error.status) ? 'failed' : 'uncertain';
          entry.error = entry.status === 'failed' ? error.message : 'The provider may have created this item. Find it by its Agrippa reference before resuming.';
          save(path, run);
          break;
        }
      }
    } catch (error) { run.error = error.message; }
    run.status = run.entries.every(entry => entry.status === 'created') ? 'complete' : 'paused';
    save(path, run);
  }

  async createIssue(run, owner, entry) {
    const { target } = run;
    const epic = entry.id === 'EPIC';
    const fields = {
      project: { key: target.project }, issuetype: { id: epic ? target.epicType : target.childType },
      summary: entry.title, description: adf(entry.paragraphs, entry.link),
      ...(!epic && { parent: { key: run.entries[0].key } }),
    };
    const { data } = await this.atlassian.jira(owner, '/rest/api/3/issue', { fields, siteId: target.site.id });
    if (!jiraKey.test(data?.key ?? '')) throw new KnowledgeError('Jira did not confirm the issue key.', 502);
    return { key: data.key, url: target.site.url + '/browse/' + data.key };
  }

  async reconcile(path, owner, data) {
    const run = this.view(path);
    const entry = run?.entries.find(item => item.id === data?.id && item.status === 'uncertain');
    if (!entry || run.status !== 'paused' || this.#jobs.has(path)) throw new KnowledgeError('No unconfirmed result matches that requirement.', 409);
    this.#jobs.add(path);
    try {
      const key = typeof data.key === 'string' ? data.key.trim() : '';
      const { target } = run;
      let url;
      if (run.system === 'jama') {
        if (this.jama.config?.base !== target.tenant) throw new KnowledgeError('Reconnect the original Jama tenant.', 409);
        const item = await this.jama.item(key);
        if (String(item.project) !== target.projectId || String(item.itemType) !== target.itemTypeId ||
            String(item.location?.parent?.item) !== target.parentId || !item.fields?.description?.includes(entry.marker)) {
          throw new KnowledgeError('This Jama item does not match the approved requirement and destination.', 409);
        }
        url = this.jama.url(key);
      } else {
        if (!jiraKey.test(key)) throw new KnowledgeError('Enter a Jira issue key.');
        const { data: issue } = await this.atlassian.jira(owner, '/rest/api/3/issue/' + key + '?fields=description,project,issuetype,parent', { siteId: target.site.id });
        const epic = entry.id === 'EPIC';
        if (issue.key !== key || issue.fields?.project?.key !== target.project ||
            String(issue.fields?.issuetype?.id) !== (epic ? target.epicType : target.childType) ||
            (!epic && issue.fields?.parent?.key !== run.entries[0].key) ||
            !JSON.stringify(issue.fields?.description ?? '').includes(entry.marker)) {
          throw new KnowledgeError('This Jira issue does not match the approved draft and destination.', 409);
        }
        url = target.site.url + '/browse/' + key;
      }
      Object.assign(entry, { key, url, status: 'created' });
      delete entry.error;
      if (run.entries.every(item => item.status === 'created')) run.status = 'complete';
      save(path, run);
      return run;
    } finally { this.#jobs.delete(path); }
  }
}
