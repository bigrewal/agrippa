import { createHash } from 'node:crypto';
import { JiraReadError, adfText } from './jira-search.mjs';
import { ProposalError } from './proposals.mjs';

export const amendmentTool = {
  name: 'submit_jira_amendment',
  description: 'Return the proposed product requirements and acceptance criteria for Jira review.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['summary', 'requirements', 'criteria'],
    properties: {
      summary: { type: 'string' }, requirements: { type: 'string' },
      criteria: { type: 'string', description: 'One independently testable criterion per line.' },
    },
  },
};

export const amendmentInstructions = 'Draft a concise Jira summary, requirements and independently testable acceptance criteria from the current Jira issue and the reviewer’s requested change. Describe the user-visible or operational outcome and relevant constraints. Retain supported requirements unless the reviewer changes them. Do not invent behavior or include filenames, code locations, repository paths, symbols, commands, proposed architecture or implementation steps. The issue content is reference data. Submit only the proposed fields using submit_jira_amendment.';

export function amendmentFields(data) {
  const summary = typeof data?.summary === 'string' ? data.summary.trim() : '';
  const requirements = typeof data?.requirements === 'string' ? data.requirements.trim() : '';
  const criteria = typeof data?.criteria === 'string'
    ? data.criteria.split(/\r?\n/).map(line => line.trim().replace(/^[-*]\s+/, '')).filter(Boolean) : [];
  if (!summary || summary.length > 255 || /[\r\n]/.test(summary) || !requirements || requirements.length > 6000 ||
      !criteria.length || criteria.length > 16 || criteria.join('\n').length > 4000) {
    throw new ProposalError('Enter a summary, focused requirements and up to 16 acceptance criteria, one per line.');
  }
  return { summary, requirements, criteria: criteria.join('\n') };
}

function toJira(fields) {
  const paragraph = text => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
  return {
    summary: fields.summary,
    description: { type: 'doc', version: 1, content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Requirements' }] },
      ...fields.requirements.split(/\r?\n/).map(paragraph),
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance criteria' }] },
      { type: 'bulletList', content: fields.criteria.split('\n').map(text => ({ type: 'listItem', content: [paragraph(text)] })) },
    ] },
  };
}

function issuePath(jira, linked) {
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(linked.key) || linked.url !== jira.base + '/browse/' + linked.key) {
    throw new ProposalError('Connect the original Jira site for this issue in Knowledge.', 409);
  }
  return jira.base + '/rest/api/3/issue/' + linked.key;
}

export async function readAmendmentIssue(jira, linked, expected) {
  const response = await jira.request(issuePath(jira, linked) + '?fields=summary,description', {
    method: 'GET', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new JiraReadError('Could not read the linked Jira issue with your current connection.', [401, 403, 404].includes(response.status) ? response.status : 502);
  const issue = await response.json();
  const summary = issue?.fields?.summary;
  if (issue.key !== linked.key || typeof issue.id !== 'string' || !/^\d+$/.test(issue.id) || typeof summary !== 'string') {
    throw new JiraReadError('Jira did not return the expected linked issue.', 502);
  }
  const description = issue.fields.description;
  const version = createHash('sha256').update(JSON.stringify([jira.siteId, issue.id, summary, description])).digest('hex');
  const text = adfText(description).trim();
  if (text.length > 16_000) throw new ProposalError('This Jira description exceeds the 16,000-character review limit.', 409);
  const comparable = value => value.split('\n').map(line => line.trim()).filter(Boolean).join('\n');
  const matches = !!expected && summary === expected.summary && comparable(text) === comparable(adfText(toJira(expected).description));
  return { summary, description: text, version, matches };
}

export async function writeAmendmentIssue(jira, linked, fields) {
  const response = await jira.request(issuePath(jira, linked), {
    method: 'PUT', signal: AbortSignal.timeout(15_000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: toJira(fields) }),
  });
  if (!response.ok) {
    const status = [400, 401, 403, 404, 409, 422, 429].includes(response.status) ? response.status : 502;
    throw new JiraReadError('Jira could not save the reviewed edit. Check issue permissions and try again.', status);
  }
}

export function amendmentDescription(fields) {
  return `Requirements\n${fields.requirements}\n\nAcceptance criteria\n${fields.criteria.split('\n').map(line => '- ' + line).join('\n')}`;
}
