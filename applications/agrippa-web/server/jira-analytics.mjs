import { randomUUID } from 'node:crypto';
import { JiraReadError } from './jira-search.mjs';

const base = '/api/agent/jira/analytics';
const groupFields = ['sprint', 'team', 'assignee', 'project'];
const reportTtl = 30 * 60_000;

function projectKey(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z][A-Z0-9_]{0,39}$/.test(key)) throw new JiraReadError('Enter a Jira project key, such as ENG.', 400);
  return key;
}

function sprintId(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^[1-9]\d{0,11}$/.test(value)) {
    throw new JiraReadError('Choose a valid sprint.', 400);
  }
  return value;
}

function reportSettings(input) {
  const groupBy = input?.groupBy ?? 'sprint';
  const tolerance = input?.tolerance ?? 20;
  const maxTaskHours = input?.maxTaskHours ?? 8;
  if (!groupFields.includes(groupBy) || !Number.isInteger(tolerance) || tolerance < 0 || tolerance > 100 ||
      !Number.isInteger(maxTaskHours) || maxTaskHours < 1 || maxTaskHours > 168) {
    throw new JiraReadError('Choose valid report settings.', 400);
  }
  return { groupBy, tolerance, maxTaskHours };
}

function exampleRow(number, sprint, team, title, estimate, logged, worklogs, childHours) {
  const hours = value => value === null ? null : value * 3600;
  return {
    key: 'DEMO-' + number, title, url: null, project: 'DEMO', sprint: 'Sprint ' + sprint, sprintId: String(sprint),
    team, assignee: 'Unassigned', estimateSeconds: hours(estimate), loggedSeconds: hours(logged), worklogs,
    subtask: false, childrenComplete: childHours !== null,
    children: (childHours ?? []).map((value, index) => ({ key: 'DEMO-' + (number * 10 + index), estimateSeconds: hours(value) })),
  };
}

const exampleSprints = [{ id: '25', name: 'Sprint 25' }, { id: '24', name: 'Sprint 24' }];
const exampleRows = [
  exampleRow(41, 24, 'Platform', 'Show build status', 16, 20, 'complete', [6, 8]),
  exampleRow(42, 24, 'Platform', 'Add release health checks', 12, 10, 'complete', [10]),
  exampleRow(43, 24, 'Delivery', 'Update the release runbook', 8, 8, 'complete', null),
  exampleRow(44, 25, 'Platform', 'Migrate dashboard history', 24, 17, 'partial', [8, 8, 8]),
  exampleRow(45, 25, 'Delivery', 'Verify migrated data', null, 6, 'complete', []),
  exampleRow(46, 25, 'Delivery', 'Document recovery steps', 0, null, 'unavailable', null),
];

function summarize(rows) {
  let comparable = 0, withinTolerance = 0, estimate = 0, logged = 0, assessable = 0, compliant = 0;
  for (const issue of rows) {
    if (issue.variance !== null) {
      comparable++;
      estimate += issue.estimateSeconds;
      logged += issue.loggedSeconds;
      if (issue.withinTolerance) withinTolerance++;
    }
    if (['compliant', 'noncompliant'].includes(issue.breakdown)) assessable++;
    if (issue.breakdown === 'compliant') compliant++;
  }
  return {
    total: rows.length, comparable, withinTolerance, assessable, compliant,
    variance: estimate ? (logged - estimate) / estimate : null,
  };
}

function calculate(snapshot, settings) {
  const { rows: source, ...scope } = snapshot;
  if (settings.groupBy === 'team' && !scope.teamAvailable) {
    throw new JiraReadError('The Jira Team field is unavailable. Choose another grouping.', 400);
  }
  const rows = source.map(issue => {
    const { estimateSeconds: estimate, loggedSeconds: logged, worklogs, subtask, childrenComplete, children } = issue;
    const variance = estimate > 0 && logged > 0 && worklogs === 'complete' ? (logged - estimate) / estimate : null;
    const withinTolerance = variance === null ? null : Math.abs(variance) <= settings.tolerance / 100;
    let breakdown = 'noncompliant';
    if (subtask) breakdown = 'notApplicable';
    else if (!childrenComplete) breakdown = 'unavailable';
    else if (children.length && children.every(child => child.estimateSeconds > 0 && child.estimateSeconds <= settings.maxTaskHours * 3600)) {
      breakdown = 'compliant';
    }
    return { ...issue, variance, withinTolerance, breakdown };
  });

  const categories = new Map();
  const coverage = { missingEstimate: 0, zeroEstimate: 0, complete: 0, none: 0, partial: 0, unverified: 0, unavailable: 0, missingChildren: 0, subtasks: 0 };
  for (const row of rows) {
    const label = row[settings.groupBy];
    const id = settings.groupBy === 'sprint' ? row.sprintId ?? label : label;
    if (!categories.has(id)) categories.set(id, { label, rows: [] });
    categories.get(id).rows.push(row);
    if (row.estimateSeconds === null) coverage.missingEstimate++;
    if (row.estimateSeconds === 0) coverage.zeroEstimate++;
    coverage[row.worklogs]++;
    if (row.breakdown === 'unavailable') coverage.missingChildren++;
    if (row.subtask) coverage.subtasks++;
  }
  const groups = [...categories].map(([id, group]) => ({ id, label: group.label, ...summarize(group.rows) }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  return { ...scope, settings, summary: summarize(rows), coverage, groups, rows };
}

function explanationInput(report) {
  // Jira names, free text and worklog entries stay out of the agent prompt.
  const evidence = report.rows.filter(row => row.variance !== null || row.breakdown === 'noncompliant')
    .sort((a, b) => Math.abs(b.variance ?? 0) - Math.abs(a.variance ?? 0))
    .slice(0, 8).map(({ key, variance, withinTolerance, breakdown }) => ({ key, variance, withinTolerance, breakdown }));
  return {
    example: report.example, capped: report.capped, timeLimited: report.timeLimited, settings: report.settings,
    summary: report.summary, coverage: report.coverage, evidence,
  };
}

export class JiraAnalytics {
  #reports = new Map();
  #loading = 0;
  #explaining = 0;

  constructor(source, runAgent) {
    this.source = source;
    this.runAgent = runAgent;
  }

  store(snapshot, owner, connectionId) {
    for (const [id, entry] of this.#reports) if (entry.expires <= Date.now()) this.#reports.delete(id);
    if (this.#reports.size >= 12) this.#reports.delete(this.#reports.keys().next().value);
    const id = randomUUID();
    this.#reports.set(id, { snapshot, owner, connectionId, expires: Date.now() + reportTtl });
    return id;
  }

  async load(task) {
    if (this.#loading >= 2) throw new JiraReadError('Jira reports are busy. Try again shortly.', 429);
    this.#loading++;
    try { return await task(AbortSignal.timeout(45_000)); }
    finally { this.#loading--; }
  }

  async route(request, response, { body, json, owner, sourceFor = () => this.source }) {
    const path = request.url;
    if (request.method !== 'POST') return false;
    const match = /^\/api\/agent\/jira\/analytics\/reports\/([\da-f-]{36})(\/explain)?$/.exec(path);
    if (!match && path !== base + '/sprints' && path !== base + '/reports') return false;
    try {
      const data = await body(request, 4096);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new JiraReadError('Expected Jira report settings.', 400);
      if (path === base + '/sprints') {
        const project = projectKey(data.project);
        json(response, 200, await this.load(async signal => (await sourceFor()).discover(project, signal)));
        return true;
      }
      const settings = reportSettings(data);
      if (path === base + '/reports') {
        const sprint = sprintId(data.sprintId);
        let snapshot, connectionId;
        if (data.example === true) {
          snapshot = {
            rows: exampleRows.filter(row => !sprint || row.sprintId === sprint), example: true, sprints: exampleSprints,
            jql: null, project: 'DEMO', sprintId: sprint, capped: false, teamAvailable: true, timeLimited: false,
          };
        } else {
          const project = projectKey(data.project);
          snapshot = await this.load(async signal => {
            const source = await sourceFor();
            connectionId = source.jira?.connectionId;
            return { ...await source.report(project, sprint, signal), example: false };
          });
        }
        const report = calculate(snapshot, settings);
        json(response, 201, { ...report, id: this.store(snapshot, owner, connectionId) });
        return true;
      }
      const [, id, explanation] = match;
      const entry = this.#reports.get(id);
      if (!entry || entry.owner !== owner || entry.expires <= Date.now()) throw new JiraReadError('This report expired. Run it again to refresh the Jira snapshot.', 404);
      if (entry.connectionId && (await sourceFor()).jira?.connectionId !== entry.connectionId) {
        throw new JiraReadError('The Jira connection changed. Run the report again.', 409);
      }
      const report = calculate(entry.snapshot, settings);
      if (!explanation) json(response, 200, { ...report, id });
      else {
        if (this.#explaining >= 2) throw new JiraReadError('Codex is explaining other reports. Try again shortly.', 429);
        this.#explaining++;
        try {
          json(response, 200, { explanation: await this.runAgent('analytics', explanationInput(report)) });
        } catch (error) {
          console.error('Jira analytics explanation failed:', error.message);
          throw new JiraReadError('Codex could not explain this report. Try again shortly.', 502);
        } finally { this.#explaining--; }
      }
    } catch (error) {
      if (error instanceof JiraReadError) json(response, error.status, { error: error.message });
      else {
        console.error('Jira analytics failed:', error.message);
        json(response, 502, { error: 'Could not load the Jira report.' });
      }
    }
    return true;
  }
}
