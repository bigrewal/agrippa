import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { implementationTargets, updateProposal, type ImplementationTarget, type Proposal } from '../../api/proposals';

export function Implementation({ proposal, cloudCoding, onChange, onOpen }: {
  proposal: Proposal;
  cloudCoding: boolean;
  onChange: (proposal: Proposal) => void;
  onOpen: (id: string, review?: boolean) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [targets, setTargets] = useState<ImplementationTarget[]>();
  const [selected, setSelected] = useState('local');
  const [error, setError] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [starting, setStarting] = useState(false);
  const destinationRef = useRef<HTMLFieldSetElement>(null);
  const run = proposal.implementation;
  const canRerun = cloudCoding && !!proposal.jiraAmendment && !proposal.pendingJiraEdit && proposal.stage !== 'Scoping' &&
    !!run && run.status !== 'running' && (!proposal.jiraAmendment.implementationRunId || ['failed', 'interrupted'].includes(run.status));

  useEffect(() => {
    if (!choosing) return;
    const controller = new AbortController();
    destinationRef.current?.querySelector('input')?.focus();
    setTargets(undefined);
    setLoadingError('');
    implementationTargets(proposal.id, controller.signal).then(result => {
      if (!controller.signal.aborted) setTargets(result.github);
    }).catch(cause => {
      if (!controller.signal.aborted) {
        setLoadingError(cause instanceof Error ? cause.message : 'Could not retrieve the GitHub destination.');
        setTargets([]);
      }
    });
    return () => controller.abort();
  }, [choosing, proposal.id]);

  async function start(rerun = false) {
    if (starting) return;
    const github = targets?.find(item => 'github:' + item.branch === selected);
    if (!github && selected !== 'local') return;
    setStarting(true);
    setError('');
    try {
      const result = await updateProposal(proposal, rerun ? { action: 'rerun-implementation' } : github
        ? { action: 'implement', target: 'github', ...github }
        : { action: 'implement', target: cloudCoding ? 'agentcore' : 'local' });
      onChange(result);
      setChoosing(false);
      if (result.implementation) onOpen(result.implementation.sessionId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start implementation.');
    } finally { setStarting(false); }
  }

  if (run && run.status !== 'missing') return <section className="proposal-handoff" aria-label="Implementation">
    <div>
      <h3><Icon name="code" /> Codex implementation</h3>
      <p>{run.github ? `${run.github.repository} · ${run.github.branch}` : cloudCoding ? proposal.repository : 'Local workspace'} · <code>{proposal.revision.slice(0, 8)}</code></p>
      {run.pullRequest && <p><a className="domain-key" href={run.pullRequest.url} target="_blank" rel="noreferrer">Draft PR #{run.pullRequest.number} ↗</a></p>}
    </div>
    <div className="domain-action-group">
      <button className="domain-secondary" onClick={() => onOpen(run.sessionId, run.status === 'completed')}>
        {run.status === 'completed' ? 'Review changes' : 'Open coding session'}
      </button>
      {canRerun && <button className="domain-primary" disabled={starting} onClick={() => void start(true)}>{starting ? 'Starting…' : 'Rerun implementation'}</button>}
    </div>
    {error && <p className="domain-error" role="alert">{error}</p>}
  </section>;

  return <section className="proposal-handoff" aria-label="Implementation">
    <div>
      <h3><Icon name="code" /> Codex implementation</h3>
      <p>{run?.pullRequest ? <a className="domain-key" href={run.pullRequest.url} target="_blank" rel="noreferrer">Draft PR #{run.pullRequest.number} ↗</a>
        : run?.status === 'missing' ? 'The linked coding session is no longer available.' : 'Start a coding session with the approved scope at the pinned commit.'}</p>
    </div>
    {!choosing && proposal.stage === 'Ready to build' && <button className="domain-primary" disabled={starting || !!proposal.pendingJiraEdit} onClick={() => cloudCoding ? void start() : setChoosing(true)}>{starting ? 'Starting…' : 'Implement with Codex'}</button>}
    {!choosing && error && <p className="domain-error" role="alert">{error}</p>}
    {choosing && <div className="proposal-targets">
      <fieldset ref={destinationRef} disabled={starting} aria-label="Implementation destination">
        <legend>Destination</legend>
        <label><input type="radio" name="implementation-target" checked={selected === 'local'} onChange={() => setSelected('local')} /> <span>Local workspace<small>Review and apply changes locally or download a patch.</small></span></label>
        {targets?.map(item => <label key={item.branch}><input type="radio" name="implementation-target" checked={selected === 'github:' + item.branch} onChange={() => setSelected('github:' + item.branch)} />
          <span>{item.repository} · {item.branch}<small>Review changes before creating a GitHub draft PR.</small></span></label>)}
      </fieldset>
      {targets === undefined && <p role="status">Checking GitHub destination…</p>}
      {targets?.length === 0 && <p>{loadingError || 'GitHub needs a writable origin branch at the approved commit.'}</p>}
      {error && <p className="domain-error" role="alert">{error}</p>}
      <div className="domain-dialog-actions">
        <button className="domain-secondary" disabled={starting} onClick={() => { setChoosing(false); setSelected('local'); setError(''); }}>Cancel</button>
        <button className="domain-primary" disabled={starting} onClick={() => void start()}>{starting ? 'Starting…' : 'Start implementation'}</button>
      </div>
    </div>}
  </section>;
}
