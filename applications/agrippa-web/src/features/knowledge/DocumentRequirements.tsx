import { useEffect, useState, type FormEvent } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { Icon } from '../../components/Icon';
import { readCitation, saveExtraction, startExtraction, type Extraction, type KnowledgeDocument, type RequirementCitation, type RequirementsIntegrations, type PublishSystem } from '../../api/knowledge';
import { RequirementsPublish } from './RequirementsPublish';

export function ExtractionForm({ documents, initialId, onStart, onDocuments, onClose }: {
  documents: KnowledgeDocument[]; initialId?: string; onStart: (run: Extraction) => void; onDocuments: () => void; onClose: () => void;
}) {
  const [selected, setSelected] = useState(initialId ? [initialId] : []);
  const [title, setTitle] = useState('');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!title.trim() || !selected.length || busy) return;
    setBusy(true);
    setError('');
    try { onStart((await startExtraction({ title, instructions, documentIds: selected })).extraction); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not start extraction.'); setBusy(false); }
  }

  return <DomainDialog labelledBy="requirements-title" onClose={busy ? () => {} : onClose}>
    <div className="domain-dialog-header"><div className="domain-dialog-logo"><Icon name="ticket" /></div><button className="domain-icon-button" aria-label="Close extraction" onClick={onClose} disabled={busy}>×</button></div>
    <h2 id="requirements-title">New requirements extraction</h2>
    <p>Choose the specification documents Codex should read.</p>
    <form className="domain-form domain-form-spaced" onSubmit={submit}>
      <label>Title<input autoFocus value={title} maxLength={150} onChange={event => setTitle(event.target.value)} placeholder="e.g. Release dashboard requirements" required disabled={busy} /></label>
      <label>Instructions <span>Optional</span><textarea value={instructions} onChange={event => setInstructions(event.target.value)} rows={3} maxLength={2000} placeholder="Describe the features or sections to focus on" disabled={busy} /></label>
      <fieldset className="knowledge-source-picker" disabled={busy}>
        <legend>Source documents</legend>
        {documents.length ? documents.map(doc => <label key={doc.id}>
          <input type="checkbox" checked={selected.includes(doc.id)} disabled={selected.length >= 4 && !selected.includes(doc.id)}
            onChange={event => setSelected(event.target.checked ? [...selected, doc.id] : selected.filter(id => id !== doc.id))} />
          {doc.name}
        </label>) : <button className="domain-secondary" type="button" onClick={onDocuments}>Upload a document</button>}
      </fieldset>
      {error && <p className="domain-error" role="alert">{error}</p>}
      <div className="domain-dialog-actions"><button className="domain-secondary" type="button" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="domain-primary" disabled={busy || !title.trim() || !selected.length}>{busy ? 'Starting…' : 'Extract requirements'}</button></div>
    </form>
  </DomainDialog>;
}

function Citation({ citation }: { citation: RequirementCitation }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open || text) return;
    const controller = new AbortController();
    void readCitation(citation, controller.signal).then(section => {
      if (!controller.signal.aborted) setText(section.text);
    }).catch(() => { if (!controller.signal.aborted) setError('Could not read the source section.'); });
    return () => controller.abort();
  }, [citation, open, text]);

  return <details className="requirement-source" open>
    <summary>{citation.document} · {citation.location}</summary>
    <blockquote>{citation.quote}</blockquote>
    <button className="domain-secondary" onClick={() => { setError(''); setOpen(!open); }} aria-expanded={open}>{open ? 'Hide source section' : 'Read source section'}</button>
    {open && (error ? <p role="alert" className="domain-error">{error}</p> : text ? <pre className="knowledge-source-text">{text}</pre> : <p role="status">Reading source…</p>)}
  </details>;
}

export function DocumentRequirements({ extraction, onSave, onClose, capabilities, jiraConnected, onConnect, initialCandidate }: {
  extraction: Extraction; onSave: (run: Extraction) => void; onClose: () => void;
  capabilities?: RequirementsIntegrations; jiraConnected: boolean; onConnect: () => void; initialCandidate?: string;
}) {
  const [current, setCurrent] = useState(extraction);
  const [items, setItems] = useState(extraction.candidates);
  const [active, setActive] = useState(items.find(item => item.id === initialCandidate)?.id ?? items[0]?.id);
  const [publisher, setPublisher] = useState<PublishSystem>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const candidate = items.find(item => item.id === active);
  const selected = items.filter(item => item.selected).length;
  const dirty = items.some((item, index) => item.text !== current.candidates[index].text || item.selected !== current.candidates[index].selected);

  function update(id: string, value: { text?: string; selected?: boolean }) {
    setMessage('');
    setItems(previous => previous.map(item => item.id === id ? { ...item, ...value } : item));
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const { extraction: saved } = await saveExtraction(current.id, current.version, items.map(({ id, selected, text }) => ({ id, selected, text })));
      setCurrent(saved);
      setItems(saved.candidates);
      onSave(saved);
      setMessage('Review saved.');
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not save this review.'); }
    finally { setBusy(false); }
  }

  if (publisher && capabilities) return <RequirementsPublish extraction={current} system={publisher} capabilities={capabilities}
    jiraConnected={jiraConnected} onConnect={onConnect} onBack={() => setPublisher(undefined)} onClose={onClose} />;

  return <DomainDialog labelledBy="requirements-review-title" onClose={busy ? () => {} : onClose} wide>
    <div className="domain-detail-heading"><span className="domain-key">{extraction.sources.map(doc => doc.name).join(' · ')}</span><button className="domain-icon-button" aria-label="Close review" onClick={onClose} disabled={busy}>×</button></div>
    <h2 id="requirements-review-title">{extraction.title}</h2>
    {candidate ? <><div className="requirement-layout">
      <ul className="requirement-list" aria-label="Requirement candidates">{items.map(item => <li key={item.id}>
        <input type="checkbox" aria-label={`Include ${item.id}`} checked={item.selected} onChange={event => update(item.id, { selected: event.target.checked })} disabled={busy} />
        <button aria-pressed={item.id === active} onClick={() => setActive(item.id)}><span className="domain-key">{item.id}</span><small>{item.verdict}</small></button>
      </li>)}</ul>
      <div className="requirement-evidence">
        <div className="domain-form"><label>Requirement text<textarea rows={4} value={candidate.text} maxLength={1500} disabled={busy} onChange={event => update(candidate.id, { text: event.target.value })} /></label></div>
        {candidate.issue && <p className="domain-warning">{candidate.issue}</p>}
        {candidate.citations.map((citation, index) => <Citation key={candidate.id + ':' + index} citation={citation} />)}
        {candidate.text !== candidate.originalText && <button className="domain-secondary" disabled={busy} onClick={() => update(candidate.id, { text: candidate.originalText })}>Restore original</button>}
      </div>
    </div>
    <div className="domain-dialog-actions requirement-actions">
      <span role="status">{message || `${selected} of ${items.length} selected`}</span>
      {!!capabilities?.jamaDestinations.length && <button className="domain-secondary" onClick={() => setPublisher('jama')} disabled={busy || dirty}>Review for Jama</button>}
      {capabilities?.jira && <button className="domain-secondary" onClick={() => setPublisher('jira')} disabled={busy || dirty}>Review for Jira</button>}
      <button className="domain-primary" onClick={save} disabled={busy || !dirty || items.some(item => !item.text.trim())}>{busy ? 'Saving…' : 'Save review'}</button>
    </div></> : <p>No cited requirements matched the selected source material.</p>}
    {error && <p className="domain-error" role="alert">{error}</p>}
  </DomainDialog>;
}
