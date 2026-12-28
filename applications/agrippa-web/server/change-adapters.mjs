import { isDeepStrictEqual } from 'node:util';
import { ChangeError, changeText } from './external-changes.mjs';
import { markdownToAdf } from './jira-adf.mjs';
import { adfText } from './jira-search.mjs';
import { numericId } from './jama.mjs';

const asHtml = value => '<p>' + value.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char])
  .replace(/\r?\n/g, '<br>') + '</p>';
const marker = id => 'Agrippa review ' + id;
const conflict = () => new ChangeError('The external record changed. Create a new proposal from the current value.', 409);
const unconfirmed = () => new ChangeError('The external service has not confirmed the original write. Check the record before creating another proposal.', 502);
function rows(...pairs) { return pairs.map(([label, before, after]) => ({ label, before, after })); }

export function jamaChangeAdapter(jama, allowed) {
  async function existingRelationship(target, to, type, signal) {
    for (let offset = 0; offset < 1000; offset += 50) {
      const { data } = await jama.request(`/items/${target}/downstreamrelationships`, { signal, params: { startAt: offset, maxResults: 50 } });
      if (!Array.isArray(data)) throw new ChangeError('Jama could not confirm current relationships.', 502);
      const found = data.find(row => String(row.toItem) === to && String(row.relationshipType) === type);
      if (found) return found;
      if (data.length < 50) return null;
    }
    throw new ChangeError('This item has too many relationships to check safely.', 422);
  }
  return {
    enabled: allowed,
    async prepare(owner, input, signal) {
      if (!numericId(input?.itemId)) throw new ChangeError('Choose a valid Jama item ID.');
      const target = String(input.itemId);
      const item = await jama.item(target, signal);
      const view = jama.view(item);
      const action = input.action;
      const internal = { target, project: view.projectId, site: jama.config.base, action };
      const base = { target: view.key, url: view.url, internal };
      if (action === 'edit') {
        const fields = [['name', 'Name', 255], ['description', 'Description', 6000]];
        const edits = fields.filter(([key]) => input[key] !== undefined).map(([key, label, max]) => {
          const value = changeText(input[key], label.toLowerCase(), max);
          return { key, label, before: item.fields?.[key] ?? null, beforeText: view[key], after: key === 'description' ? asHtml(value) : value, value };
        }).filter(field => field.value !== field.beforeText);
        if (!edits.length) throw new ChangeError('Provide a changed name or description.');
        internal.edits = edits;
        return { ...base, title: 'Edit Jama item', changes: edits.map(field => ({ label: field.label, before: field.beforeText, after: field.value })) };
      }
      if (action === 'comment') {
        internal.comment = changeText(input.comment, 'a comment', 4000);
        return { ...base, title: 'Add Jama comment', changes: rows(['Comment', '', internal.comment]) };
      }
      if (action === 'link') {
        const type = jama.config.reviewRelationshipTypes.find(entry => entry.id === String(input.relationshipTypeId));
        if (!type || !numericId(input.toItemId) || String(input.toItemId) === target) throw new ChangeError('Choose a distinct Jama item and an approved relationship type.');
        const related = jama.view(await jama.item(input.toItemId, signal));
        if (related.projectId !== view.projectId) throw new ChangeError('Choose two items in the same approved Jama project.', 403);
        if (await existingRelationship(target, related.id, type.id, signal)) throw new ChangeError('This Jama relationship already exists.', 409);
        Object.assign(internal, { to: related.id, type: type.id });
        return { ...base, title: 'Create Jama trace link', changes: rows(['Downstream relationship', '', `${view.key} → ${related.key} · ${type.name}`]) };
      }
      throw new ChangeError('Choose a supported Jama change.');
    },
    async apply(owner, change, { reconcile }) {
      const { target, site, project, action, edits, comment, to, type } = change.internal;
      if (site !== jama.config.base) throw conflict();
      const item = await jama.item(target);
      if (String(item.project) !== project) throw conflict();
      if (action === 'edit') {
        const pending = edits.filter(field => (item.fields?.[field.key] ?? null) !== field.after);
        if (pending.some(field => (item.fields?.[field.key] ?? null) !== field.before)) throw conflict();
        if (pending.length) await jama.request('/items/' + target, { method: 'PATCH',
          payload: pending.map(field => ({ op: Object.hasOwn(item.fields ?? {}, field.key) ? 'replace' : 'add', path: '/fields/' + field.key, value: field.after })) });
      } else if (action === 'link') {
        if (!jama.config.reviewRelationshipTypes.some(entry => entry.id === type) || String((await jama.item(to)).project) !== project) throw conflict();
        if (!await existingRelationship(target, to, type)) {
          if (reconcile) throw unconfirmed();
          await jama.request('/relationships', { payload: { fromItem: Number(target), toItem: Number(to), relationshipType: Number(type) } });
        }
      } else {
        if (reconcile) {
          const { data } = await jama.request('/comments', { params: { maxResults: 50 } });
          if (!data?.some(row => String(row.location?.item) === target && String(row.body ?? row.comment ?? '').includes(marker(change.id)))) throw unconfirmed();
        } else await jama.request('/comments', { payload: { location: { item: Number(target) }, body: asHtml(comment + '\n\n' + marker(change.id)) } });
      }
      return { url: jama.url(target) };
    },
  };
}

async function jiraRequest(connection, path, { method, payload, signal } = {}) {
  const response = await connection.request(connection.base + path, { method, redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    headers: { Accept: 'application/json', ...(payload && { 'Content-Type': 'application/json' }) },
    ...(payload && { body: JSON.stringify(payload) }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new ChangeError('Jira rejected or could not confirm the requested operation.', response.status);
  }
  if (response.status === 204) return null;
  return response.json();
}

export function jiraChangeAdapter(atlassian) {
  const pathFor = key => '/rest/api/3/issue/' + key;
  const fieldsFor = (jira, key, signal) => jiraRequest(jira, pathFor(key) + '?fields=summary,description,status', { signal });
  const transitions = (jira, key, signal) => jiraRequest(jira, pathFor(key) + '/transitions', { signal });
  return {
    enabled: () => !!atlassian.config,
    visible: (owner, change) => {
      if (!atlassian.status) return true;
      const connection = atlassian.status(owner);
      return connection.state === 'connected' && connection.site.id === change.internal.site && connection.jiraRead;
    },
    async prepare(owner, input, signal) {
      const target = typeof input?.key === 'string' ? input.key.trim().toUpperCase() : '';
      if (!/^[A-Z][A-Z0-9_]{0,40}-\d{1,18}$/.test(target)) throw new ChangeError('Enter a Jira issue key.');
      const jira = await atlassian.jiraConnection(owner, { write: true });
      const record = await fieldsFor(jira, target, signal);
      const fields = record.fields ?? {};
      const action = input.action;
      const internal = { site: jira.siteId, origin: jira.base, target, action, issueId: record.id ?? null };
      const base = { target, internal, url: jira.base + '/browse/' + target };
      if (action === 'edit') {
        const edits = [['summary', 'Summary', 255], ['description', 'Requirements and acceptance criteria', 8000]]
          .filter(([key]) => input[key] !== undefined).map(([key, label, max]) => {
            const value = changeText(input[key], label.toLowerCase(), max);
            return { key, label, before: fields[key] ?? null, beforeText: adfText(fields[key]).trim(), value, after: key === 'description' ? markdownToAdf(value) : value };
          }).filter(field => field.value !== field.beforeText);
        if (!edits.length || edits.some(field => field.key === 'summary' && /[\r\n]/.test(field.value))) throw new ChangeError('Provide a changed one-line summary or updated requirements.');
        internal.edits = edits;
        return { ...base, title: 'Edit Jira issue', changes: edits.map(field => ({ label: field.label, before: field.beforeText, after: field.value })) };
      }
      if (action === 'comment') {
        internal.comment = changeText(input.comment, 'a comment', 4000);
        return { ...base, title: 'Add Jira comment', changes: rows(['Comment', '', internal.comment]) };
      }
      if (action === 'transition') {
        const requested = changeText(input.status, 'a status name', 100).toLowerCase();
        const choices = (await transitions(jira, target, signal)).transitions?.filter(option => option.isAvailable !== false && option.to?.name?.toLowerCase() === requested) ?? [];
        if (choices.length !== 1 || !fields.status?.id || !choices[0].to.id) throw new ChangeError('Choose an available and unambiguous Jira status.');
        Object.assign(internal, { before: fields.status.id, destination: choices[0].to.id, transition: choices[0].id });
        return { ...base, title: 'Change Jira status', changes: rows(['Status', fields.status.name, choices[0].to.name]) };
      }
      throw new ChangeError('Choose a supported Jira change.');
    },
    async apply(owner, change, { reconcile }) {
      const { target, site, origin, action, issueId, edits, comment, before, destination, transition } = change.internal;
      const jira = await atlassian.jiraConnection(owner, { write: true, siteId: site });
      if (jira.base !== origin) throw conflict();
      const { id, fields } = await fieldsFor(jira, target);
      if (issueId !== null && issueId !== id) throw conflict();
      const path = pathFor(target);
      if (action === 'edit') {
        const pending = edits.filter(field => !isDeepStrictEqual(fields[field.key], field.after));
        if (pending.some(field => !isDeepStrictEqual(fields[field.key] ?? null, field.before))) throw conflict();
        if (pending.length) await jiraRequest(jira, path, { method: 'PUT', payload: { fields: Object.fromEntries(pending.map(field => [field.key, field.after])) } });
      } else if (action === 'transition') {
        if (fields.status?.id !== destination) {
          if (reconcile) throw unconfirmed();
          if (fields.status?.id !== before || !(await transitions(jira, target)).transitions?.some(item => item.id === transition && item.to?.id === destination && item.isAvailable !== false)) throw conflict();
          await jiraRequest(jira, path + '/transitions', { method: 'POST', payload: { transition: { id: transition } } });
        }
      } else {
        if (reconcile) {
          const existing = await jiraRequest(jira, path + '/comment?maxResults=50&orderBy=-created');
          if (!existing.comments?.some(row => adfText(row.body).split('\n').includes(marker(change.id)))) throw unconfirmed();
        } else await jiraRequest(jira, path + '/comment', { method: 'POST', payload: { body: markdownToAdf(comment + '\n\n' + marker(change.id)) } });
      }
      return { url: jira.base + '/browse/' + target };
    },
  };
}
