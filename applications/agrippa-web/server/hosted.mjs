import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { AlbJwtVerifier } from 'aws-jwt-verify';

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const workspacePaths = new Set(['/', '/knowledge', '/planning', '/tickets', '/changes']);
const publicPages = new Set(['/login', '/signed-out']);
const isAsset = path => /^\/assets\/[A-Za-z0-9_.-]+$/.test(path);
const isRead = method => method === 'GET' || method === 'HEAD';

function redirect(response, location) {
  response.writeHead(303, { Location: location, 'Cache-Control': 'no-store' }).end();
}

function signInDestination(hosted, value) {
  if (!value?.startsWith('/') || value.startsWith('//') || value.length > 2048 || /[\\\u0000-\u001f\u007f]/.test(value)) return '/';
  const url = new URL(value, hosted.publicUrl);
  return url.origin === hosted.publicUrl.origin && workspacePaths.has(url.pathname) ? url.pathname + url.search + url.hash : '/';
}

function authUnavailable(response, status, message) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ error: message }));
}

function validOrigin(input, protocol) {
  const url = new URL(input);
  if (url.protocol !== protocol || url.port || url.username || url.password || url.origin !== input) {
    throw new Error('Hosted Agrippa requires a canonical HTTPS origin.');
  }
  return url;
}

export function createHosted(env) {
  if (!env.AGRIPPA_RUNTIME || env.AGRIPPA_RUNTIME === 'local') return null;
  if (env.AGRIPPA_RUNTIME !== 'aws-dev') throw new Error('Choose the local or aws-dev runtime.');
  const publicUrl = validOrigin(env.AGRIPPA_PUBLIC_ORIGIN, 'https:');
  const cognitoDomain = validOrigin(env.AGRIPPA_COGNITO_DOMAIN, 'https:');
  const issuer = env.AGRIPPA_COGNITO_ISSUER;
  const albArn = env.AGRIPPA_ALB_ARN;
  const clientId = env.AGRIPPA_COGNITO_CLIENT_ID;
  if (!/^https:\/\/cognito-idp\.[a-z0-9-]+\.amazonaws\.com\/[a-z0-9_-]+$/i.test(issuer ?? '') ||
      !/^arn:aws:elasticloadbalancing:[a-z0-9-]+:\d{12}:loadbalancer\/app\//.test(albArn ?? '') ||
      !/^[a-z0-9]{1,128}$/i.test(clientId ?? '') || !env.AGRIPPA_DATA_DIR ||
      env.AGRIPPA_MODEL_PROVIDER !== 'bedrock' || (env.AGRIPPA_MODEL_PROVIDERS && env.AGRIPPA_MODEL_PROVIDERS !== 'bedrock') ||
      !env.AWS_REGION || !env.AGRIPPA_MODEL) {
    throw new Error('Hosted Agrippa requires its ALB, Cognito client, persistent data directory and Bedrock configuration.');
  }
  // ALB signs the issuer and expiry in the JOSE header; its sub is in the payload.
  const verifier = AlbJwtVerifier.create({ issuer: null, albArn, clientId });
  const logoutUrl = new URL('/logout', cognitoDomain);
  logoutUrl.search = new URLSearchParams({ client_id: clientId, logout_uri: publicUrl.origin + '/signed-out' });
  return { publicUrl, verifier, issuer, logoutUrl, staticDir: resolve(env.AGRIPPA_STATIC_DIR || 'dist') };
}

export function ownerId(issuer, sub) {
  return createHash('sha256').update(issuer + '\0' + sub).digest('hex');
}

export function hostedRepositoryAccess(hosted, worker, env) {
  const repository = env.AGRIPPA_CODESENSE_REPOSITORY?.trim().toLowerCase();
  if (!worker || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '') ||
      repository !== worker.name.toLowerCase() || !env.CODESENSE_REPO_NAME?.trim()) {
    throw new Error('Hosted CodeSense requires an explicit index and an AgentCore worker for AGRIPPA_CODESENSE_REPOSITORY.');
  }
  const subjects = (env.AGRIPPA_CODESENSE_ALLOWED_SUBJECTS ?? '').split(',').map(value => value.trim());
  if (subjects.length > 200 || subjects.some(value => !/^[A-Za-z0-9_-]{1,128}$/.test(value))) {
    throw new Error('Set AGRIPPA_CODESENSE_ALLOWED_SUBJECTS to the Cognito subjects allowed to read the repository.');
  }
  const owners = new Set(subjects.map(sub => ownerId(hosted.issuer, sub)));
  return { repository, allows: (owner, repo) => owners.has(owner) && repo?.toLowerCase() === repository };
}

function hostedRequest(hosted, request, response) {
  const method = request.method;
  if (request.headers.host !== hosted.publicUrl.host || !request.url?.startsWith('/') || request.url.startsWith('//')) {
    authUnavailable(response, 403, 'Use the configured Agrippa HTTPS hostname.');
    return null;
  }
  let url;
  try { url = new URL(request.url, hosted.publicUrl); }
  catch { authUnavailable(response, 400, 'Invalid request URL.'); return null; }
  if (url.origin !== hosted.publicUrl.origin ||
      (request.headers.origin && request.headers.origin !== hosted.publicUrl.origin) ||
      (!isRead(method) && request.headers.origin !== hosted.publicUrl.origin) ||
      (url.pathname.startsWith('/api/') && request.headers['sec-fetch-site'] === 'cross-site' &&
        !(method === 'GET' && url.pathname === '/api/agent/atlassian/callback'))) {
    authUnavailable(response, 403, 'Agrippa accepts same-origin API requests.');
    return null;
  }
  return url;
}

async function verifiedIdentity(hosted, jwt) {
  try {
    if (typeof jwt !== 'string' || jwt.length > 16_384) throw new Error('Missing identity.');
    const header = JSON.parse(Buffer.from(jwt.split('.')[0], 'base64url').toString('utf8'));
    if (header.alg !== 'ES256' || header.iss !== hosted.issuer ||
        !Number.isSafeInteger(Number(header.exp)) || Number(header.exp) <= Date.now() / 1000) {
      throw new Error('Unexpected or expired ALB identity.');
    }
    // Do not consume any identity claims until the signature and ALB/app client are verified.
    const { sub, name, email } = await hosted.verifier.verify(jwt);
    if (typeof sub !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(sub)) throw new Error('Invalid identity.');
    const accountLabel = (typeof name === 'string' && name.trim().slice(0, 120))
      || (typeof email === 'string' && email.trim().slice(0, 254)) || undefined;
    return { owner: ownerId(hosted.issuer, sub), accountLabel };
  } catch { return null; }
}

export async function hostedIdentity(hosted, request, response) {
  const url = hostedRequest(hosted, request, response);
  if (!url) return null;
  const { method } = request;
  const { pathname } = url;
  if (isRead(method) && (publicPages.has(pathname) || isAsset(pathname))) {
    await serveHostedAsset(hosted, method, pathname, response);
    return null;
  }
  const identity = await verifiedIdentity(hosted, request.headers['x-amzn-oidc-data']);
  if (method === 'GET' && pathname === '/auth/sign-in') {
    const next = signInDestination(hosted, url.searchParams.get('next'));
    redirect(response, identity ? next : '/login?' + new URLSearchParams({ error: 'sign-in', next }));
    return null;
  }
  if (!identity) {
    if (isRead(method) && !pathname.startsWith('/api/')) {
      const next = signInDestination(hosted, pathname + url.search);
      redirect(response, next === '/' ? '/login' : '/login?' + new URLSearchParams({ next }));
    } else {
      authUnavailable(response, 401, 'Sign in to Agrippa and reload this page.');
    }
    return null;
  }
  return { ...identity, url };
}

export function hostedRoute(method, path, atlassianEnabled = false, codingEnabled = false, publishEnabled = false) {
  if (atlassianEnabled && /^\/api\/agent\/atlassian(?:\/(callback|connect|select-site|disconnect))?$/.test(path)) {
    return method === 'GET' ? /(?:atlassian|callback)$/.test(path) : method === 'POST' && /(?:connect|select-site|disconnect)$/.test(path);
  }
  if (method === 'GET' && /^\/api\/agent\/knowledge\/(?:integrations|jira\/options|jama\/(?:search|items\/[1-9]\d{0,14}(?:\/(?:upstream|downstream))?))$/.test(path)) return true;
  const publish = /^\/api\/agent\/knowledge\/extractions\/[a-f0-9-]{36}\/publish\/(?:jama|jira)(?:\/(retry|reconcile))?$/.exec(path);
  if (publish) return method === 'POST' || (method === 'GET' && !publish[1]);

  if (method === 'GET' && ['/api/agent/status', '/api/agent/sessions', '/api/agent/jira', '/api/agent/proposals'].includes(path)) return true;
  if (path === '/api/agent/changes') return method === 'GET' || method === 'POST';
  if (method === 'POST' && /^\/api\/agent\/changes\/[a-f0-9-]{36}$/.test(path)) return true;
  if (atlassianEnabled && path === '/api/agent/jira/assigned' && method === 'GET') return true;
  if (atlassianEnabled && codingEnabled && path === '/api/agent/jira/work' && method === 'POST') return true;
  if (atlassianEnabled && /^\/api\/agent\/jira\/drafts\/[a-f0-9-]{36}\/[a-f0-9-]{36}(?:\/(create|resolve))?$/.test(path)) {
    return /\/(create|resolve)$/.test(path) ? method === 'POST' : method === 'PATCH';
  }
  if (method === 'POST' && /^\/api\/agent\/proposals\/jira\/(preview|import)$/.test(path)) return true;
  if (codingEnabled && atlassianEnabled && method === 'POST' && /^\/api\/agent\/proposals\/[a-f0-9-]{36}\/jira-amendment\/(preview|approve|retry)$/.test(path)) return true;
  if (codingEnabled && method === 'PATCH' && /^\/api\/agent\/proposals\/[a-f0-9-]{36}$/.test(path)) return true;
  if (method === 'POST' && /^\/api\/agent\/jira\/analytics\/(sprints|reports(?:\/[a-f0-9-]{36}(?:\/explain)?)?)$/.test(path)) return true;
  if (path === '/api/agent/plans') return method === 'GET' || method === 'POST';
  if (path === '/api/agent/plans/jira-search') return method === 'POST';
  if (path === '/api/agent/plans/rosters') return method === 'GET' || method === 'POST';
  if (path === '/api/agent/plans/rosters/join') return method === 'POST';
  if (/^\/api\/agent\/plans\/rosters\/[a-f0-9-]{36}(?:\/share)?$/.test(path)) return path.endsWith('/share') ? method === 'POST' : method === 'PATCH';
  const plan = /^\/api\/agent\/plans\/[a-f0-9-]{36}(?:\/(jira-preview|schedule|explain|publish))?$/.exec(path);
  if (plan) {
    if (!plan[1]) return method === 'GET' || method === 'PATCH';
    return plan[1] === 'jira-preview' ? method === 'GET' : method === 'POST';
  }
  if (path === '/api/agent/knowledge/documents' || path === '/api/agent/knowledge/extractions') return method === 'GET' || method === 'POST';
  if (path === '/api/agent/knowledge/documents/join') return method === 'POST';
  if (/^\/api\/agent\/knowledge\/documents\/[a-f0-9-]{36}\/sharing$/.test(path)) return method === 'GET' || method === 'POST';
  if (/^\/api\/agent\/knowledge\/documents\/[a-f0-9-]{36}\/figures\/\d{1,2}$/.test(path)) return method === 'GET';
  if (/^\/api\/agent\/knowledge\/documents\/[a-f0-9-]{36}\/sections\/\d{1,3}$/.test(path)) return method === 'GET';
  if (/^\/api\/agent\/knowledge\/extractions\/[a-f0-9-]{36}$/.test(path)) return method === 'GET' || method === 'PATCH';
  if (/^\/api\/agent\/knowledge\/extractions\/[a-f0-9-]{36}\/retry$/.test(path)) return method === 'POST';
  if (/^\/api\/agent\/sessions\/[a-f0-9-]{36}$/i.test(path)) return ['GET', 'PATCH', 'DELETE'].includes(method);
  if (/^\/api\/agent\/sessions\/[a-f0-9-]{36}\/settings$/i.test(path)) return method === 'PATCH';
  if (/^\/api\/agent\/sessions\/[a-f0-9-]{36}\/(turns|interrupt|steer)$/i.test(path)) return method === 'POST';
  if (codingEnabled && /^\/api\/agent\/sessions\/[a-f0-9-]{36}\/(diff|patch)$/i.test(path)) return method === 'GET';
  if (publishEnabled && /^\/api\/agent\/sessions\/[a-f0-9-]{36}\/publish$/i.test(path)) return method === 'POST';
  return false;
}

export async function serveHostedAsset(hosted, method, path, response) {
  if (!isRead(method)) return authUnavailable(response, 405, 'Method not allowed.');
  // Permit only Vite-generated assets and the routes served by the SPA.
  const asset = isAsset(path);
  if (!asset && !workspacePaths.has(path) && !publicPages.has(path)) return redirect(response, '/');
  const file = resolve(hosted.staticDir, asset ? '.' + path : 'index.html');
  try {
    const metadata = await stat(file);
    if (!metadata.isFile()) throw new Error('Missing asset.');
    response.writeHead(200, {
      'Content-Type': mime[extname(file)] || 'application/octet-stream',
      'Content-Length': metadata.size, 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + hosted.logoutUrl.origin,
      'Strict-Transport-Security': 'max-age=31536000',
      'Referrer-Policy': 'same-origin',
      'Cache-Control': asset ? 'private, max-age=86400, immutable' : 'no-store',
    });
    if (method === 'HEAD') response.end();
    else createReadStream(file).on('error', () => response.destroy()).pipe(response);
  } catch { authUnavailable(response, 404, 'Agrippa asset not found.'); }
}

export function hostedSignOut(hosted, response) {
  const names = ['AgrippaDevSession', ...Array.from({ length: 4 }, (_, index) => 'AgrippaDevSession-' + index)];
  response.writeHead(303, {
    Location: hosted.logoutUrl.href, 'Cache-Control': 'no-store',
    'Set-Cookie': names.map(name => name + '=; Max-Age=0; Path=/; Secure; HttpOnly'),
  }).end();
}
