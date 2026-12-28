import { useState } from 'react';
import { approveJiraEdit, previewJiraEdit, retryJiraEdit, type JiraEdit, type JiraEditPreview, type Proposal } from '../../api/proposals';

export function JiraAmendment({ ticket, writable, onSaved, onRefresh }: {
  ticket: Proposal; writable: boolean; onSaved: (ticket: Proposal) => void; onRefresh: () => void;
}) {
  const [instruction, setInstruction] = useState('');
  const [preview, setPreview] = useState<JiraEditPreview>();
  const [draft, setDraft] = useState<JiraEdit>();
  const [busy, setBusy] = useState<'preview' | 'save'>();
  const [error, setError] = useState('');
  const pending = ticket.pendingJiraEdit;
  const working = ticket.stage === 'Scoping' || ticket.implementation?.status === 'running';
  const disabled = !writable || working || !!busy;

  async function makeDraft() {
    setBusy('preview'); setError('');
    try {
      const next = await previewJiraEdit(ticket, instruction);
      setPreview(next); setDraft(next.draft);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not draft the Jira edit.'); }
    finally { setBusy(undefined); }
  }

  async function save() {
    setBusy('save'); setError('');
    try {
      if (pending) onSaved(await retryJiraEdit(ticket));
      else if (preview && draft) onSaved(await approveJiraEdit(ticket.id, preview, draft));
      setPreview(undefined); setDraft(undefined);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update Jira.');
      onRefresh();
    } finally { setBusy(undefined); }
  }

  const proposed = pending?.fields ?? draft;
  return <div className="domain-form domain-form-spaced">
    {working && <p className="domain-muted">Jira edits are available when the current ticket work finishes.</p>}
    {!writable && <p className="domain-muted">Connect to the original Jira site in Knowledge with permission to edit issues.</p>}
    {!pending && <>
      <label>Requested change<textarea rows={2} maxLength={4000} value={instruction} onChange={event => setInstruction(event.target.value)} placeholder="Describe what needs to change, or leave blank to clarify the existing requirements." disabled={disabled} /></label>
      <div className="domain-action-group"><button type="button" className="domain-secondary" disabled={disabled} onClick={() => void makeDraft()}>{busy === 'preview' ? 'Drafting…' : preview ? 'Redraft Jira edit' : 'Draft Jira edit'}</button></div>
    </>}
    {pending && <p className="domain-preview-note" role="status">Confirm the result of the previously approved Jira edit before changing the ticket workflow.</p>}
    {preview && !pending && <details className="requirement-source" open>
      <summary>Current Jira issue</summary>
      <p><strong>{preview.current.summary}</strong></p>
      <p className="proposal-description">{preview.current.description || 'No Jira description.'}</p>
    </details>}
    {proposed && <>
      <label>Proposed summary<input maxLength={255} value={proposed.summary} readOnly={!!pending} disabled={!!busy} onChange={event => setDraft({ ...proposed, summary: event.target.value })} /></label>
      <label>Requirements<textarea rows={3} maxLength={6000} value={proposed.requirements} readOnly={!!pending} disabled={!!busy} onChange={event => setDraft({ ...proposed, requirements: event.target.value })} /></label>
      <label>Acceptance criteria<textarea rows={3} maxLength={4000} value={proposed.criteria} readOnly={!!pending} disabled={!!busy} onChange={event => setDraft({ ...proposed, criteria: event.target.value })} /></label>
      <p className="domain-muted">The approved summary and description will replace those fields on {ticket.jiraIssue?.key}. Keep implementation details in Agrippa.</p>
      <div className="domain-dialog-actions">
        <button type="button" className="domain-primary" disabled={disabled || !proposed.summary.trim() || !proposed.requirements.trim() || !proposed.criteria.trim()} onClick={() => void save()}>
          {busy === 'save' ? 'Checking Jira…' : pending ? 'Resume Jira edit' : 'Approve Jira edit'}
        </button>
      </div>
    </>}
    {error && <p className="domain-error" role="alert">{error}</p>}
  </div>;
}
