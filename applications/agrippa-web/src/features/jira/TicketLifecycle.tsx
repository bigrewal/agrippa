import { useEffect, useState, type FormEvent } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { Implementation } from './ProposalImplementation';
import { JiraAmendment } from './JiraAmendment';
import { createProposal, listProposals, updateProposal, type Proposal, type ProposalAction, type ProposalList } from '../../api/proposals';

const example: Proposal = {
  id: 'example', version: 0, key: 'DEMO-41', revision: '', stage: 'In review',
  title: 'Show build status on the release dashboard',
  repository: 'platform/release-dashboard',
  description: 'Release coordinators need to see whether the latest build passed before starting a deployment.',
  scope: 'Add a status column to the releases list, using the latest build for each release. Preserve the existing release filters.',
  criteria: 'Show passing, failing and pending builds.\nShow an unavailable state if no build is returned.',
  risk: 'A slow build API could delay the release list. Render the list before loading statuses.',
  files: ['src/releases/ReleaseList.tsx'], scopeError: null, revisionNotes: '',
  activity: [{ at: '', text: 'Example scoping result ready for review.' }],
};

export function TicketLifecycle({ active, imported, selectedId, onOpenImplementation, hosted, cloudCoding, jiraWritable, onPlanIssue }: {
  active: boolean;
  imported: Proposal | null;
  selectedId: string | null;
  onOpenImplementation: (id: string, review?: boolean) => void;
  hosted: boolean;
  cloudCoding: boolean;
  jiraWritable: boolean;
  onPlanIssue: (key: string) => void;
}) {
  const [data, setData] = useState<ProposalList | null>(null);
  const [opened, setOpened] = useState<string | null>(selectedId);
  const [creating, setCreating] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reload, setReload] = useState(0);
  const workRunning = !!data?.proposals.some(item => item.stage === 'Scoping' || item.implementation?.status === 'running');
  const canScope = !hosted || cloudCoding;

  useEffect(() => {
    if (selectedId) setOpened(selectedId);
  }, [selectedId]);
  const proposals = data?.proposals ?? [];
  const visible = imported && !proposals.some(item => item.id === imported.id) ? [imported, ...proposals] : proposals;
  const ticket = opened === example.id ? example : data && visible.find(item => item.id === opened);

  useEffect(() => {
    if (imported) setOpened(imported.id);
  }, [imported]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const latest = await listProposals(controller.signal);
        if (controller.signal.aborted) return;
        setData(current => {
          const byId = new Map(latest.proposals.map(item => [item.id, item]));
          for (const item of current?.proposals ?? []) {
            if ((byId.get(item.id)?.version ?? -1) < item.version) byId.set(item.id, item);
          }
          return { ...latest, proposals: [...byId.values()] };
        });
        setLoadError('');
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Could not load proposals.');
      }
      if (workRunning && !controller.signal.aborted) timer = window.setTimeout(refresh, 1800);
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [active, imported, reload, workRunning]);

  function save(item: Proposal) {
    setData(current => {
      if (!current) return current;
      const previous = current.proposals.find(proposal => proposal.id === item.id);
      if (previous && previous.version > item.version) return current;
      return { ...current, proposals: [item, ...current.proposals.filter(proposal => proposal.id !== item.id)] };
    });
  }

  return <section className="domain-workflow" aria-label="Ticket lifecycle">
    <div className="domain-panel-heading">
      <div><h2>Proposals</h2><p>{canScope ? 'Scope engineering work against a pinned commit and review it before implementation.' : 'Review the issues you imported from Jira.'}</p></div>
      {!hosted && <div className="domain-action-group">
        <button className="domain-secondary" onClick={() => setOpened(example.id)}>Open example</button>
        <button className="domain-primary" disabled={!data} onClick={() => setCreating(true)}>New proposal</button>
      </div>}
    </div>
    {loadError && <div className="domain-preview-note" role="status">
      {loadError} <button className="domain-secondary" onClick={() => setReload(value => value + 1)}>Retry</button>
    </div>}
    {visible.length ? <div className="domain-list">
      {visible.map(item => <button className="domain-list-row" key={item.id} onClick={() => setOpened(item.id)}>
        <span className="domain-key">{item.key}</span>
        <span className="domain-list-title">{item.title}<small>{[item.jiraIssue?.key, item.repository, item.revision.slice(0, 8)].filter(Boolean).join(' · ')}</small></span>
        <span className="domain-pill">{canScope || item.implementation ? proposalStage(item) : item.jiraIssue?.status || 'Imported'}</span><span aria-hidden="true">›</span>
      </button>)}
    </div> : data ? <div className="domain-empty"><h2>No proposals yet</h2><p>{hosted ? 'Import a Jira issue to get started.' : 'Create a proposal to scope your next change.'}</p></div>
      : !loadError && <p role="status" className="domain-muted">Loading proposals…</p>}
    {creating && data && <NewProposal source={data} onClose={() => setCreating(false)} onCreate={item => {
      save(item);
      setCreating(false);
      setOpened(item.id);
    }} />}
    {ticket && <TicketDetail key={ticket.id} ticket={ticket} onClose={() => setOpened(null)} onChange={save} onRefresh={() => setReload(value => value + 1)} onOpenImplementation={onOpenImplementation} hosted={hosted} cloudCoding={cloudCoding} jiraWritable={jiraWritable} onPlanIssue={onPlanIssue} />}
  </section>;
}

function NewProposal({ source, onClose, onCreate }: { source: ProposalList; onClose: () => void; onCreate: (ticket: Proposal) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      onCreate(await createProposal(String(fields.get('title')), String(fields.get('description'))));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the proposal.');
    } finally { setPending(false); }
  }

  return <DomainDialog labelledBy="new-proposal-title" onClose={() => { if (!pending) onClose(); }}>
    <h2 id="new-proposal-title">New proposal</h2>
    <p className="domain-key">{source.repository} · {source.revision.slice(0, 8)}</p>
    <form onSubmit={submit}>
      <div className="domain-form domain-form-spaced">
        <label>Title<input name="title" required maxLength={160} autoFocus /></label>
        <label>Work request<textarea name="description" required maxLength={8000} rows={4} /></label>
      </div>
      {error && <p className="domain-error" role="alert">{error}</p>}
      <div className="domain-dialog-actions">
        <button type="button" className="domain-secondary" onClick={onClose} disabled={pending}>Cancel</button>
        <button className="domain-primary" disabled={pending}>{pending ? 'Creating…' : 'Create proposal'}</button>
      </div>
    </form>
  </DomainDialog>;
}

function proposalStage(ticket: Proposal) {
  if (ticket.pendingJiraEdit) return 'Jira edit pending';
  const run = ticket.implementation;
  if (!run) return ticket.stage;
  if (run.status === 'running') return 'Implementing';
  if (ticket.jiraAmendment && (['Scoping', 'In review', 'Scope failed'].includes(ticket.stage) ||
      (ticket.stage === 'Needs revision' && !ticket.jiraAmendment.implementationRunId))) return ticket.stage;
  if (run.pullRequest) return 'Draft PR ready';
  if (run.status === 'completed') return run.applied ? 'Changes applied' : 'Review implementation';
  if (run.status === 'failed') return 'Implementation failed';
  if (run.status === 'interrupted') return 'Implementation stopped';
  return ticket.stage;
}

function TicketDetail({ ticket, onClose, onChange, onRefresh, onOpenImplementation, hosted, cloudCoding, jiraWritable, onPlanIssue }: {
  ticket: Proposal;
  onClose: () => void;
  onChange: (ticket: Proposal) => void;
  onRefresh: () => void;
  onOpenImplementation: (id: string, review?: boolean) => void;
  hosted: boolean;
  cloudCoding: boolean;
  jiraWritable: boolean;
  onPlanIssue: (key: string) => void;
}) {
  const [section, setSection] = useState<'Scope' | 'Jira edit' | 'Activity'>(ticket.pendingJiraEdit ? 'Jira edit' : 'Scope');
  const showScope = !hosted || cloudCoding;
  const showJiraEdit = cloudCoding && !!ticket.jiraIssue;
  const blocked = !!ticket.pendingJiraEdit || ticket.implementation?.status === 'running';
  return <DomainDialog labelledBy="ticket-detail-title" onClose={onClose} wide>
    <div className="domain-detail-heading">
      <span className="domain-key">{[ticket.key, ticket.repository, ticket.revision.slice(0, 8)].filter(Boolean).join(' · ')}</span>
      <button className="domain-icon-button" aria-label="Close proposal" onClick={onClose}>×</button>
    </div>
    <h2 id="ticket-detail-title">{ticket.title}</h2>
    <p className="proposal-description">{ticket.description}</p>
    {ticket.jiraIssue && <p><a className="domain-key" href={ticket.jiraIssue.url} target="_blank" rel="noreferrer">{ticket.jiraIssue.key} ↗</a></p>}
    {ticket.context && <details className="requirement-source"><summary>Additional context</summary><p className="proposal-description">{ticket.context}</p></details>}
    {showScope && <div className="domain-stage" role="status"><span className="domain-pill">{proposalStage(ticket)}</span>{ticket.id === example.id && <span>Example</span>}</div>}
    {showScope && <div className="domain-tabs" aria-label="Proposal views">
      {(['Scope', 'Jira edit', 'Activity'] as const).filter(view => view !== 'Jira edit' || showJiraEdit).map(view => <button key={view} aria-pressed={section === view} onClick={() => setSection(view)}>{view}</button>)}
    </div>}
    <div hidden={showScope && section !== 'Activity'}><ol className="domain-activity">
      {ticket.activity.map((item, index) => <li key={index}>
        {item.text}{item.at && <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>}
      </li>)}
    </ol></div>
    {showScope && <div hidden={section !== 'Scope'}>
      <ScopeEditor key={ticket.version} ticket={ticket} onChange={onChange} blocked={blocked} />
      {(ticket.stage === 'Ready to build' || (ticket.jiraAmendment && ticket.implementation)) && <Implementation key={ticket.id} proposal={ticket} onChange={onChange}
        onOpen={onOpenImplementation} cloudCoding={cloudCoding} />}
    </div>}
    {showJiraEdit && section === 'Jira edit' && <JiraAmendment ticket={ticket} writable={jiraWritable} onRefresh={onRefresh} onSaved={item => { onChange(item); setSection('Scope'); }} />}
    {hosted && ticket.jiraIssue && <div className="domain-dialog-actions">
      <button className={showScope ? 'domain-secondary' : 'domain-primary'} onClick={() => onPlanIssue(ticket.jiraIssue!.key)}>Plan this issue</button>
    </div>}
  </DomainDialog>;
}

function ScopeEditor({ ticket, onChange, blocked }: { ticket: Proposal; onChange: (ticket: Proposal) => void; blocked: boolean }) {
  const [scope, setScope] = useState(ticket.scope);
  const [criteria, setCriteria] = useState(ticket.criteria);
  const [risk, setRisk] = useState(ticket.risk);
  const [notes, setNotes] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const exampleOnly = ticket.id === example.id;
  const canStart = ['Submitted', 'Needs revision', 'Scope failed'].includes(ticket.stage);
  const canReview = ticket.stage === 'In review';
  const editable = !exampleOnly && !blocked && (canStart || canReview);
  const valid = !!scope.trim() && !!criteria.trim();

  async function act(action: ProposalAction) {
    if (pending) return;
    setPending(true);
    setError('');
    try { onChange(await updateProposal(ticket, action)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the proposal.'); }
    finally { setPending(false); }
  }

  return <>
    {ticket.stage === 'Scoping' && <div className="domain-preview-note" role="status">Codex is reading the pinned snapshot. You can close this proposal and return later.</div>}
    {ticket.scopeError && <p className="domain-error" role="alert">{ticket.scopeError}</p>}
    {ticket.revisionNotes && <div className="domain-preview-note"><span>Revision notes</span>{ticket.revisionNotes}</div>}
    <div className="domain-form domain-form-spaced">
      <label>Implementation scope<textarea rows={3} maxLength={8000} value={scope} onChange={event => setScope(event.target.value)} readOnly={!editable || pending} /></label>
      <label>Acceptance criteria<textarea rows={3} maxLength={8000} value={criteria} onChange={event => setCriteria(event.target.value)} readOnly={!editable || pending} /></label>
      <label>Risks and dependencies<textarea rows={2} maxLength={4000} value={risk} onChange={event => setRisk(event.target.value)} readOnly={!editable || pending} /></label>
      {canReview && !exampleOnly && <label>Revision notes<input maxLength={4000} value={notes} onChange={event => setNotes(event.target.value)} placeholder="Explain what should change" /></label>}
    </div>
    {!!ticket.files.length && <details className="requirement-source">
      <summary>Repository evidence · {ticket.files.length} {ticket.files.length === 1 ? 'file' : 'files'}</summary>
      <ul>{ticket.files.map(path => <li key={path}><code>{path}</code></li>)}</ul>
    </details>}
    {error && <p className="domain-error" role="alert">{error}</p>}
    {!exampleOnly && !blocked && ticket.stage !== 'Ready to build' && <div className="domain-dialog-actions">
      {ticket.stage === 'Scoping' && <button className="domain-secondary" disabled={pending} onClick={() => void act({ action: 'cancel' })}>Cancel scoping</button>}
      {canStart && <>
        <button className="domain-secondary" disabled={pending || !valid} onClick={() => void act({ action: 'submit', scope, criteria, risk })}>Submit manual scope</button>
        <button className="domain-primary" disabled={pending} onClick={() => void act({ action: 'scope' })}>{ticket.stage === 'Submitted' ? 'Run scoping' : 'Rerun scoping'}</button>
      </>}
      {canReview && <>
        <button className="domain-secondary" disabled={pending || !valid || !notes.trim()} onClick={() => void act({ action: 'revise', scope, criteria, risk, notes })}>Request revision</button>
        <button className="domain-primary" disabled={pending || !valid} onClick={() => void act({ action: 'approve', scope, criteria, risk })}>Approve scope</button>
      </>}
    </div>}
  </>;
}
