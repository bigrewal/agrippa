import { JiraReadError } from './jira-search.mjs';

export const REPORT_LIMIT = 60;
export const DISCOVERY_LIMIT = 120;
const worklogPageLimit = 3;
const customField = /^customfield_\d+$/;
const issueKey = /^[A-Z][A-Z0-9_]*-\d+$/;
const sprintId = /^\d{1,12}$/;
const sprintSchema = 'com.pyxis.greenhopper.jira:gh-sprint';

function seconds(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function label(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 250) : fallback;
}
function key(value) {
  return typeof value === 'string' && value.length <= 80 && issueKey.test(value) ? value : null;
}

function parseSprint(entry) {
  // Jira can return a structured sprint or the legacy GreenHopper string.
  const legacy = typeof entry === 'string' ? entry.match(/\[id=(\d+),.*?\bname=([^,\]]+)/) : null;
  const id = String(legacy?.[1] ?? entry?.id ?? '');
  const name = label(legacy?.[2] ?? entry?.name);
  if (!sprintId.test(id) || !name) return null;
  const end = typeof entry?.endDate === 'string' ? Date.parse(entry.endDate) : NaN;
  const start = typeof entry?.startDate === 'string' ? Date.parse(entry.startDate) : NaN;
  return { id, name, order: Number.isFinite(end) ? end : Number.isFinite(start) ? start : 0 };
}

function sprints(value) {
  return (Array.isArray(value) ? value : [value]).map(parseSprint).filter(Boolean)
    .sort((a, b) => b.order - a.order || Number(b.id) - Number(a.id));
}

function team(value) {
  if (typeof value === 'string') return label(value, 'No team');
  const names = (Array.isArray(value) ? value : [value]).map(item => label(item?.name ?? item?.title ?? item?.value)).filter(Boolean);
  return names.join(', ').slice(0, 250) || 'No team';
}

export class JiraAnalyticsSource {
  constructor(jira, { sprintField, teamField } = {}, fetcher = fetch) {
    this.jira = jira;
    this.fetcher = fetcher;
    this.overrides = { sprintField: sprintField?.trim() || null, teamField: teamField?.trim() || null };
  }

  async request(path, signal, payload) {
    if (!this.jira) throw new JiraReadError('Connect Jira Cloud on the gateway to load reports.', 503);
    signal?.throwIfAborted();
    let response;
    try {
      response = await (this.jira.request ?? this.fetcher)(this.jira.base + '/rest/api/3/' + path, {
        method: payload ? 'POST' : 'GET', redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(9000)]) : AbortSignal.timeout(9000),
        headers: { ...(this.jira.authorization && { Authorization: this.jira.authorization }), Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}) },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
    } catch (error) {
      if (error instanceof JiraReadError) throw error;
      throw new JiraReadError('Jira did not respond in time. Try a narrower report.', 502);
    }
    if (!response.ok) {
      if (response.status === 429) throw new JiraReadError('Jira rate limit reached. Try again later.', 429);
      if ([401, 403].includes(response.status)) throw new JiraReadError('The configured Jira account cannot access this data.', 403);
      if (response.status === 404) throw new JiraReadError('Jira returned unavailable data.', 404);
      throw new JiraReadError(`Jira could not complete the request (${response.status}).`, 502);
    }
    try { return await response.json(); }
    catch { throw new JiraReadError('Jira returned an unreadable response.', 502); }
  }

  async fields(signal) {
    if (this.fieldCache?.expires > Date.now()) return this.fieldCache.fields;
    const { sprintField, teamField } = this.overrides;
    for (const value of [sprintField, teamField]) {
      if (value && !customField.test(value)) throw new JiraReadError('Jira analytics field overrides must be customfield IDs.', 503);
    }
    const definitions = sprintField && teamField ? [] : await this.request('field', signal);
    if (!Array.isArray(definitions)) throw new JiraReadError('Could not read the Jira field catalog.', 502);
    const candidates = definitions.filter(item => customField.test(item?.id ?? ''));
    const byName = name => {
      const matches = candidates.filter(item => label(item.name).toLowerCase() === name);
      return matches.length === 1 ? matches[0].id : null;
    };
    const sprintMatches = candidates.filter(item => item.schema?.custom === sprintSchema);
    const sprint = sprintField ?? (sprintMatches.length === 1 ? sprintMatches[0].id : byName('sprint'));
    if (!sprint) throw new JiraReadError('Could not identify the Jira Sprint field. Set AGRIPPA_JIRA_SPRINT_FIELD on the gateway.', 503);
    const fields = { sprint, team: teamField ?? byName('team') };
    this.fieldCache = { fields, expires: Date.now() + 300_000 };
    return fields;
  }

  async collect(jql, fields, limit, signal) {
    const records = new Map(), tokens = new Set();
    let cursor;
    // Also cap request count when Jira returns small or duplicate pages.
    for (let page = 0; page < 8; page++) {
      const maxResults = Math.min(40, limit - records.size);
      const result = await this.request('search/jql', signal, {
        jql, fields, maxResults, ...(cursor ? { nextPageToken: cursor } : {}),
      });
      if (!Array.isArray(result?.issues)) throw new JiraReadError('Jira returned an unexpected issue page.', 502);
      let beyondLimit = false;
      for (const item of result.issues) {
        const issueKey = key(item?.key);
        if (!issueKey || records.has(issueKey)) continue;
        if (records.size === limit) { beyondLimit = true; break; }
        records.set(issueKey, item.fields ?? {});
      }
      if (beyondLimit) break;
      if (result.isLast === true || (!result.nextPageToken && result.isLast !== false)) {
        return { records, capped: false };
      }
      cursor = result.nextPageToken;
      if (records.size >= limit || typeof cursor !== 'string' || !cursor || cursor.length > 4096 || tokens.has(cursor)) break;
      tokens.add(cursor);
    }
    return { records, capped: true };
  }

  async discover(project, signal) {
    const fields = await this.fields(signal);
    const jql = `project = "${project}" AND sprint IS NOT EMPTY ORDER BY updated DESC`;
    const { records, capped } = await this.collect(jql, [fields.sprint], DISCOVERY_LIMIT, signal);
    const found = new Map();
    for (const issue of records.values()) {
      for (const sprint of sprints(issue[fields.sprint])) found.set(sprint.id, sprint);
    }
    return {
      sprints: [...found.values()].sort((a, b) => Number(b.id) - Number(a.id)).map(({ id, name }) => ({ id, name })),
      scanned: records.size, capped, teamAvailable: !!fields.team,
    };
  }

  async worklogs(issue, aggregate, signal) {
    let offset = 0, total, sum = 0;
    const seen = new Set();
    for (let page = 0; page < worklogPageLimit; page++) {
      let data;
      try { data = await this.request(`issue/${encodeURIComponent(issue)}/worklog?startAt=${offset}&maxResults=50`, signal); }
      catch { return offset > 0 ? { loggedSeconds: sum, worklogs: 'partial' } : { loggedSeconds: null, worklogs: 'unavailable' }; }
      if (!Array.isArray(data?.worklogs) || data.startAt !== offset || !Number.isSafeInteger(data.total) || data.total < 0 ||
          (total !== undefined && data.total !== total)) {
        return offset > 0 ? { loggedSeconds: sum, worklogs: 'partial' } : { loggedSeconds: null, worklogs: 'unavailable' };
      }
      total = data.total;
      for (const worklog of data.worklogs) {
        const id = String(worklog?.id ?? '');
        const duration = seconds(worklog?.timeSpentSeconds);
        if (!id || seen.has(id) || duration === null || !Number.isSafeInteger(sum + duration)) {
          return { loggedSeconds: sum, worklogs: 'partial' };
        }
        seen.add(id);
        sum += duration;
      }
      offset += data.worklogs.length;
      if (offset >= total) {
        if (offset !== total || (aggregate !== null && sum !== aggregate)) return { loggedSeconds: sum, worklogs: 'partial' };
        if (sum === 0) return { loggedSeconds: 0, worklogs: 'none' };
        return { loggedSeconds: sum, worklogs: aggregate === null ? 'unverified' : 'complete' };
      }
      if (!data.worklogs.length) break;
    }
    return { loggedSeconds: sum, worklogs: 'partial' };
  }

  async children(rows, signal) {
    const output = new Map();
    for (let offset = 0; offset < rows.length; offset += 15) {
      const batch = rows.slice(offset, offset + 15);
      if (signal.aborted) break;
      const grouped = new Map(batch.map(item => [item.key, new Map()]));
      let page;
      try {
        page = await this.collect(`parent in (${batch.map(row => row.key).join(', ')})`,
          ['parent', 'timeoriginalestimate'], 120, signal);
      } catch { continue; }
      for (const [child, fields] of page.records) {
        grouped.get(key(fields.parent?.key))?.set(child, seconds(fields.timeoriginalestimate));
      }
      for (const row of batch) {
        const children = grouped.get(row.key);
        const missingChildren = row.subtasks?.some(child => !children.has(child));
        // Known subtasks still count as evidence if Jira's parent search omitted them.
        for (const child of row.subtasks ?? []) if (!children.has(child)) children.set(child, null);
        output.set(row.key, {
          children: [...children].map(([key, estimateSeconds]) => ({ key, estimateSeconds })),
          childrenComplete: !page.capped && !missingChildren,
        });
      }
    }
    return output;
  }

  async report(project, sprint, signal) {
    const fields = await this.fields(signal);
    const jql = `project = "${project}" AND ${sprint ? `sprint = ${sprint}` : 'sprint IS NOT EMPTY'} ORDER BY key ASC`;
    const selectedFields = ['summary', 'project', 'assignee', 'timeoriginalestimate', 'timespent', 'subtasks', 'issuetype', fields.sprint];
    if (fields.team) selectedFields.push(fields.team);
    const { records, capped } = await this.collect(jql, selectedFields, REPORT_LIMIT, signal);
    const rows = [...records].map(([issue, data]) => {
      const memberships = sprints(data[fields.sprint]);
      const selected = sprint ? memberships.find(item => item.id === sprint) : memberships[0];
      return {
        key: issue, title: label(data.summary, issue), url: this.jira.base + '/browse/' + encodeURIComponent(issue),
        project, sprint: selected?.name ?? (sprint ? `Sprint ${sprint}` : 'Sprint name unavailable'),
        sprintId: selected?.id ?? sprint, team: fields.team ? team(data[fields.team]) : null,
        assignee: label(data.assignee?.displayName, 'Unassigned'), estimateSeconds: seconds(data.timeoriginalestimate),
        aggregate: seconds(data.timespent),
        subtask: data.issuetype?.subtask === true,
        subtasks: Array.isArray(data.subtasks) ? data.subtasks.map(item => key(item?.key)).filter(Boolean) : null,
      };
    });
    const [children] = await Promise.all([
      this.children(rows.filter(row => !row.subtask), signal),
      ...Array.from({ length: Math.min(rows.length, 5) }, async (_, slot) => {
        for (let i = slot; i < rows.length; i += 5) {
          const row = rows[i];
          row.work = signal.aborted ? { loggedSeconds: null, worklogs: 'unavailable' } : await this.worklogs(row.key, row.aggregate, signal);
        }
      }),
    ]);
    return {
      jql, project, sprintId: sprint, capped, teamAvailable: !!fields.team, timeLimited: signal.aborted,
      rows: rows.map(({ work, aggregate, subtasks, ...row }) => ({
        ...row, ...work, ...(children.get(row.key) ?? { children: [], childrenComplete: false }),
      })),
    };
  }
}
