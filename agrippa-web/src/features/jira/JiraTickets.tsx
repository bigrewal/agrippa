import { useEffect, useState } from 'react';
import { createJiraIssue, reconcileJiraDraft, updateJiraDraft, type JiraDraft, type JiraState } from '../../api/agent';

export function JiraDraftCard({ drafts, onOpen }: { drafts: JiraDraft[]; onOpen: (draft: JiraDraft) => void }) {
  if (!drafts.length) return null;
  return <div className="changes-card jira-chat-card"><div className="changes-card-heading"><span>{drafts.length === 1 ? 'Jira ticket' : `${drafts.length} Jira tickets`}</span></div>
    {drafts.map(draft => <button className="changes-card-file" key={draft.id} onClick={() => onOpen(draft)}><span className="file-symbol">▤</span><span className="file-path">{draft.summary}</span><span className="jira-card-status">{draft.issue?.key ?? (draft.state === 'draft' ? 'Review' : draft.state === 'uncertain' ? 'Check Jira' : 'Creating…')}</span></button>)}
  </div>;
}

export function JiraTicketsPage({ jira, loading, onOpen }: { jira: JiraState | null; loading: boolean; onOpen: (draft: JiraDraft) => void }) {
  return <div className="view jira-view"><h1>Tickets</h1><p>Review and create tickets drafted by Agrippa.</p>
    {jira && !jira.configured && <div className="jira-config-note">Jira Cloud is not connected. You can still draft and review tickets.</div>}
    {!jira ? <p>{loading ? 'Loading tickets…' : 'Could not load tickets. Check that the local gateway is running.'}</p> : jira.drafts.length ? <div className="jira-list">{jira.drafts.map(draft => <button key={`${draft.sessionId}:${draft.id}`} className="jira-list-row" onClick={() => onOpen(draft)}><span className="jira-list-icon">▤</span><span className="jira-list-name">{draft.summary}<small>{draft.projectKey || 'No project'} · {draft.issueType} · {draft.chatTitle}</small></span><span className="jira-list-status">{draft.issue?.key ?? (draft.state === 'draft' ? 'Draft' : draft.state === 'uncertain' ? 'Check Jira' : 'Creating…')}</span><span aria-hidden="true">›</span></button>)}</div> : <div className="empty-card"><h2>No tickets yet</h2><p>Ask Agrippa to draft a Jira ticket from your repository or an idea.</p></div>}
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
      {!jira?.configured && editable && <p className="jira-config-text">Connect Jira Cloud on the gateway to create this ticket.</p>}
    </div>
    <div className="jira-dialog-actions"><button onClick={onClose} disabled={saving}>Close</button>{editable && <><button disabled={saving || running || !dirty || !valid} onClick={() => void submit(false)}>Save draft</button><button className="jira-create" disabled={saving || running || !jira?.configured || !valid || !form.projectKey.trim()} onClick={() => void submit(true)}>{saving ? 'Saving…' : 'Create in Jira'}</button></>}</div>
  </div></div>;
}
