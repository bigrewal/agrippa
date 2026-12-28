import { parseFragment } from 'parse5';

const pageId = /^\d{1,20}$/;
const spaceKey = /^[~A-Za-z0-9_-]{1,100}$/;
const block = /^(?:p|div|br|li|tr|td|pre|h[1-6])$/;
const skipped = new Set(['script', 'style', 'iframe', 'template']);

export const confluenceTools = [
  { name: 'confluence_search', description: 'Search the connected user’s Confluence pages by text and optional space. Results include citeable page links. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['query'], properties: {
      query: { type: 'string', maxLength: 300 }, spaceKey: { type: 'string', maxLength: 100 }, limit: { type: 'integer', minimum: 1, maximum: 8 },
    } } },
  { name: 'confluence_get_page', description: 'Read a Confluence page by its numeric page ID when the connected user has permission. Use the returned citation URL. Read-only.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['pageId'], properties: {
      pageId: { type: 'string', pattern: '^\\d{1,20}$' },
    } } },
];

function plainText(html, limit) {
  if (typeof html !== 'string') return '';
  const stack = [parseFragment(html.slice(0, 512_000))];
  const chunks = [];
  let size = 0;
  while (stack.length && size < limit * 2) {
    const node = stack.pop();
    if (node === '\n') { chunks.push(node); continue; }
    if (skipped.has(node.tagName)) continue;
    if (node.nodeName === '#text') {
      chunks.push(node.value);
      size += node.value.length;
    }
    if (block.test(node.tagName)) {
      chunks.push('\n');
      stack.push('\n');
    }
    for (let i = (node.childNodes?.length ?? 0) - 1; i >= 0; i--) stack.push(node.childNodes[i]);
  }
  return chunks.join('').replace(/[^\S\n]+/g, ' ').replace(/ *\n+ */g, '\n').trim().slice(0, limit);
}

function citation(site, id, webUi) {
  if (typeof webUi === 'string' && /^\/(?:wiki\/)?spaces\//.test(webUi)) {
    const url = new URL(webUi.startsWith('/wiki/') ? webUi : '/wiki' + webUi, site.url);
    if (url.origin === site.url && /^\/wiki\/spaces\/[^/]+\/pages\//.test(url.pathname)) return url.href;
  }
  return `${site.url}/wiki/pages/viewpage.action?pageId=${id}`;
}

function literal(value) {
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
}

function summary(id, title, site, webUi) {
  return { pageId: id, title: typeof title === 'string' ? title.slice(0, 250) : `Page ${id}`, url: citation(site, id, webUi) };
}

export async function queryConfluence(connections, owner, tool, args, signal) {
  if (tool === 'confluence_search') {
    const query = typeof args?.query === 'string' ? args.query.trim().replace(/\s+/g, ' ') : '';
    const space = args?.spaceKey;
    const limit = args?.limit ?? 5;
    if (!query || query.length > 300 || (space !== undefined && (typeof space !== 'string' || !spaceKey.test(space))) ||
        !Number.isInteger(limit) || limit < 1 || limit > 8) throw new Error('Enter Confluence search text and valid filters.');
    const cql = `type = page AND text ~ ${literal(query)}${space ? ' AND space = ' + literal(space) : ''}`;
    const params = new URLSearchParams({ cql, limit: String(limit) });
    const { data, site } = await connections.read(owner, 'confluence', '/wiki/rest/api/search?' + params, signal);
    if (!Array.isArray(data?.results)) throw new Error('Confluence returned an invalid search result.');
    const pages = data.results.slice(0, limit).flatMap(row => {
      const id = row?.content?.id;
      return typeof id === 'string' && pageId.test(id) && row.content.type === 'page'
        ? [{ ...summary(id, row.content.title ?? row.title, site, row.content._links?.webui ?? row.url), excerpt: plainText(row.excerpt, 500) }] : [];
    });
    return { pages, hasMore: !!data._links?.next };
  }

  const id = args?.pageId;
  if (typeof id !== 'string' || !pageId.test(id)) throw new Error('Enter a numeric Confluence page ID.');
  const path = '/wiki/api/v2/pages/' + id + '?body-format=storage';
  const { data, site } = await connections.read(owner, 'confluence', path, signal);
  if (data?.id !== id || data.type !== 'page' || data.status !== 'current') throw new Error('Confluence returned no current page for that ID.');
  const html = data.body?.storage?.value;
  if (typeof html !== 'string') throw new Error('Confluence returned no readable content for this page.');
  const content = plainText(html, 12_001);
  return { ...summary(id, data.title, site, data._links?.webui), text: content.slice(0, 12_000), truncated: content.length > 12_000 || html.length > 512_000,
    ...(Number.isSafeInteger(data.version?.number) && { version: data.version.number }) };
}
