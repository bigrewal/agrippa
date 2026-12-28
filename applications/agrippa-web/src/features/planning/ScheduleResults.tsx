import { useState } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { previewPlanJira, type JiraPlanningApproval, type JiraPlanningReview, type Plan } from '../../api/planning';

const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const formatDate = (day: string) => dateLabel.format(new Date(day));
function formatEffort(seconds: number | null) {
  if (seconds === null) return 'No estimate';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60 * 100) / 100;
  return [hours && `${hours} h`, minutes && `${minutes} min`].filter(Boolean).join(' ') || '0 min';
}

export function ScheduleResults({ plan, dirty, locked, jira, onRun }: {
  plan: Plan | null;
  dirty: boolean;
  locked: boolean;
  jira: boolean;
  onRun: (action: NonNullable<Plan['job']>, approval?: JiraPlanningApproval) => Promise<void>;
}) {
  const [view, setView] = useState<'Timeline' | 'Assignments'>('Timeline');
  const [review, setReview] = useState<JiraPlanningReview | null>(null);
  const [selectedEstimates, setSelectedEstimates] = useState<string[]>([]);
  const [loadingReview, setLoadingReview] = useState(false);
  const [error, setError] = useState('');
  const result = plan?.result;

  async function openReview() {
    if (!plan || locked || dirty || loadingReview) return;
    setLoadingReview(true);
    setError('');
    try { setReview(await previewPlanJira(plan)); setSelectedEstimates([]); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not prepare the Jira review.'); }
    finally { setLoadingReview(false); }
  }

  return <section className="planning-panel" aria-label="Schedule results">
    <div className="domain-panel-heading">
      <div><h2>Schedule</h2><p>{plan && result ? `${plan.input.name} · ${plan.input.start} to ${plan.input.end}` : 'Review assignments, capacity and unscheduled work.'}</p></div>
      {result && <div className="domain-action-group">
        <button className="domain-secondary" disabled={locked || dirty} onClick={() => void onRun('explain')}>Explain with Codex</button>
        {jira && <button className="domain-secondary" disabled={locked || dirty || loadingReview} onClick={() => void openReview()}>Review Jira changes</button>}
      </div>}
    </div>
    {error && <p className="domain-error" role="alert">{error}</p>}
    {!result ? <div className="planning-empty" role="status">{locked ? 'Preparing the sprint schedule…' : 'Add work and team members, then generate a schedule.'}</div> : <>
      {dirty && <div className="domain-preview-note">Inputs changed. Generate a new schedule before explaining or publishing it.</div>}
      {result.solverStatus === 'FEASIBLE' && <div className="domain-preview-note">OR-Tools returned a feasible schedule within its time limit.</div>}
      {result.estimateWarning && <div className="domain-preview-note">{result.estimateWarning}</div>}
      <div className="domain-metrics">
        <div><span>Scheduled</span><strong>{result.assignments.length}<small> / {result.assignments.length + result.unscheduled.length} issues</small></strong></div>
        <div><span>Available capacity used</span><strong>{result.usedDays}<small> / {result.capacityDays} person-days</small></strong></div>
        <div><span>Unscheduled</span><strong>{result.unscheduled.length}<small> issues</small></strong></div>
      </div>
      {plan?.explanation && <details className="requirement-source" open>
        <summary>Codex explanation</summary><p className="proposal-description">{plan.explanation}</p>
      </details>}
      {plan?.publication && <div className="domain-preview-note">
        <a className="domain-key" href={plan.publication.jiraUrl} target="_blank" rel="noreferrer">Open Jira filter ↗</a>
        {' · '}{plan.publication.confirmed} label updates confirmed
        {plan.publication.failed.length > 0 && ` · Labels to retry on ${plan.publication.failed.join(', ')}`}
        {!!plan.publication.estimates?.length && <ul className="sprint-publish-results">{plan.publication.estimates.map(estimate => <li key={estimate.key}>
          {estimate.key} · {estimate.status === 'confirmed' ? `${formatEffort(estimate.proposedSeconds)} confirmed` : estimate.status === 'changed' ? 'Jira estimate changed after review' : 'Estimate update could not be confirmed'}
        </li>)}</ul>}
      </div>}
      <div className="domain-tabs" aria-label="Schedule views">
        {(['Timeline', 'Assignments'] as const).map(item => <button key={item} aria-pressed={view === item} onClick={() => setView(item)}>{item}</button>)}
      </div>
      {!result.assignments.length ? <div className="planning-empty">No assignments fit these inputs.</div>
        : view === 'Timeline' ? <div className="domain-table-wrap schedule-grid" tabIndex={0} aria-label="Scrollable sprint timeline">
          <table className="domain-table sprint-timeline">
            <caption className="sr-only">Issue assignments by workday</caption>
            <thead><tr><th scope="col">Issue / assignee</th>{result.dates.map(day => <th key={day} scope="col">{formatDate(day)}</th>)}</tr></thead>
            <tbody>{result.assignments.map(issue => <tr key={issue.key}>
              <th scope="row">{issue.url ? <a className="domain-key" href={issue.url} target="_blank" rel="noreferrer">{issue.key} ↗</a> : <span className="domain-key">{issue.key}</span>}
                <small>{issue.title} · {issue.owner}</small></th>
              {result.dates.map(day => <td key={day} className="schedule-cell">{issue.dates.includes(day) && <span className="schedule-block"><span className="sr-only">Scheduled</span></span>}</td>)}
            </tr>)}</tbody>
          </table>
        </div> : <div className="domain-table-wrap" tabIndex={0} aria-label="Scrollable assignment table">
          <table className="domain-table">
            <thead><tr><th scope="col">Issue</th><th scope="col">Assignee</th><th scope="col">Workdays</th><th scope="col">Estimate</th></tr></thead>
            <tbody>{result.assignments.map(issue => <tr key={issue.key}>
              <th scope="row"><span className="domain-key">{issue.key}</span><small>{issue.title}</small></th>
              <td>{issue.owner}</td><td>{issue.dates.map(formatDate).join(', ')}</td><td>{Number(issue.estimate.toFixed(2))} d · {issue.estimateSource}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      {!!result.unscheduled.length && <section className="domain-workflow">
        <h3>Unscheduled work</h3><div className="domain-list">{result.unscheduled.map(issue => <div className="domain-static-row" key={issue.key}>
          <span className="domain-key">{issue.key}</span><span className="domain-list-title">{issue.title}<small>{issue.reason}</small></span>
        </div>)}</div>
      </section>}
    </>}
    {review && <DomainDialog wide labelledBy="jira-schedule-title" onClose={() => setReview(null)}>
      <h2 id="jira-schedule-title">Review Jira changes</h2>
      {review.estimates.length > 0 && <>
        <p>Select the estimates to write to Jira’s Original Estimate field.</p>
        <div className="domain-table-wrap"><table className="domain-table sprint-estimate-review">
          <thead><tr><th scope="col">Issue</th><th scope="col">In Jira</th><th scope="col">Proposed</th></tr></thead>
          <tbody>{review.estimates.map(estimate => <tr key={estimate.key}>
            <th scope="row"><label className="sprint-check"><input type="checkbox" checked={selectedEstimates.includes(estimate.key)}
              onChange={event => setSelectedEstimates(previous => event.target.checked ? [...previous, estimate.key] : previous.filter(key => key !== estimate.key))} />
              <span className="domain-key">{estimate.key}</span></label></th>
            <td>{formatEffort(estimate.currentSeconds)}</td><td>{formatEffort(estimate.proposedSeconds)}<small>{estimate.source}</small></td>
          </tr>)}</tbody>
        </table></div>
      </>}
      {review.unavailable.length > 0 && <p className="domain-muted">Jira estimates unavailable for {review.unavailable.join(', ')}.</p>}
      <details className="requirement-source" open={!review.estimates.length}>
        <summary>Plan labels · {review.add.length} to add, {review.remove.length} to remove</summary>
        <div className="domain-list">{([[review.add, 'Add'], [review.remove, 'Remove']] as const).flatMap(([keys, action]) => keys.map(key =>
          <div className="domain-static-row" key={key}><span className="domain-key">{key}</span><span className="domain-list-title">{action} label <small>{review.label}</small></span></div>
        ))}</div>
      </details>
      <div className="domain-dialog-actions">
        <button className="domain-secondary" onClick={() => setReview(null)}>Cancel</button>
        <button className="domain-primary" disabled={locked || dirty || review.version !== plan?.version} onClick={() => {
          setReview(null);
          void onRun('publish', { version: review.version, estimateReviewId: review.estimateReviewId, estimateKeys: selectedEstimates });
        }}>{selectedEstimates.length ? `Push labels and ${selectedEstimates.length} ${selectedEstimates.length === 1 ? 'estimate' : 'estimates'}` : 'Push labels to Jira'}</button>
      </div>
    </DomainDialog>}
  </section>;
}
