import { ownerId } from './hosted.mjs';

const namePattern = /^[A-Za-z0-9_-]+$/;
const subjectPattern = /^[A-Za-z0-9_-]{1,128}$/;

// The gateway-only broker owns the credentials. AgentCore receives tool schemas
// and results over app-server and never receives remote MCP configuration.
export function hostedMcpConfig(raw, issuer, allowLoopback = false) {
  if (!raw) return [];
  const invalid = () => new Error('Configure hosted MCP with HTTPS server URLs, approved read-only tool names, and Cognito subjects.');
  let entries;
  try { entries = JSON.parse(raw); } catch { throw invalid(); }
  if (!Array.isArray(entries) || entries.length > 12) throw invalid();
  const seen = new Set();
  return entries.map(entry => {
    const { name, url, tools, subjects, token } = entry ?? {};
    let endpoint;
    try { endpoint = new URL(url); } catch { throw invalid(); }
    if (typeof name !== 'string' || name.length > 20 || !/^[A-Za-z0-9-]+$/.test(name) || seen.has(name) ||
        (endpoint.protocol !== 'https:' && !(allowLoopback && endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) ||
        endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        !Array.isArray(tools) || !tools.length || tools.length > 30 || tools.some(tool =>
          typeof tool !== 'string' || tool.length > 39 || !namePattern.test(tool)) ||
        !Array.isArray(subjects) || !subjects.length || subjects.length > 200 || subjects.some(subject => typeof subject !== 'string' || !subjectPattern.test(subject)) ||
        (token !== undefined && (typeof token !== 'string' || !token || /[^\x21-\x7e]/.test(token)))) throw invalid();
    seen.add(name);
    return {
      name, tools: new Set(tools), owners: new Set(subjects.map(subject => ownerId(issuer, subject))),
      config: { url: endpoint.href, enabled_tools: [...new Set(tools)], startup_timeout_sec: 5, tool_timeout_sec: 15,
        ...(token && { http_headers: { Authorization: 'Bearer ' + token } }) },
    };
  });
}

export async function hostedMcpTools(entries, owner, ensureBroker, startThread) {
  const permitted = new Map(entries.filter(entry => entry.owners.has(owner)).map(entry => [entry.name, entry]));
  if (!permitted.size) return [];
  let broker;
  let listings = [];
  try {
    broker = await ensureBroker(entries);
    let cursor;
    do {
      const page = await broker.request('mcpServerStatus/list', { cursor, limit: 100 });
      listings.push(...(page.data ?? []));
      cursor = page.nextCursor;
    } while (cursor && listings.length < 100);
  } catch {
    console.error('Could not list hosted MCP tools.');
    return [];
  }
  return listings.flatMap(server => {
    const entry = permitted.get(server.name);
    if (!entry) return [];
    return Object.entries(server.tools ?? {}).flatMap(([tool, info]) => {
      if (!entry.tools.has(tool) || info?.inputSchema?.type !== 'object') return [];
      return [{
        spec: { name: `mcp_${entry.name}_${tool}`, description: String(info.description || tool).slice(0, 1000), inputSchema: info.inputSchema },
        async invoke(args, run) {
          run.abort.signal.throwIfAborted();
          let threadId;
          try {
            if (JSON.stringify(args ?? {}).length > 16_000) throw new Error('Arguments exceed the input limit.');
            threadId = await startThread(broker);
            run.abort.signal.throwIfAborted();
            const result = await broker.request('mcpServer/tool/call', { threadId, server: entry.name, tool, arguments: args ?? {} });
            run.abort.signal.throwIfAborted();
            if (result.isError) throw new Error('Remote tool error.');
            const text = (result.content ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n');
            return { text: (text || JSON.stringify(result.structuredContent ?? {})).slice(0, 16000) };
          } catch {
            run.abort.signal.throwIfAborted();
            throw new Error(`The ${entry.name} tool could not complete the request. Check its connection and access.`);
          } finally {
            if (threadId) void broker.request('thread/unsubscribe', { threadId }).catch(() => {});
          }
        },
      }];
    });
  });
}
