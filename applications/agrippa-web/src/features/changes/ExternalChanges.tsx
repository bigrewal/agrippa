import { useEffect, useState, type FormEvent } from 'react';
import { decideExternalChange, draftProject, listExternalChanges, type ExternalChange, type ProjectTemplate } from '../../api/changes';
import { DomainDialog } from '../../components/DomainDialog';
import { Icon } from '../../components/Icon';

const statusLabels = { pending: 'Awaiting review', applying: 'Applying', applied: 'Applied', rejected: 'Rejected',
  conflict: 'Record changed', failed: 'Failed', uncertain: 'Check outcome', expired: 'Expired' };
const systems = { jira: 'Jira', jama: 'Jama', github: 'GitHub' };
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Could not load changes.';

export function ExternalChanges({ requestedId, onSelect, onChat, onProject }: {
  requestedId: string | null; onSelect: (id?: string) => void; onChat: (id: string) => void; onProject: (repo: string) => void;
}) {
  const [changes, setChanges] = useState<ExternalChange[]>();
  const [templates, setTemplates] = useState<ProjectTemplate[]>([]);
  const [form, setForm] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = changes?.find(item => item.id === requestedId);
  const active = changes?.some(item => item.status === 'applying') ?? false;
  useEffect(() => {
    const controller = new AbortController();
    const load = () => void listExternalChanges(controller.signal).then(result => {
      if (!controller.signal.aborted) { setTemplates(result.templates); setChanges(result.changes); }
    }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    load();
    const timer = active ? window.setInterval(load, 2000) : undefined;
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [active]);

  function record(change: ExternalChange) {
    setChanges(previous => [change, ...(previous ?? []).filter(item => item.id !== change.id)]);
  }

  async function decide(action: 'approve' | 'reject') {
    if (!selected || busy) return;
    setBusy(true); setError('');
    try { record((await decideExternalChange(selected, action)).change); }
    catch (cause) {
      setError(errorText(cause));
      void listExternalChanges().then(result => setChanges(result.changes)).catch(() => {});
    } finally { setBusy(false); }
  }
  const reviewable = (item: ExternalChange) => ['pending', 'applying', 'uncertain'].includes(item.status);
  const visible = changes?.filter(item => history || reviewable(item));
  return <div className="domain-view">
    <div className="domain-heading"><div><h1>Changes</h1><p>Review proposed changes to Jira, Jama and GitHub.</p></div>
      {!!templates.length && <button className="domain-primary" onClick={() => setForm(true)}><Icon name="plus" /> New project</button>}
    </div>
    <div className="domain-tabs" aria-label="Change views">
      <button data-tour="changes" aria-pressed={!history} onClick={() => setHistory(false)}>Needs review</button>
      <button aria-pressed={history} onClick={() => setHistory(true)}>All changes</button>
    </div>
    {error && !selected && <p className="domain-error" role="alert">{error}</p>}
    {visible?.length ? <div className="domain-list">{visible.map(item => <button className="domain-list-row external-change-row"
      key={item.id} onClick={() => { setError(''); onSelect(item.id); }}>
      <Icon name={item.system === 'github' ? 'code' : 'ticket'} />
      <span className="domain-list-title">{item.title}<small>{systems[item.system]} · {item.target}</small></span>
      <span className="domain-pill">{statusLabels[item.status]}</span>
    </button>)}</div> : <div className="domain-empty">
      <div className="domain-empty-icon"><Icon name="ticket" /></div><h2>{changes ? 'No changes to review' : 'Loading changes…'}</h2>
      {changes && <p>Ask Codex to propose a change in chat.</p>}
    </div>}
    {requestedId && changes && !selected && <p role="status">This change is unavailable.</p>}
    {selected && <DomainDialog labelledBy="change-title" wide onClose={() => { if (!busy) onSelect(); }}>
      <h2 id="change-title">{selected.title}</h2>
      <p>{systems[selected.system]} · {selected.url ? <a className="domain-key" href={selected.url} target="_blank" rel="noreferrer">{selected.target} ↗</a> : selected.target} · {statusLabels[selected.status]}</p>
      <div className="external-change-diff">{selected.changes.map(field => <section key={field.label}>
        <h3>{field.label}</h3><div className="external-change-values">
          {field.before && <div><small>Before</small><p>{field.before}</p></div>}
          <div><small>Proposed</small><p>{field.after}</p></div>
        </div>
      </section>)}</div>
      {(error || selected.error) && <p className="domain-error" role="alert">{error || selected.error}</p>}
      <div className="domain-dialog-actions">
        {selected.sessionId && <button className="domain-secondary" disabled={busy} onClick={() => onChat(selected.sessionId!)}>Open chat</button>}
        <button className="domain-secondary" disabled={busy} onClick={() => onSelect()}>Close</button>
        {selected.status === 'pending' && <button className="domain-secondary" disabled={busy} onClick={() => void decide('reject')}>Reject</button>}
        {reviewable(selected) && selected.status !== 'applying' && <button className="domain-primary" disabled={busy}
          onClick={() => void decide('approve')}>{busy ? 'Checking…' : selected.status === 'uncertain' ? 'Check and reconcile' : 'Approve and apply'}</button>}
        {selected.result?.url && <a className="domain-secondary" href={selected.result.url} target="_blank" rel="noreferrer">Open in {systems[selected.system]} ↗</a>}
        {selected.result?.repository && <button className="domain-primary" onClick={() => onProject(selected.result!.repository!)}>Open with Codex</button>}
      </div>
    </DomainDialog>}
    {form && <ProjectForm templates={templates} onClose={() => setForm(false)} onCreated={change => {
      record(change); setForm(false); onSelect(change.id);
    }} />}
  </div>;
}

function ProjectForm({ templates, onClose, onCreated }: { templates: ProjectTemplate[]; onClose: () => void; onCreated: (change: ExternalChange) => void }) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = templates.find(template => template.id === templateId);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { onCreated((await draftProject({ templateId, name, description })).change); }
    catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <DomainDialog labelledBy="project-title" onClose={() => { if (!busy) onClose(); }}>
    <h2 id="project-title">New GitHub project</h2>
    <form className="domain-form" onSubmit={submit}>
      <label>Template<select value={templateId} onChange={event => setTemplateId(event.target.value)} disabled={busy}>
        {templates.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </select></label>
      <label>Repository name<input value={name} onChange={event => setName(event.target.value)} placeholder="new-service" required maxLength={63} disabled={busy} /></label>
      <label>Description<textarea value={description} onChange={event => setDescription(event.target.value)} required maxLength={200} disabled={busy} /></label>
      {selected && <p className="domain-muted">Private repository in {selected.organization} · {selected.team} gets {selected.permission === 'push' ? 'write' : 'read'} access</p>}
      {error && <p className="domain-error" role="alert">{error}</p>}
      <div className="domain-dialog-actions"><button className="domain-secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="domain-primary" disabled={busy || !selected || !name.trim() || !description.trim()}>Review project</button></div>
    </form>
  </DomainDialog>;
}
