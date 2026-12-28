import { useState, type FormEvent } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { Icon } from '../../components/Icon';
import jiraLogo from '../../assets/jira.svg';
import { importJiraIssue, previewJiraIssue, type JiraIssuePreview, type Proposal } from '../../api/proposals';

export function JiraImport({ configured, onClose, onImport }: {
  configured: boolean | undefined;
  onClose: () => void;
  onImport: (proposal: Proposal) => void;
}) {
  const [key, setKey] = useState('');
  const [context, setContext] = useState('');
  const [preview, setPreview] = useState<JiraIssuePreview | null>(null);
  const [pending, setPending] = useState<'lookup' | 'import' | null>(null);
  const [error, setError] = useState('');
  const valid = /^[A-Z][A-Z0-9_]*-\d+$/i.test(key.trim());

  async function lookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !valid) return;
    setPending('lookup');
    setPreview(null);
    setError('');
    try { setPreview(await previewJiraIssue(key.trim())); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not preview the issue.'); }
    finally { setPending(null); }
  }

  async function confirm() {
    if (pending || !preview) return;
    if (preview.existing) {
      onImport(preview.existing);
      return;
    }
    setPending('import');
    setError('');
    try { onImport(await importJiraIssue(preview, context)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not import the issue.'); }
    finally { setPending(null); }
  }

  function dismiss() {
    if (!pending) onClose();
  }

  return <DomainDialog labelledBy="import-title" onClose={dismiss}>
    <div className="domain-dialog-header">
      <div className="domain-dialog-logo"><img src={jiraLogo} alt="" /></div>
      <button className="domain-icon-button" aria-label="Close import" onClick={dismiss} disabled={!!pending}>×</button>
    </div>
    <h2 id="import-title">Import from Jira</h2>
    <p>Look up an issue and review it before creating an Agrippa proposal.</p>
    {configured === false && <div className="domain-preview-note" role="status">Connect a Jira Cloud account on the local gateway to look up issues.</div>}
    <form className="domain-form domain-form-spaced" onSubmit={lookup}>
      <label htmlFor="jira-import-key">Jira issue key</label>
      <div className="jira-import-lookup">
        <input id="jira-import-key" autoFocus value={key} maxLength={80} placeholder="e.g. ENG-123"
          disabled={!!pending} onChange={event => { setKey(event.target.value); setPreview(null); setError(''); }} />
        <button className="domain-secondary" disabled={configured === false || !valid || !!pending}>
          <Icon name="search" /> {pending === 'lookup' ? 'Looking up…' : 'Preview issue'}
        </button>
      </div>
    </form>
    {preview && <>
      <section className="import-preview jira-source-review" aria-label="Jira issue preview">
        <div className="domain-detail-heading">
          <a className="domain-key" href={preview.issue.url} target="_blank" rel="noreferrer">{preview.issue.key} ↗</a>
          {preview.issue.status && <span className="domain-pill">{preview.issue.status}</span>}
        </div>
        <h3>{preview.issue.summary}</h3>
        {(preview.issue.issueType || preview.issue.priority) && <p>{[preview.issue.issueType, preview.issue.priority].filter(Boolean).join(' · ')}</p>}
        {preview.issue.description && <details open>
          <summary>Description</summary><div className="jira-import-description" tabIndex={0} aria-label="Issue description">{preview.issue.description}</div>
        </details>}
      </section>
      {preview.existing
        ? <p className="domain-muted">Already imported as {preview.existing.key}.</p>
        : <>
          {preview.source.repository && <dl className="jira-import-source">
            <dt>Scoping repository</dt><dd>{preview.source.repository} <code>{preview.source.revision.slice(0, 8)}</code></dd>
          </dl>}
          <div className="domain-form"><label>Additional context <span>Optional</span>
            <textarea value={context} disabled={!!pending} maxLength={4000} onChange={event => setContext(event.target.value)}
              placeholder={preview.source.repository ? 'Add context Codex should use when scoping this work' : 'Add context for this proposal'} rows={3} />
          </label></div>
        </>}
    </>}
    {error && <p className="domain-error" role="alert">{error}</p>}
    <div className="domain-dialog-actions">
      <button className="domain-secondary" onClick={dismiss} disabled={!!pending}>Cancel</button>
      <button className="domain-primary" onClick={() => void confirm()} disabled={!preview || !!pending}>
        {pending === 'import' ? 'Importing…' : preview?.existing ? 'Open proposal' : 'Import issue'}
      </button>
    </div>
  </DomainDialog>;
}
