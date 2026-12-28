import { useRef, useState, type FormEvent } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { Icon } from '../../components/Icon';
import { documentFigure, getDocumentSharing, joinSharedDocument, updateDocumentSharing, uploadDocument, type DocumentSharing, type KnowledgeDocument } from '../../api/knowledge';

export function DocumentsDialog({ documents, hosted, onUpload, onExtract, onClose }: {
  documents: KnowledgeDocument[]; hosted: boolean; onUpload: (doc: KnowledgeDocument) => void; onExtract: (id: string) => void; onClose: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sharing, setSharing] = useState<{ document: KnowledgeDocument; access: DocumentSharing }>();
  const [joinCode, setJoinCode] = useState('');

  async function upload(event: FormEvent) {
    event.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const { document } = await uploadDocument(file);
      onUpload(document);
      setFile(undefined);
      if (input.current) input.current.value = '';
      setMessage(`${document.name} is ready.`);
    } catch (error) { setError(error instanceof Error ? error.message : 'Could not upload the document.'); }
    finally { setBusy(false); }
  }

  async function manage(document: KnowledgeDocument, action?: 'invite' | 'revoke') {
    setBusy(true); setError('');
    try { setSharing({ document, access: action ? await updateDocumentSharing(document.id, action) : await getDocumentSharing(document.id) }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update document sharing.'); }
    finally { setBusy(false); }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(''); setMessage('');
    try {
      const { document } = await joinSharedDocument(joinCode.trim());
      onUpload(document); setJoinCode(''); setMessage(`${document.name} was added to your documents.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open the shared document.'); }
    finally { setBusy(false); }
  }

  return <DomainDialog labelledBy="documents-title" onClose={busy ? () => {} : onClose} wide>
    <div className="domain-dialog-header"><div className="domain-dialog-logo"><Icon name="book" /></div><button className="domain-icon-button" aria-label="Close documents" onClick={onClose} disabled={busy}>×</button></div>
    <h2 id="documents-title">Documents</h2>
    <p>Upload specifications to cite in chat and requirements.</p>
    <form className="domain-form domain-form-spaced" onSubmit={upload}>
      <label>Document file<input ref={input} type="file" accept=".pdf,.docx,.pptx,.md,.txt" disabled={busy} onChange={event => setFile(event.target.files?.[0])} /></label>
      <small className="knowledge-muted">PDF, Word, PowerPoint, Markdown or text · up to 10 MB</small>
      <div className="domain-dialog-actions"><button className="domain-primary" disabled={!file || busy}>{busy ? 'Reading document…' : 'Upload document'}</button></div>
    </form>
    {message && <p role="status">{message}</p>}
    {error && <p className="domain-error" role="alert">{error}</p>}
    {hosted && <details className="requirement-source"><summary>Join a shared document</summary>
      <form className="domain-inline" onSubmit={join}>
        <input aria-label="Document invite code" value={joinCode} onChange={event => setJoinCode(event.target.value)} maxLength={73} disabled={busy} />
        <button className="domain-secondary" disabled={busy || !joinCode.trim()}>Join</button>
      </form>
    </details>}
    {sharing && <section className="domain-preview-note">
      <div className="domain-detail-heading"><strong>Share {sharing.document.name}</strong><button className="domain-secondary" disabled={busy} onClick={() => setSharing(undefined)}>Done</button></div>
      <p>Signed-in recipients can use the document in chat and extraction. Invite codes expire after seven days.</p>
      {sharing.access.invite && <div className="domain-inline"><input readOnly aria-label="Share code" value={sharing.access.invite} />
        <button className="domain-secondary" onClick={() => void navigator.clipboard.writeText(sharing.access.invite!).then(() => setMessage('Invite code copied.'), () => setError('Select and copy the invite code manually.'))}>Copy code</button></div>}
      <div className="domain-dialog-actions">
        {(sharing.access.invite || sharing.access.count > 0) && <button className="domain-secondary" disabled={busy} onClick={() => void manage(sharing.document, 'revoke')}>Stop sharing</button>}
        {!sharing.access.invite && <button className="domain-secondary" disabled={busy} onClick={() => void manage(sharing.document, 'invite')}>Create invite code</button>}
      </div>
    </section>}
    {documents.length > 0 && <div className="domain-list">
      {documents.map(doc => <section key={doc.id}><div className="domain-static-row knowledge-document-row">
        <span className="domain-list-title">{doc.name}<small>{doc.sectionCount} text {doc.sectionCount === 1 ? 'section' : 'sections'}{doc.shared ? ' · Shared with you' : ''}</small></span>
        {hosted && !doc.shared && <button className="domain-secondary" disabled={busy} onClick={() => void manage(doc)}>Share</button>}
        {doc.sectionCount > 0 && <button className="domain-secondary" disabled={busy} onClick={() => onExtract(doc.id)}>Extract requirements</button>}
      </div>{!!doc.figures?.length && <details className="requirement-source"><summary>{doc.figures.length} {doc.figures.length === 1 ? 'figure' : 'figures'}</summary>
        {doc.figures.map(figure => <figure key={figure.id}><img className="knowledge-figure" loading="lazy" src={documentFigure(doc.id, figure.id)} alt={figure.label} />
          <figcaption>{figure.label}</figcaption></figure>)}
      </details>}</section>)}
    </div>}
  </DomainDialog>;
}
