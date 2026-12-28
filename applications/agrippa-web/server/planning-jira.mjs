import { JiraReadError } from './jira-search.mjs';

function jiraIssue(config, key, request) {
  if (!config) throw new JiraReadError('Connect Jira before publishing.', 503);
  const url = `${config.base}/rest/api/3/issue/${encodeURIComponent(key)}`;
  const send = config.request ?? request;
  const headers = { ...(config.authorization && { Authorization: config.authorization }), Accept: 'application/json' };
  return async (field, body) => {
    const response = await send(body ? url : url + '?fields=' + field, {
      headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) }, redirect: 'error', signal: AbortSignal.timeout(12_000),
      ...(body && { method: 'PUT', body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Jira could not ${body ? 'update' : 'read'} ${field} (${response.status}).`);
    if (!body) return (await response.json())?.fields?.[field];
  };
}

export async function updatePlanLabel(config, key, label, add, request = fetch) {
  const issue = jiraIssue(config, key, request);
  const labels = await issue('labels');
  if (!Array.isArray(labels)) throw new Error('Jira did not return the issue labels.');
  if (labels.includes(label) !== add) {
    await issue('labels', { update: { labels: [{ [add ? 'add' : 'remove']: label }] } });
  }
}

export async function jiraOriginalEstimate(config, key, request = fetch) {
  const value = await jiraIssue(config, key, request)('timeoriginalestimate');
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new Error('Jira did not return the original estimate.');
  return value;
}

export async function updatePlanEstimate(config, { key, currentSeconds, proposedSeconds }) {
  const current = await jiraOriginalEstimate(config, key);
  if (current === proposedSeconds) return 'confirmed';
  if (current !== currentSeconds) return 'changed';
  try {
    await jiraIssue(config, key, fetch)('original estimate', {
      fields: { timetracking: { originalEstimate: `${proposedSeconds / 60}m` } },
    });
  } catch (error) {
    if (await jiraOriginalEstimate(config, key).catch(() => undefined) !== proposedSeconds) throw error;
  }
  return 'confirmed';
}
