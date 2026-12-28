import { useState } from 'react';
import type { FormEvent } from 'react';

const groupLabels = { sprint: 'Sprint', team: 'Team', assignee: 'Assignee', project: 'Project' };
type Group = keyof typeof groupLabels;
type Settings = { groupBy: Group; tolerance: number; maxTaskHours: number };
type Sprint = { id: string; name: string };
type Discovery = { sprints: Sprint[]; scanned: number; capped: boolean; teamAvailable: boolean };
const worklogLabels = { complete: '', none: 'no logged time', unavailable: 'unavailable', partial: 'partial', unverified: 'unverified' };
const breakdownLabels = { compliant: 'Compliant', noncompliant: 'Outside child effort limit', unavailable: 'Child data incomplete', notApplicable: 'Subtask' };
type Issue = {
  key: string;
  url: string | null;
  sprint: string;
  team: string | null;
  assignee: string;
  title: string;
  estimateSeconds: number | null;
  loggedSeconds: number | null;
  worklogs: keyof typeof worklogLabels;
  breakdown: keyof typeof breakdownLabels;
  children: { key: string; estimateSeconds: number | null }[];
  variance: number | null;
};
type Metrics = { total: number; variance: number | null; comparable: number; withinTolerance: number; compliant: number; assessable: number };
type Coverage = Record<keyof typeof worklogLabels | 'missingEstimate' | 'zeroEstimate' | 'missingChildren' | 'subtasks', number>;
type Report = {
  id: string;
  project: string;
  sprintId: string | null;
  example: boolean;
  capped: boolean;
  timeLimited: boolean;
  teamAvailable: boolean;
  jql: string | null;
  sprints?: Sprint[];
  settings: Settings;
  summary: Metrics;
  coverage: Coverage;
  groups: (Metrics & { id: string; label: string })[];
  rows: Issue[];
};

const endpoint = '/api/agent/jira/analytics';
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const hours = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

function effort(value: number | null) {
  return value === null ? 'unavailable' : hours.format(value / 3600) + ' h';
}

async function query<T>(suffix: string, payload: object): Promise<T> {
  const response = await fetch(endpoint + suffix, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    signal: AbortSignal.timeout(75_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? 'Could not reach Jira analytics. Check the Agrippa gateway.');
  return data;
}

export function JiraAnalytics({ configured, hosted }: { configured?: boolean; hosted?: boolean }) {
  const [project, setProject] = useState('');
  const [sprint, setSprint] = useState('');
  const [discovery, setDiscovery] = useState<Discovery>();
  const [settings, setSettings] = useState<Settings>({ groupBy: 'sprint', tolerance: 20, maxTaskHours: 8 });
  const [report, setReport] = useState<Report>();
  const [explanation, setExplanation] = useState('');
  const [busy, setBusy] = useState<'sprints' | 'report' | 'settings' | 'explain'>();
  const [error, setError] = useState('');
  const projectKey = project.trim().toUpperCase();
  const canLoadJira = configured !== false;
  const exampleScope = !projectKey && report?.example;
  const sprints = exampleScope ? report.sprints ?? [] : discovery?.sprints ?? [];
  const changedSettings = report && (settings.groupBy !== report.settings.groupBy || settings.tolerance !== report.settings.tolerance ||
    settings.maxTaskHours !== report.settings.maxTaskHours);

  async function run(operation: NonNullable<typeof busy>, task: () => Promise<void>) {
    setBusy(operation);
    setError('');
    try { await task(); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not update Jira analytics.'); }
    finally { setBusy(undefined); }
  }

  function findSprints() {
    void run('sprints', async () => setDiscovery(await query<Discovery>('/sprints', { project: projectKey })));
  }

  function loadReport(example: boolean, chosenSprint: string) {
    const sameSource = report?.example === example && (example || report?.project === projectKey);
    const teamAvailable = example || (sameSource ? report?.teamAvailable : discovery?.teamAvailable);
    const nextSettings = !teamAvailable && settings.groupBy === 'team' ? { ...settings, groupBy: 'sprint' as const } : settings;
    void run('report', async () => {
      const next = await query<Report>('/reports', { ...nextSettings, project: projectKey, sprintId: chosenSprint, example });
      setSettings(next.settings);
      setReport(next);
      setExplanation('');
      if (example && !chosenSprint) {
        setProject('');
        setSprint('');
        setDiscovery(undefined);
      }
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (exampleScope || (canLoadJira && projectKey)) loadReport(!!exampleScope, sprint);
  }

  return <section className="domain-workflow" aria-label="Jira analytics" aria-busy={!!busy}>
    <div className="domain-panel-heading"><div><h2>Jira analytics</h2><p>Compare estimated and logged effort and check how work was broken down.</p></div></div>
    <form className="analytics-controls analytics-scope" onSubmit={submit}>
      <label>Project key<input value={project} onChange={event => {
        setProject(event.target.value);
        setSprint('');
        setDiscovery(undefined);
      }} placeholder="e.g. ENG" maxLength={40} disabled={!!busy || !canLoadJira} /></label>
      <label>Sprint<select value={sprint} onChange={event => setSprint(event.target.value)} disabled={!!busy || !sprints.length}>
        <option value="">All sprints</option>
        {sprints.map(item => <option key={item.id} value={item.id}>{item.name} (#{item.id})</option>)}
      </select></label>
      <div className="analytics-actions">
        <button type="button" className="domain-secondary" disabled={!!busy || !canLoadJira || !projectKey} onClick={findSprints}>{busy === 'sprints' ? 'Finding sprints…' : 'Find sprints'}</button>
        <button type="submit" className="domain-primary" disabled={!!busy || !(exampleScope || (canLoadJira && projectKey))}>{busy === 'report' ? 'Loading…' : 'Run report'}</button>
      </div>
    </form>
    {discovery && (discovery.capped || !sprints.length) && <p className="analytics-note" role="status">
      {discovery.capped ? `Sprint discovery scanned ${discovery.scanned} issues. Some sprints may be missing.` : 'No sprints were found for this project.'}
    </p>}
    {error && <p className="domain-error" role="alert">{error}</p>}
    {!report ? <div className="domain-empty">
      <h2>{canLoadJira ? 'No Jira report yet' : 'Jira Cloud is not connected'}</h2>
      <p>{canLoadJira ? 'Run a report for a Jira project or open an example to see the breakdown.' : hosted ? 'Connect your Jira account to run reports for your projects.' : 'Connect Jira Cloud on the gateway to run reports for your projects.'}</p>
      <button className="domain-secondary" disabled={!!busy} onClick={() => loadReport(true, '')}>View example report</button>
    </div> : <>
      <div className="analytics-report-heading">
        <h3>{report.example ? 'Example report' : report.project}<small>{report.sprintId ? ` Sprint #${report.sprintId}` : ' All sprints'}</small></h3>
        <button className="domain-secondary" disabled={!!busy || !!changedSettings || !report.rows.length} onClick={() => run('explain', async () => {
          const result = await query<{ explanation: string }>(`/reports/${report.id}/explain`, report.settings);
          setExplanation(result.explanation);
        })}>{busy === 'explain' ? 'Explaining…' : 'Explain with Codex'}</button>
      </div>
      {report.example && <div className="domain-preview-note">Figures use sample issues from two sprints.</div>}
      <div className="analytics-controls">
        <label>Group by<select value={settings.groupBy} disabled={!!busy} onChange={event => setSettings({ ...settings, groupBy: event.target.value as Group })}>
          {Object.entries(groupLabels).map(([value, label]) => <option key={value} value={value} disabled={value === 'team' && !report.teamAvailable}>{label}</option>)}
        </select></label>
        <label>Variance tolerance<select value={settings.tolerance} disabled={!!busy} onChange={event => setSettings({ ...settings, tolerance: Number(event.target.value) })}>
          {[10, 20, 30, 50].map(value => <option key={value} value={value}>±{value}%</option>)}
        </select></label>
        <label>Max child effort<select value={settings.maxTaskHours} disabled={!!busy} onChange={event => setSettings({ ...settings, maxTaskHours: Number(event.target.value) })}>
          {[4, 8, 12, 16].map(value => <option key={value} value={value}>{value} hours</option>)}
        </select></label>
        <div className="analytics-actions"><button className="domain-secondary" disabled={!!busy || !changedSettings} onClick={() => run('settings', async () => {
          setReport(await query<Report>(`/reports/${report.id}`, settings));
          setExplanation('');
        })}>{busy === 'settings' ? 'Applying…' : 'Apply settings'}</button></div>
      </div>
      {(report.capped || report.timeLimited) && <p className="analytics-note" role="status">
        {report.capped ? `Showing ${report.summary.total} issues from the first part of the Jira results. Choose a sprint to narrow the report.` : 'Some Jira requests timed out. Check coverage before using these results.'}
      </p>}
      <div className="domain-metrics" aria-label="Report summary">
        <div><span>Issues loaded</span><strong>{report.summary.total}</strong></div>
        <div><span>Within effort tolerance</span><strong>{report.summary.comparable ? report.summary.withinTolerance : '—'}<small> / {report.summary.comparable} comparable</small></strong></div>
        <div><span>Breakdown compliant</span><strong>{report.summary.assessable ? report.summary.compliant : '—'}<small> / {report.summary.assessable} assessable</small></strong></div>
      </div>
      {explanation && <section className="analytics-explanation" aria-label="Codex explanation" aria-live="polite">
        <h3>Codex explanation</h3><p>{explanation}</p>
      </section>}
      {report.rows.length ? <div className="domain-table-wrap" tabIndex={0} aria-label="Scrollable grouped results">
        <table className="domain-table analytics-table">
          <thead><tr><th scope="col">{groupLabels[report.settings.groupBy]}</th><th scope="col">Issues</th><th scope="col">Effort variance</th><th scope="col">Coverage</th><th scope="col">Breakdown</th></tr></thead>
          <tbody>{report.groups.map(group => <tr key={group.id}>
            <th scope="row">{group.label}</th><td>{group.total}</td><td>{group.variance === null ? 'Unavailable' : percent.format(group.variance)}</td>
            <td>{group.comparable} / {group.total}</td><td>{group.compliant} / {group.assessable}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="analytics-note">No issues matched this Jira scope.</p>}
      <details className="requirement-source">
        <summary>Coverage and query</summary>
        <p>Effort variance compares lifetime worklogs with original estimates. Group variance is total logged effort minus total estimated effort, divided by total estimated effort for comparable issues.</p>
        <ul>
          <li>Estimates missing ({report.coverage.missingEstimate}) or zero ({report.coverage.zeroEstimate}) are excluded from variance.</li>
          <li>{report.coverage.none} without logged time, {report.coverage.unavailable} unavailable, {report.coverage.partial} partial and {report.coverage.unverified} unverified worklogs. Exclusions can overlap.</li>
          <li>Issues with incomplete child data ({report.coverage.missingChildren}) and subtasks ({report.coverage.subtasks}) are excluded from breakdown. To pass, an issue needs at least one child, with every child estimate above zero and at or below {report.settings.maxTaskHours} hours.</li>
          {!report.sprintId && <li>Each issue appears once, under its latest visible sprint.</li>}
        </ul>
        {report.jql && <code>{report.jql}</code>}
      </details>
      {report.rows.length > 0 && <section className="domain-workflow">
        <h3>Issue evidence</h3>
        <div className="domain-list">{report.rows.map(issue => <details className="analytics-issue" key={issue.key}>
          <summary><span className="domain-key">{issue.key}</span><span>{issue.title}</span><small>{issue.variance === null ? 'Excluded' : percent.format(issue.variance)}</small></summary>
          <p>{[issue.sprint, issue.team, issue.assignee].filter(Boolean).join(' · ')} · Estimated {effort(issue.estimateSeconds)} · Logged {effort(issue.loggedSeconds)}
            {issue.worklogs !== 'complete' && issue.worklogs !== 'unavailable' ? ` (${worklogLabels[issue.worklogs]})` : ''}</p>
          <p>{breakdownLabels[issue.breakdown]}{issue.children.length
            ? ` · ${issue.children.map(child => `${child.key} (${effort(child.estimateSeconds)})`).join(', ')}`
            : issue.breakdown === 'noncompliant' ? ' · No linked child issues' : ''}</p>
          {issue.url && <p><a href={issue.url} target="_blank" rel="noreferrer">Open {issue.key} in Jira ↗</a></p>}
        </details>)}</div>
      </section>}
    </>}
  </section>;
}
