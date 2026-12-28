import { KnowledgeError } from './document-source.mjs';

export const numericId = value => /^[1-9]\d{0,14}$/.test(String(value ?? ''));
const readable = value => typeof value === 'string' && !!value.trim();
const plain = value => typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim() : '';
const escape = value => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function jamaConfig(raw) {
  if (!raw) return null;
  let config;
  try { config = JSON.parse(raw); }
  catch { throw new Error('The Jama secret must contain valid JSON.'); }
  const { baseUrl, read, write, projects, destinations = [], reviewSubjects = [], reviewRelationshipTypes = [] } = config ?? {};
  let url;
  try { url = new URL(baseUrl); }
  catch { throw new Error('Configure the HTTPS origin of the Jama tenant.'); }
  const credential = value => readable(value?.clientId) && readable(value?.clientSecret);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !credential(read) || !Array.isArray(projects) || !projects.length || projects.length > 50 ||
      !projects.every(project => numericId(project.id) && readable(project.name)) ||
      new Set(projects.map(project => String(project.id))).size !== projects.length ||
      !Array.isArray(destinations) || destinations.length > 50 ||
      !Array.isArray(reviewSubjects) || reviewSubjects.length > 200 || !reviewSubjects.every(subject => typeof subject === 'string' && /^[\w-]{1,128}$/.test(subject)) ||
      !Array.isArray(reviewRelationshipTypes) || reviewRelationshipTypes.length > 50 || !reviewRelationshipTypes.every(type => numericId(type?.id) && readable(type.name)) ||
      (reviewSubjects.length && !credential(write)) ||
      (destinations.length && !credential(write)) ||
      !destinations.every(target => projects.some(project => String(project.id) === String(target.projectId)) &&
        numericId(target.parentId) && numericId(target.itemTypeId) && readable(target.name)) ||
      new Set(destinations.map(target => [target.projectId, target.parentId, target.itemTypeId].join('-'))).size !== destinations.length) {
    throw new Error('Configure an HTTPS Jama tenant, read credentials, allowed projects, and optional write credentials and destinations.');
  }
  return {
    base: url.origin, read, write, reviewSubjects,
    reviewRelationshipTypes: reviewRelationshipTypes.map(type => ({ id: String(type.id), name: type.name })),
    projects: projects.map(({ id, name }) => ({ id: String(id), name })),
    destinations: destinations.map(({ projectId, parentId, itemTypeId, name }) => ({
      id: [projectId, parentId, itemTypeId].join('-'), projectId: String(projectId), parentId: String(parentId), itemTypeId: String(itemTypeId), name,
    })),
  };
}

export class Jama {
  #relationshipTypes;
  #tokens = new Map();
  constructor(config) { this.config = config; }

  async token(role, signal) {
    const previous = this.#tokens.get(role);
    if (previous?.expires > Date.now()) return previous.value;
    const creds = this.config[role];
    const response = await fetch(this.config.base + '/rest/oauth/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(10_000)]),
      headers: { Authorization: 'Basic ' + Buffer.from(creds.clientId + ':' + creds.clientSecret).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: 'grant_type=client_credentials',
    });
    if (!response.ok) { await response.body?.cancel(); throw new KnowledgeError('Jama authorization failed. Check the configured credentials.', 503); }
    const { access_token: value, expires_in: seconds } = await response.json();
    if (!readable(value)) throw new KnowledgeError('Jama did not issue an access token.', 503);
    this.#tokens.set(role, { value, expires: Date.now() + Math.max(0, (Number(seconds) || 300) - 30) * 1000 });
    return value;
  }

  async request(path, { params, payload, signal, method = payload ? 'POST' : 'GET' } = {}) {
    if (!this.config) throw new KnowledgeError('Jama is not configured.', 503);
    const role = payload ? 'write' : 'read';
    let token;
    try { token = await this.token(role, signal); }
    catch (error) { throw new KnowledgeError(error instanceof KnowledgeError ? error.message : 'Could not authorize with Jama.', 503); }
    try {
      const query = params ? '?' + new URLSearchParams(params) : '';
      const response = await fetch(this.config.base + '/rest/v1' + path + query, {
        method, redirect: 'error', signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(12_000)]),
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json', ...(payload && { 'Content-Type': method === 'PATCH' ? 'application/json-patch+json' : 'application/json' }) },
        ...(payload && { body: JSON.stringify(payload) }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) this.#tokens.delete(role);
        if (payload && [400, 422].includes(response.status)) throw new KnowledgeError('Jama rejected the item. Check its parent, item type, and required fields.', 400);
        if ([401, 403, 404, 429].includes(response.status)) throw new KnowledgeError('Jama denied or could not locate this resource. Check access or try again shortly.', response.status);
        throw new KnowledgeError('Jama could not complete the request.', 502);
      }
      if (response.status === 204) return {};
      let size = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > 2_000_000) throw new KnowledgeError('Jama returned too much data.', 502);
        chunks.push(chunk);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
      if (error instanceof KnowledgeError) throw error;
      throw new KnowledgeError('Could not confirm the Jama response.', 502);
    }
  }

  allowed(projectId) { return this.config?.projects.some(project => project.id === String(projectId)); }
  url(id) { return this.config.base + '/perspective.req#/items/' + id; }

  view(row) {
    return {
      id: String(row.id), projectId: String(row.project), key: row.documentKey || row.fields?.documentKey || String(row.id),
      name: plain(row.fields?.name) || 'Untitled item', description: plain(row.fields?.description).slice(0, 12_000),
      url: this.url(row.id),
    };
  }

  async item(id, signal) {
    if (!numericId(id)) throw new KnowledgeError('Choose a Jama item.', 400);
    const { data } = await this.request('/abstractitems/' + id, { signal });
    if (!data || String(data.id) !== String(id) || !this.allowed(data.project)) throw new KnowledgeError('Jama item not found.', 404);
    return data;
  }

  async search(project, query, offset, limit = 25, signal) {
    if (!this.allowed(project)) throw new KnowledgeError('Choose an available Jama project.', 403);
    const lookup = /^[A-Za-z][\w-]*-\d+$/.test(query) ? { documentKey: query } : { contains: query };
    const { data, meta } = await this.request('/abstractitems', { signal, params: { project, ...lookup, startAt: offset, maxResults: limit } });
    const items = (data ?? []).slice(0, limit).filter(row => String(row.project) === project && numericId(row.id)).map(row => this.view(row));
    const next = offset + (data?.length ?? 0);
    return { items, next: next > offset && next < Number(meta?.pageInfo?.totalResults) ? next : null };
  }

  async trace(id, direction, offset, signal) {
    await this.item(id, signal);
    const field = direction === 'upstream' ? 'fromItem' : 'toItem';
    const { data, meta } = await this.request('/items/' + id + '/' + direction + 'relationships', { signal, params: { startAt: offset, maxResults: 10 } });
    if (data?.length && !this.#relationshipTypes) {
      try {
        const types = await this.request('/relationshiptypes', { signal, params: { maxResults: 50 } });
        this.#relationshipTypes = new Map((types.data ?? []).map(type => [String(type.id), plain(type.name)]));
      } catch (error) {
        if (![401, 403, 404].includes(error.status)) throw error;
        this.#relationshipTypes = new Map();
      }
    }
    const relationships = await Promise.all((data ?? []).slice(0, 10).map(async row => {
      if (!numericId(row[field])) return null;
      try {
        const related = this.view(await this.item(String(row[field]), signal));
        return { id: String(row.id), related, suspect: row.suspect === true, type: this.#relationshipTypes.get(String(row.relationshipType)) ?? '' };
      } catch (error) { if ([403, 404].includes(error.status)) return null; throw error; }
    }));
    const next = offset + (data?.length ?? 0);
    return { relationships: relationships.filter(Boolean), next: next > offset && next < Number(meta?.pageInfo?.totalResults) ? next : null };
  }

  async target(id) {
    const target = this.config?.destinations.find(item => item.id === id);
    if (!target) throw new KnowledgeError('Choose an approved Jama destination.', 403);
    const parent = await this.item(target.parentId);
    if (String(parent.project) !== target.projectId) throw new KnowledgeError('The Jama parent has moved to another project.', 409);
    return { ...target, parentName: this.view(parent).name };
  }

  async create(target, entry) {
    const { meta } = await this.request('/items', { payload: {
      itemType: Number(target.itemTypeId), location: { parent: { item: Number(target.parentId) } },
      fields: { name: entry.title, description: entry.paragraphs.map(text => '<p>' + escape(text).replace(/\n/g, '<br>') + '</p>').join('') +
        '<p><a href="' + escape(entry.link) + '">Open source in Agrippa</a></p>' },
    } });
    if (!numericId(meta?.id)) throw new KnowledgeError('Jama did not confirm the created item ID.', 502);
    return { key: String(meta.id), url: this.url(meta.id) };
  }
}
