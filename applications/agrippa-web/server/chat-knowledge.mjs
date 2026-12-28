import { getJiraIssue, searchJira, searchJiraKeywords } from './jira-search.mjs';
import { queryConfluence } from './confluence.mjs';

export const knowledgeSources = ['jira', 'confluence', 'documents'];
const stopWords = new Set('about all also and are ask based can check compare could does everything find for from have how into its jira confluence document documents me more please should spec specification tell than that the their them then there these this those ticket upload uploaded was what when where which who will with would you your'.split(' '));

export function queryTerms(prompt) {
  const terms = prompt.replaceAll(/https:\/\/[^\s<>]+/g, ' ').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}-]{2,}/gu) ?? [];
  return [...new Set(terms.filter(term => term.length <= 50 && !stopWords.has(term) && !/^\d/.test(term)))].slice(0, 12);
}

function jiraEvidence(issue) {
  return { title: issue.summary, url: issue.url, location: issue.key, text: issue.description.slice(0, 3600) };
}

function confluenceEvidence(page) {
  return { title: page.title, url: page.url, ...(page.version && { location: 'Page version ' + page.version }) };
}

export async function readChatAtlassianTool({ source, tool, args, atlassian, owner, getJira, signal, register }) {
  const cite = (items, describe) => {
    signal.throwIfAborted();
    const citations = register(items.map(item => ({ source, ...describe(item) })));
    return items.map((item, index) => ({ ...item, citationId: citations[index].id }));
  };
  if (source === 'confluence') {
    const result = await queryConfluence(atlassian, owner, tool, args, signal);
    return tool === 'confluence_search'
      ? { ...result, pages: cite(result.pages, confluenceEvidence) }
      : cite([result], confluenceEvidence)[0];
  }
  const jira = await getJira();
  const addIssueCitations = issues => cite(issues.slice(0, 6).map(issue => ({
    ...issue, description: issue.description.slice(0, 3600),
  })), issue => ({ title: issue.summary, url: issue.url, location: issue.key }));
  if (tool === 'jira_get_issue') {
    const { issue } = await getJiraIssue(jira, args, undefined, signal);
    return { issue: issue ? addIssueCitations([issue])[0] : null };
  }
  const limit = Number.isInteger(args?.limit) && args.limit >= 1 && args.limit <= 25 ? Math.min(args.limit, 6) : args?.limit ?? 6;
  const { issues, isLast, nextPageToken } = await searchJira(jira, { ...args, limit }, undefined, signal);
  return { issues: addIssueCitations(issues), isLast, nextPageToken };
}

async function fromJira(getJira, prompt, terms, signal) {
  const jira = await getJira();
  if (!jira) throw new Error('Jira is unavailable.');
  const keys = [...new Set(prompt.toUpperCase().match(/\b[A-Z][A-Z0-9_]*-\d+\b/g) ?? [])].slice(0, 3);
  if (!keys.length) {
    const found = terms.length ? await searchJiraKeywords(jira, terms.slice(0, 4), signal) : [];
    return found.map(jiraEvidence);
  }
  const results = await Promise.allSettled(keys.map(key => getJiraIssue(jira, { key }, undefined, signal)));
  const issues = results.flatMap(result => result.status === 'fulfilled' && result.value.issue ? [result.value.issue] : []);
  if (!issues.length && results.some(result => result.status === 'rejected')) throw new Error('Jira lookup failed.');
  return issues.map(jiraEvidence);
}

async function fromConfluence(atlassian, owner, prompt, terms, signal) {
  if (!owner) throw new Error('Confluence is unavailable.');
  const { site } = atlassian.status(owner);
  const ids = new Set();
  for (const match of prompt.matchAll(/https:\/\/[^\s<>]+/g)) {
    let url;
    try { url = new URL(match[0]); } catch { continue; }
    const id = url.pathname.match(/\/pages\/(\d{1,20})(?:\/|$)/)?.[1] ?? url.searchParams.get('pageId');
    if (url.origin === site?.url && /^\d{1,20}$/.test(id ?? '')) ids.add(id);
  }
  if (!ids.size && terms.length) {
    const query = terms.filter(term => !/^[a-z][a-z0-9_]*-\d+$/.test(term)).slice(0, 3).join(' ');
    if (!query) return [];
    const found = await queryConfluence(atlassian, owner, 'confluence_search', { query, limit: 3 }, signal);
    for (const item of found.pages) ids.add(item.pageId);
  }
  const results = await Promise.allSettled([...ids].slice(0, 2)
    .map(pageId => queryConfluence(atlassian, owner, 'confluence_get_page', { pageId }, signal)));
  const pages = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  if (!pages.length && results.some(result => result.status === 'rejected')) throw new Error('Confluence lookup failed.');
  return pages.map(page => ({ ...confluenceEvidence(page), text: page.text.slice(0, 5200) }));
}

export async function retrieveKnowledge({ selected, prompt, atlassian, atlassianOwner, documentOwner, knowledge, getJira, signal }) {
  const terms = queryTerms(prompt);
  const read = {
    jira: deadline => fromJira(getJira, prompt, terms, deadline),
    confluence: deadline => fromConfluence(atlassian, atlassianOwner, prompt, terms, deadline),
    documents: deadline => {
      if (!documentOwner) throw new Error('Uploaded documents are unavailable.');
      return knowledge.searchDocuments(documentOwner, prompt, terms, deadline);
    },
  };
  const results = await Promise.allSettled(selected.map(async source => {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(9_000)]);
    const result = Promise.resolve().then(() => read[source](deadline));
    // OAuth refresh can outlive a lookup. Do not hold up the other sources.
    let abort;
    try {
      return await Promise.race([result, new Promise((_, reject) => {
        abort = () => reject(deadline.reason);
        deadline.addEventListener('abort', abort, { once: true });
        if (deadline.aborted) abort();
      })]);
    } finally { if (abort) deadline.removeEventListener('abort', abort); }
  }));
  signal.throwIfAborted();
  const evidence = [];
  const states = results.map((result, index) => {
    const source = selected[index];
    if (result.status === 'rejected') return { source, status: 'unavailable' };
    for (const item of result.value) evidence.push({ source, ...item });
    return { source, status: result.value.length ? 'found' : 'empty' };
  });
  return { states, evidence };
}
