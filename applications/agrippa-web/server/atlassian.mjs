import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JiraReadError } from './jira-search.mjs';

export const atlassianPath = '/api/agent/atlassian';
const callbackPath = atlassianPath + '/callback';
const scopes = ['read:content-details:confluence', 'read:page:confluence', 'read:jira-work'];
const writeScope = 'write:jira-work';
const auth = 'https://auth.atlassian.com';
const api = 'https://api.atlassian.com';
const selectionMs = 10 * 60_000;
const nonce = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const noncePattern = /^[A-Za-z0-9_-]{43}$/;

export class AtlassianError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function atlassianConfig(env, hostedOrigin) {
  let secret;
  try { if (env.ATLASSIAN_OAUTH_SECRET_JSON) secret = JSON.parse(env.ATLASSIAN_OAUTH_SECRET_JSON); }
  catch { throw new Error('The Atlassian OAuth secret must contain valid JSON.'); }
  const clientId = (secret?.clientId ?? env.ATLASSIAN_CLIENT_ID)?.trim();
  const clientSecret = (secret?.clientSecret ?? env.ATLASSIAN_CLIENT_SECRET)?.trim();
  const callback = hostedOrigin && (secret || clientId || clientSecret)
    ? hostedOrigin + callbackPath : env.ATLASSIAN_CALLBACK_URL?.trim();
  if (!clientId && !clientSecret && !callback) return null;
  let url;
  try { url = new URL(callback); } catch { throw new Error('Configure an Atlassian OAuth callback URL.'); }
  const validOrigin = hostedOrigin ? url.origin === hostedOrigin
    : url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if (!clientId || !clientSecret || !validOrigin ||
      url.pathname !== callbackPath || url.username || url.password || url.search || url.hash) {
    throw new Error('Configure Atlassian client credentials and an OAuth callback at ' + callbackPath);
  }
  return { clientId, clientSecret, callback: url.href, origin: url.origin, jiraWrites: !!hostedOrigin || env.ATLASSIAN_JIRA_WRITES === '1' };
}

export function localBrowserOwner(request, response, issueCookie = false, purpose = 'atlassian') {
  const host = request.headers.host ?? '';
  const cookie = `agrippa-${purpose}-` + digest(host).slice(0, 12);
  const found = (request.headers.cookie ?? '').split(';').map(value => value.trim())
    .find(value => value.startsWith(cookie + '='))?.slice(cookie.length + 1);
  if (noncePattern.test(found ?? '')) return digest(found);
  if (!issueCookie) return null;
  const secret = nonce();
  response.setHeader('Set-Cookie', `${cookie}=${secret}; Path=/api/agent; HttpOnly; SameSite=Lax; Max-Age=2592000`);
  return digest(secret);
}

export async function atlassianJson(url, { accessToken, payload, signal, maxBytes = 768_000 } = {}) {
  const deadline = AbortSignal.timeout(12_000);
  const headers = { Accept: 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (payload) headers['Content-Type'] = 'application/json';
  try {
    const response = await fetch(url, {
      method: payload ? 'POST' : 'GET', headers, redirect: 'error',
      ...(payload && { body: JSON.stringify(payload) }),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (payload && [400, 422].includes(response.status)) {
        throw new AtlassianError('Atlassian rejected the request. Check the Jira project’s required fields and issue types.', 400);
      }
      if (response.status === 401) throw new AtlassianError('Atlassian authorization expired. Reconnect Atlassian in Knowledge.', 401);
      if (response.status === 403 || response.status === 404) throw new AtlassianError('The requested resource is unavailable to the connected Atlassian account.', response.status);
      if (response.status === 429) throw new AtlassianError('Atlassian is rate limiting requests. Try again shortly.', 429);
      throw new AtlassianError('Atlassian could not complete the request.', 502);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new AtlassianError('Atlassian returned more data than Agrippa can read in one request.', 502);
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error instanceof AtlassianError) throw error;
    if (signal?.aborted) throw new AtlassianError('The Atlassian request was stopped.', 409);
    if (deadline.aborted) throw new AtlassianError('Atlassian did not respond in time.', 504);
    throw new AtlassianError('Could not read the Atlassian response.', 502);
  }
}

function normalizeSites(resources) {
  if (!Array.isArray(resources)) throw new AtlassianError('Atlassian did not return a site list.', 502);
  const sites = new Map();
  for (const item of resources.slice(0, 100)) {
    const id = item?.id;
    if (typeof id !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(id) || !Array.isArray(item.scopes)) continue;
    let url;
    try { url = new URL(item.url); } catch { continue; }
    if (url.protocol !== 'https:' || !/^[a-z0-9][a-z0-9-]*\.atlassian\.net$/.test(url.hostname) || url.username || url.password || url.port ||
        url.pathname !== '/' || url.search || url.hash) continue;
    const existing = sites.get(id);
    if (existing && existing.url !== url.origin) continue;
    const products = [...new Set([...(existing?.scopes ?? []), ...item.scopes.filter(scope => (scopes.includes(scope) || scope === writeScope))])];
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 120) : '';
    sites.set(id, { id, url: url.origin, name: name || url.hostname, scopes: products });
  }
  return [...sites.values()].filter(site => site.scopes.includes(scopes[2]) ||
    (site.scopes.includes(scopes[0]) && site.scopes.includes(scopes[1])));
}

export class AtlassianConnections {
  #flows = new Map();
  #grants = new Map();

  #refreshing = new Map();

  constructor(config, storage) {
    this.config = config;
    this.storage = storage;
  }

  grant(owner) {
    if (!owner || !this.config) return null;
    if (this.#grants.has(owner)) return this.#grants.get(owner);
    if (!this.storage) return null;
    try {
      const grant = JSON.parse(readFileSync(join(this.storage, owner + '.json'), 'utf8'));
      if (grant.connectionId) this.#grants.set(owner, grant);
      else this.save(owner, Object.assign(grant, { connectionId: randomUUID() }));
      return grant;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  save(owner, grant) {
    if (this.storage) {
      mkdirSync(this.storage, { recursive: true, mode: 0o700 });
      const path = join(this.storage, owner + '.json');
      if (grant) {
        writeFileSync(path + '.new', JSON.stringify(grant), { mode: 0o600 });
        renameSync(path + '.new', path);
      } else rmSync(path, { force: true });
    }
    if (grant) this.#grants.set(owner, grant);
    else this.#grants.delete(owner);
  }

  async authorized(owner, required, siteId) {
    let grant = this.grant(owner);
    if (!grant || (siteId && grant.site.id !== siteId)) throw new AtlassianError('Connect the original Atlassian site in Knowledge.', 401);
    if (required.some(scope => !grant.site.scopes.includes(scope))) throw new AtlassianError('The selected Atlassian grant lacks access to this source.', 403);
    if (grant.expires > Date.now()) return grant;
    if (!grant.refreshToken) throw new AtlassianError('The Atlassian connection expired. Reconnect in Knowledge.', 401);
    if (!this.#refreshing.has(owner)) {
      const previous = grant;
      const pending = (async () => {
        const result = await atlassianJson(auth + '/oauth/token', { payload: {
          grant_type: 'refresh_token', client_id: this.config.clientId, client_secret: this.config.clientSecret,
          refresh_token: previous.refreshToken,
        } });
        if (this.grant(owner) !== previous) throw new AtlassianError('The Atlassian connection changed.', 409);
        if (!result?.access_token || !Number.isFinite(result.expires_in)) throw new AtlassianError('Reconnect Atlassian in Knowledge.', 401);
        const updated = { ...previous, accessToken: result.access_token, refreshToken: result.refresh_token || previous.refreshToken,
          expires: Date.now() + result.expires_in * 1000 };
        this.save(owner, updated);
        return updated;
      })().catch(error => {
        if ([400, 401].includes(error.status) && this.grant(owner) === previous) {
          this.save(owner, { ...previous, refreshToken: undefined });
          throw new AtlassianError('The Atlassian connection expired. Reconnect in Knowledge.', 401);
        }
        throw error;
      }).finally(() => this.#refreshing.delete(owner));
      this.#refreshing.set(owner, pending);
    }
    return this.#refreshing.get(owner);
  }

  async jiraConnection(owner, { write = false, siteId } = {}) {
    const required = write ? [scopes[2], writeScope] : [scopes[2]];
    const authorize = async id => {
      try { return await this.authorized(owner, required, id); }
      catch (error) {
        if (error instanceof AtlassianError) throw new JiraReadError(error.message, error.status);
        throw error;
      }
    };
    const { site, connectionId } = await authorize(siteId);
    return {
      base: site.url, siteId: site.id, connectionId,
      request: async (url, options) => {
        const target = new URL(url);
        const allowedMethod = options.method === undefined || options.method === 'GET' ||
          (options.method === 'POST' && target.pathname === '/rest/api/3/search/jql') ||
          (write && options.method === 'POST' && /^\/rest\/api\/3\/issue\/[A-Z][A-Z0-9_]*-\d+\/(?:comment|transitions)$/.test(target.pathname)) ||
          (write && options.method === 'PUT' && /^\/rest\/api\/3\/issue\/[A-Z][A-Z0-9_]*-\d+$/.test(target.pathname));
        if (target.origin !== site.url || !target.pathname.startsWith('/rest/api/3/') || !allowedMethod) {
          throw new JiraReadError('Jira operation is unavailable.', 403);
        }
        const current = await authorize(site.id);
        if (current.connectionId !== connectionId) throw new JiraReadError('The Jira connection changed. Please retry.', 409);
        options.signal?.throwIfAborted();
        const headers = new Headers(options.headers);
        headers.set('Authorization', 'Bearer ' + current.accessToken);
        const response = await fetch(`${api}/ex/jira/${site.id}${target.pathname}${target.search}`, { ...options, headers, redirect: 'error' });
        if (this.grant(owner)?.connectionId !== connectionId) {
          await response.body?.cancel();
          throw new JiraReadError('The Jira connection changed. Please retry.', 409);
        }
        return response;
      },
    };
  }

  async jira(owner, path, { fields, siteId } = {}) {
    const grant = await this.authorized(owner, [scopes[2], writeScope], siteId);
    const data = await atlassianJson(`${api}/ex/jira/${grant.site.id}${path}`, {
      accessToken: grant.accessToken, ...(fields && { payload: { fields } }),
    });
    return { data, site: grant.site };
  }

  callback(request, url) {
    return this.config && request.method === 'GET' && url.pathname === callbackPath && url.origin === this.config.origin;
  }

  status(owner) {
    if (!this.config) return { state: 'unconfigured' };
    const flow = this.#flows.get(owner);
    const grant = this.grant(owner);
    if (flow?.sites && flow.expires > Date.now()) return { state: 'select-site', sites: flow.sites.map(({ id, url, name }) => ({ id, url, name })) };
    if (!grant) return { state: 'disconnected' };
    const { id, name, url } = grant.site;
    return { state: (grant.expires > Date.now() || grant.refreshToken) ? 'connected' : 'expired', site: { id, name, url }, ...(this.config.jiraWrites && { jiraRead: grant.site.scopes.includes(scopes[2]),
      jiraWrite: grant.site.scopes.includes(writeScope) && grant.site.scopes.includes(scopes[2]) }) };
  }

  connect(owner) {
    for (const [id, flow] of this.#flows) if (flow.expires <= Date.now()) this.#flows.delete(id);
    if (this.#flows.size >= 64 && !this.#flows.has(owner)) throw new AtlassianError('Too many pending Atlassian connections.', 429);
    const state = nonce();
    this.#flows.set(owner, { state, expires: Date.now() + selectionMs });
    const url = new URL(auth + '/authorize');
    url.search = new URLSearchParams({
      audience: 'api.atlassian.com', client_id: this.config.clientId, scope: (this.config.jiraWrites ? [...scopes, writeScope, 'offline_access'] : scopes).join(' '),
      redirect_uri: this.config.callback, state, response_type: 'code', prompt: 'consent',
    }).toString();
    return { authorizationUrl: url.href };
  }

  async finish(owner, params) {
    const flow = this.#flows.get(owner);
    const state = params.get('state');
    if (!flow || !flow.state || flow.state !== state || flow.expires <= Date.now()) return 'invalid';
    // Claim once before exchanging the code. A disconnect or a new consent attempt can supersede this flow.
    delete flow.state;
    try {
      const code = params.get('code');
      if (params.has('error') || !code || code.length > 4096) return 'denied';
      const payload = await atlassianJson(auth + '/oauth/token', { payload: {
        grant_type: 'authorization_code', client_id: this.config.clientId, client_secret: this.config.clientSecret,
        code, redirect_uri: this.config.callback,
      } });
      if (typeof payload?.access_token !== 'string' || !payload.access_token ||
          !Number.isFinite(payload.expires_in) || payload.expires_in <= 0) return 'failed';
      const expires = Date.now() + Math.min(payload.expires_in, 86400) * 1000;
      const sites = normalizeSites(await atlassianJson(api + '/oauth/token/accessible-resources', { accessToken: payload.access_token }));
      if (this.#flows.get(owner) !== flow || flow.expires <= Date.now()) return 'invalid';
      if (!sites.length) return 'no-site';
      Object.assign(flow, { sites, accessToken: payload.access_token, expires: Math.min(flow.expires, expires), tokenExpires: expires, refreshToken: payload.refresh_token });
      return 'select-site';
    } catch { return 'failed'; }
    finally { if (this.#flows.get(owner) === flow && !flow.sites) this.#flows.delete(owner); }
  }

  select(owner, siteId) {
    const flow = this.#flows.get(owner);
    const site = flow?.sites?.find(item => item.id === siteId);
    if (!site || flow.expires <= Date.now()) throw new AtlassianError('Choose a site from the current Atlassian connection.', 400);
    this.#flows.delete(owner);
    this.save(owner, { site, connectionId: randomUUID(), accessToken: flow.accessToken, expires: flow.tokenExpires, refreshToken: flow.refreshToken });
    return this.status(owner);
  }

  async read(owner, service, path, signal) {
    const required = service === 'confluence' ? scopes.slice(0, 2) : [scopes[2]];
    const grant = await this.authorized(owner, required);
    signal?.throwIfAborted();
    const data = await atlassianJson(`${api}/ex/${service}/${grant.site.id}${path}`, { accessToken: grant.accessToken, signal });
    if (this.#grants.get(owner) !== grant || grant.expires <= Date.now()) throw new AtlassianError('The Atlassian connection changed. Retry with the current connection.', 409);
    return { data, site: grant.site };
  }

  async route(request, response, url, { owner, body, json }) {
    const path = url.pathname;
    if (path !== atlassianPath && !path.startsWith(atlassianPath + '/')) return false;
    if (this.callback(request, url)) {
      const result = await this.finish(owner, url.searchParams);
      response.writeHead(303, { Location: '/knowledge?atlassian=' + result, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      response.end();
      return true;
    }
    try {
      if (path === atlassianPath && request.method === 'GET') {
        json(response, 200, this.status(owner));
        return true;
      }
      if (!this.config || !owner) throw new AtlassianError('Atlassian OAuth is not configured on this gateway.', 503);
      if (url.origin !== this.config.origin) throw new AtlassianError('Open Agrippa at the configured Atlassian callback origin.', 400);
      if (request.method !== 'POST') throw new AtlassianError('Unknown Atlassian endpoint.', 404);
      const data = await body(request, 4096);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new AtlassianError('Expected a JSON connection request.', 400);
      if (path === atlassianPath + '/connect') json(response, 200, this.connect(owner));
      else if (path === atlassianPath + '/select-site') json(response, 200, this.select(owner, data.siteId));
      else if (path === atlassianPath + '/disconnect') {
        this.#flows.delete(owner);
        this.save(owner, null);
        json(response, 200, this.status(owner));
      } else throw new AtlassianError('Unknown Atlassian endpoint.', 404);
    } catch (error) {
      json(response, error instanceof AtlassianError ? error.status : 502, { error: error instanceof AtlassianError ? error.message : 'Could not update the Atlassian connection.' });
    }
    return true;
  }
}
