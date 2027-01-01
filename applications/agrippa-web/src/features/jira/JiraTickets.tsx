import { useEffect, useRef, useState } from 'react';
import { createJiraIssue, getAssignedJiraIssues, reconcileJiraDraft, startJiraWork, updateJiraDraft, type AssignedJiraIssue, type JiraDraft, type JiraState } from '../../api/agent';
import { Icon } from '../../components/Icon';
import { JiraImport } from './JiraImport';
import type { Proposal } from '../../api/proposals';
import { JiraAnalytics } from './JiraAnalytics';
import { TicketLifecycle } from './TicketLifecycle';
import { FeatureGuide } from '../onboarding/FeatureGuide';
import { ticketGuide } from '../onboarding/featureGuides';

export function JiraDraftCard({ drafts, onOpen }: { drafts: JiraDraft[]; onOpen: (draft: JiraDraft) => void }) {
  if (!drafts.length) return null;
  return <div className="changes-card jira-chat-card"><div className="changes-card-heading"><span>{drafts.length === 1 ? 'Jira ticket' : `${drafts.length} Jira tickets`}</span></div>
    {drafts.map(draft => <button className="changes-card-file" key={draft.id} onClick={() => onOpen(draft)}><span className="file-symbol">▤</span><span className="file-path">{draft.summary}</span><span className="jira-card-status">{draft.issue?.key ?? (draft.state === 'draft' ? 'Review' : draft.state === 'uncertain' ? 'Check Jira' : 'Creating…')}</span></button>)}
  </div>;
}

function AssignedJiraTickets({ configured, loading, cloudCoding, onOpen }: {
  configured: boolean; loading: boolean; cloudCoding: boolean; onOpen: (id: string) => void;
}) {
  const [tickets, setTickets] = useState<AssignedJiraIssue[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState('');
  const inFlight = useRef<AbortController | null>(null);

  async function load(page?: string) {
    inFlight.current?.abort();
    const request = new AbortController();
    inFlight.current = request;
    setFetching(true);
    setError('');
    try {
      const result = await getAssignedJiraIssues(page, request.signal);
      if (request.signal.aborted) return;
      setTickets(previous => page ? [...new Map([...previous, ...result.issues].map(issue => [issue.key, issue])).values()] : result.issues);
      setCursor(result.nextPageToken);
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load assigned tickets.');
    } finally {
      if (!request.signal.aborted) setFetching(false);
    }
  }

  useEffect(() => {
    if (configured) void load();
    return () => inFlight.current?.abort();
  }, [configured]);

  async function open(issue: AssignedJiraIssue) {
    setStarting(issue.key);
    setError('');
    try { onOpen(await startJiraWork(issue.key)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not start work.'); }
    finally { setStarting(null); }
  }

  if (loading) return <p className="planning-empty" role="status">Loading assigned tickets…</p>;
  if (!configured) return null;
  return <>
    {error && <p className="notice" role="alert">{error}</p>}
    {!tickets.length && <p className="planning-empty" role="status">{fetching ? 'Loading assigned tickets…' : error ? 'Your Jira tickets could not be loaded.' : 'No Jira tickets are assigned to you.'}</p>}
    {!!tickets.length && <div className="jira-list" aria-label="Assigned Jira tickets">
      {tickets.map(issue => <div className="jira-list-row jira-assigned-row" key={issue.key}>
        <span className="jira-list-icon"><Icon name="ticket" /></span>
        <div className="jira-list-name">{issue.summary}<small><a href={issue.url} target="_blank" rel="noreferrer">{issue.key} ↗</a>{issue.issueType && ` · ${issue.issueType}`}</small></div>
        {issue.status && <span className="jira-list-status">{issue.status}</span>}
        {cloudCoding && <button className="domain-secondary" disabled={!!starting} onClick={() => void open(issue)}>
          {starting === issue.key ? 'Opening…' : issue.sessionId ? 'Open session' : 'Start work'}
        </button>}
      </div>)}
    </div>}
    {(cursor || error) && <div className="jira-assigned-actions"><button className="domain-secondary" disabled={fetching} onClick={() => void load(cursor ?? undefined)}>
      {fetching ? 'Loading…' : cursor ? 'Load more' : 'Refresh tickets'}
    </button></div>}
  </>;
}

export function JiraTicketsPage({ jira, loading, onOpen, proposalId, onOpenImplementation, hosted, cloudCoding, onConnectJira, onPlanIssue }: {
  jira: JiraState | null;
  loading: boolean;
  onOpen: (draft: JiraDraft) => void;
  proposalId: string | null;
  onOpenImplementation: (id: string, review?: boolean) => void;
  hosted: boolean;
  cloudCoding: boolean;
  onConnectJira: () => void;
  onPlanIssue: (key: string) => void;
}) {
  const [activeView, setView] = useState<'My tickets' | 'Jira drafts' | 'Proposals' | 'Analytics' | null>(null);
  const view = activeView ?? (proposalId ? 'Proposals' : hosted ? 'My tickets' : 'Jira drafts');
  useEffect(() => { if (proposalId) setView('Proposals'); }, [proposalId]);
  const [imported, setImported] = useState<Proposal | null>(null);
  const [importing, setImporting] = useState(false);
  const [filter, setFilter] = useState<'All' | 'Drafts' | 'Created'>('All');
  const [search, setSearch] = useState('');
  const drafts = jira?.drafts.filter(draft => (filter === 'All' || (filter === 'Created' ? !!draft.issue : !draft.issue)) && `${draft.summary} ${draft.projectKey} ${draft.issue?.key ?? ''}`.toLowerCase().includes(search.toLowerCase())) ?? [];
  return <div className="domain-view jira-view"><div className="domain-heading"><div><h1>Tickets</h1><p>Find, draft, and review Jira work.</p></div>{view !== 'Analytics' && <button className="domain-secondary" disabled={hosted && !jira?.configured} onClick={() => setImporting(true)}><Icon name="plus" /> Import from Jira</button>}</div>
    <FeatureGuide items={ticketGuide(hosted, cloudCoding)} />
    {hosted && jira && !jira.configured && <div className="jira-config-note">
      {jira.connectionAvailable ? 'Connect Jira to see your assigned issues.' : 'Ask your workspace administrator to configure the Atlassian connection.'}
      {jira.connectionAvailable && <button className="domain-secondary" onClick={onConnectJira}>Connect Jira</button>}
    </div>}
    <div className="domain-tabs" aria-label="Ticket views">
      {(['My tickets', 'Jira drafts', 'Proposals', 'Analytics'] as const).filter(item => hosted || item !== 'My tickets')
        .map(item => <button key={item} data-tour={item === (hosted ? 'My tickets' : 'Jira drafts') ? 'tickets' : undefined}
          aria-pressed={view === item} onClick={() => setView(item)}>{item}</button>)}
    </div>
    {view === 'My tickets' && <AssignedJiraTickets configured={!!jira?.configured} loading={loading} cloudCoding={cloudCoding} onOpen={onOpenImplementation} />}
    <div hidden={view !== 'Proposals'}><TicketLifecycle active={view === 'Proposals'} imported={imported} selectedId={proposalId} onOpenImplementation={onOpenImplementation} hosted={hosted} cloudCoding={cloudCoding} jiraWritable={!!jira?.writable} onPlanIssue={onPlanIssue} /></div>
    <div hidden={view !== 'Analytics'}><JiraAnalytics hosted={hosted} configured={hosted ? jira?.configured ?? false : jira?.configured} /></div>
    {view === 'Jira drafts' && <>
    {jira && !jira.configured && <div className="jira-config-note">Jira Cloud is not connected. You can still draft and review tickets.</div>}
    <div className="ticket-toolbar"><div className="domain-tabs" role="tablist" aria-label="Ticket filters">{(['All', 'Drafts', 'Created'] as const).map(item => <button key={item} role="tab" aria-selected={filter === item} onClick={() => setFilter(item)}>{item}</button>)}</div><div className="ticket-search"><Icon name="search" /><input aria-label="Search tickets" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search tickets" /></div></div>
    {!jira ? <div className="planning-empty">{loading ? 'Loading tickets…' : 'Could not load tickets. Check that the local gateway is running.'}</div> : drafts.length ? <div className="jira-list">{drafts.map(draft => <button key={`${draft.sessionId}:${draft.id}`} className="jira-list-row" onClick={() => onOpen(draft)}><span className="jira-list-icon">▤</span><span className="jira-list-name">{draft.summary}<small>{draft.projectKey || 'No project'} · {draft.issueType} · {draft.chatTitle}</small></span><span className="jira-list-status">{draft.issue?.key ?? (draft.state === 'draft' ? 'Draft' : draft.state === 'uncertain' ? 'Check Jira' : 'Creating…')}</span><span aria-hidden="true">›</span></button>)}</div> : <div className="domain-empty"><div className="domain-empty-icon"><Icon name="ticket" /></div><h2>{jira.drafts.length ? 'No matching tickets' : 'No tickets yet'}</h2><p>{jira.drafts.length ? 'Try a different search or filter.' : 'Ask Agrippa to draft a ticket in chat, or import an existing issue from Jira.'}</p><button className="domain-secondary" onClick={() => setImporting(true)}>Import from Jira</button></div>}
    </>}
    {importing && <JiraImport configured={jira?.configured} onClose={() => setImporting(false)} onImport={proposal => {
      setImporting(false);
      setImported(proposal);
      setView('Proposals');
    }} />}
  </div>;
}

export function JiraReview({ selected, jira, running, onClose, onChanged }: { selected: JiraDraft; jira: JiraState | null; running: boolean; onClose: () => void; onChanged: () => Promise<JiraState | null> }) {
  const [draft, setDraft] = useState(selected);
  const [form, setForm] = useState(() => ({ projectKey:selected.projectKey, issueType:selected.issueType, summary:selected.summary, description:selected.description }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [issueKey, setIssueKey] = useState('');
  useEffect(() => { setDraft(selected); setForm({ projectKey:selected.projectKey, issueType:selected.issueType, summary:selected.summary, description:selected.description }); setError(''); }, [selected.id]);
  const dirty = (Object.keys(form) as (keyof typeof form)[]).some(key => form[key] !== draft[key]);
  const valid = !!form.summary.trim() && !!form.description.trim() && !!form.issueType.trim();
  const canCreate = jira?.writable ?? jira?.configured ?? false;
  async function save() {
    const result = await updateJiraDraft(draft, form);
    setDraft(result);
    return result;
  }
  async function submit(create: boolean) {
    if (saving || running || !valid) return;
    setSaving(true); setError('');
    try {
      const current = dirty ? await save() : draft;
      if (create) setDraft(await createJiraIssue(current));
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update the ticket.');
      const latest = await onChanged();
      const updated = latest?.drafts.find(item => item.id === draft.id && item.sessionId === draft.sessionId);
      if (updated) setDraft(updated);
      else if (create) setDraft(previous => ({ ...previous, state: 'uncertain' }));
    }
    finally { setSaving(false); }
  }
  async function reconcile(resolution: 'not-created' | 'created') {
    if (saving || running) return;
    setSaving(true); setError('');
    try { setDraft(await reconcileJiraDraft(draft, resolution, issueKey.trim())); await onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the ticket.'); await onChanged(); }
    finally { setSaving(false); }
  }
  const editable = draft.state === 'draft';
  return <div className="scrim jira-scrim" onClick={() => { if (!saving) onClose(); }}><div className="dialog jira-dialog" role="dialog" aria-modal="true" aria-labelledby="jira-review-title" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape' && !saving) onClose(); }}>
    <div className="jira-dialog-header"><div><h2 id="jira-review-title">{draft.issue ? 'Jira ticket' : 'Review Jira ticket'}</h2><p>{draft.issue ? 'Created in Jira' : 'Review and edit before creating in Jira'}</p></div><button className="jira-close" aria-label="Close ticket review" onClick={onClose} disabled={saving}>×</button></div>
    <div className="jira-form"><div className="jira-form-row"><label>Project key<input aria-label="Project key" disabled={!editable || saving} maxLength={40} value={form.projectKey} onChange={event => setForm({...form,projectKey:event.target.value})} placeholder="e.g. ENG" /></label><label>Issue type<input aria-label="Issue type" disabled={!editable || saving} maxLength={80} value={form.issueType} onChange={event => setForm({...form,issueType:event.target.value})} placeholder="Task" /></label></div>
      <label>Summary<input aria-label="Summary" disabled={!editable || saving} maxLength={255} value={form.summary} onChange={event => setForm({...form,summary:event.target.value})} /></label>
      <label>Description<textarea aria-label="Description" disabled={!editable || saving} maxLength={30000} value={form.description} onChange={event => setForm({...form,description:event.target.value})} /></label>
      {draft.issue && <p className="jira-created">Created: <a href={draft.issue.url} target="_blank" rel="noreferrer">{draft.issue.key} ↗</a></p>}
      {draft.state === 'uncertain' && <div className="jira-reconcile"><p className="jira-error" role="alert">{draft.error || 'The result is uncertain. Check Jira before trying again.'}</p><label>Existing issue key, if Jira created it<input aria-label="Existing issue key" value={issueKey} disabled={saving} onChange={event => setIssueKey(event.target.value)} placeholder={`${draft.projectKey || 'PROJECT'}-123`} /></label><div><button disabled={saving || running || !issueKey.trim() || !jira?.configured} onClick={() => void reconcile('created')}>Mark as created</button><button disabled={saving || running} onClick={() => void reconcile('not-created')}>I checked Jira: allow retry</button></div></div>}
      {draft.state === 'creating' && <p className="jira-error" role="status">Creation is in progress. If this does not finish, check Jira before retrying.</p>}
      {error && <p className="jira-error" role="alert">{error}</p>}
      {!canCreate && editable && <p className="jira-config-text">A Jira connection with permission to create issues is required.</p>}
    </div>
    <div className="jira-dialog-actions"><button onClick={onClose} disabled={saving}>Close</button>{editable && <><button disabled={saving || running || !dirty || !valid} onClick={() => void submit(false)}>Save draft</button><button className="jira-create" disabled={saving || running || !canCreate || !valid || !form.projectKey.trim()} onClick={() => void submit(true)}>{saving ? 'Saving…' : 'Create in Jira'}</button></>}</div>
  </div></div>;
}
