import { useState } from 'react';

import type { ChangedFile } from './diff';
import type { WorkspaceRepository } from '../../api/agent';

export function ChangesCard({ files, onReview }: { files: ChangedFile[]; onReview: (path?: string) => void }) {
  if (!files.length) return null;
  return <div className="changes-card"><div className="changes-card-heading"><span>{files.length} {files.length === 1 ? 'file' : 'files'} changed</span><button onClick={() => onReview()}>Review</button></div>
    {files.map(file => <button className="changes-card-file" key={file.path} onClick={() => onReview(file.path)}><span className="file-symbol">≡</span><span className="file-path">{file.path}</span><span className="diff-add">{file.additions ? `+${file.additions}` : ''}</span><span className="diff-remove">{file.deletions ? `−${file.deletions}` : ''}</span></button>)}
  </div>;
}

export function ChangeReview({ files, running, loading, error, applied, applying, onApply, onPublish, pendingPublication, pullRequest, onClose, onRefresh, sessionId, focusedPath, repositories, primaryRepository, repositoryId, onRepositoryChange }: {
  files: ChangedFile[]; running: boolean; loading: boolean; error: string; applied: boolean; applying: boolean;
  onApply?: () => void; onPublish?: () => void; pendingPublication: boolean; pullRequest?: { url: string; number: number };
  onClose: () => void; onRefresh: () => void; sessionId: string; focusedPath: string | null;
  repositories: WorkspaceRepository[]; primaryRepository: string; repositoryId?: string; onRepositoryChange: (id: string) => void;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const selected = repositories.find(repo => repo.id === repositoryId);
  const patchQuery = repositoryId ? '?' + new URLSearchParams({ repository: repositoryId }) : '';
  function toggle(path: string) { setClosed(previous => { const next = new Set(previous); if (next.has(path)) next.delete(path); else next.add(path); return next; }); }
  return <aside className="changes-pane" aria-label="Changes">
    <header className="changes-tabs"><span className="changes-tab">± &nbsp;Changes</span><div className="changes-actions"><button onClick={onRefresh} title="Refresh changes" aria-label="Refresh changes">↻</button><button onClick={onClose} title="Close changes" aria-label="Close changes">×</button></div></header>
    {repositories.length > 0 && <label className="changes-repository">
      <span>Repository</span>
      <select aria-label="Review repository" value={repositoryId ?? ''} disabled={applying} onChange={event => onRepositoryChange(event.target.value)}>
        <option value="">{primaryRepository || 'Primary repository'}</option>
        {repositories.map(repo => <option key={repo.id} value={repo.id}>{repo.repository}</option>)}
      </select>
    </label>}
    <div className="changes-toolbar">
      <span>⑂ &nbsp;{selected?.branch ?? 'All changes'} {running && '· Updating'}</span>
      <div className="changes-toolbar-actions">
        {files.length > 0 && !loading && !error && (!repositoryId || !running) && <a href={`/api/agent/sessions/${sessionId}/patch${patchQuery}`} download={selected ? `${selected.repository.split('/').at(-1)}.patch` : 'agrippa-changes.patch'}>Download patch</a>}
        {pullRequest ? <a href={pullRequest.url} target="_blank" rel="noreferrer">Open PR #{pullRequest.number} ↗</a>
          : onPublish ? <button className="apply-changes" disabled={(!pendingPublication && (!files.length || !!error || loading)) || running || applying} onClick={onPublish}>{pendingPublication ? 'Resume draft PR' : 'Create draft PR'}</button>
          : onApply && <button className="apply-changes" disabled={!files.length || running || loading || applying || applied} onClick={onApply}>{applying ? 'Applying…' : applied ? 'Applied' : 'Apply changes'}</button>}
      </div>
    </div>
    {error && <div className="changes-error" role="alert">{error}</div>}
    {applied && <div className="changes-success" role="status">Changes applied to the original repository.</div>}
    <div className="changes-scroll">{!files.length ? <div className="changes-empty"><span className="changes-empty-icon">▤</span><strong>{loading ? 'Loading changes…' : 'No changes yet'}</strong><span>Changes made in this workspace will appear here</span></div> : files.map(file => <section className="changed-file" key={file.path} id={focusedPath === file.path ? 'focused-change' : undefined}>
      <button className="changed-file-heading" onClick={() => toggle(file.path)} aria-expanded={!closed.has(file.path)}><span className="file-symbol">≡</span><span className="file-path">{file.path}</span><span className="diff-add">{file.additions ? `+${file.additions}` : ''}</span><span className="diff-remove">{file.deletions ? `−${file.deletions}` : ''}</span><span className="file-status">{file.status}</span></button>
      {!closed.has(file.path) && <div className="diff-lines">{file.lines.map((line, index) => <div className={`diff-line ${line.kind}`} key={index}><span className="diff-number">{line.old ?? ''}</span><span className="diff-number">{line.current ?? ''}</span><code>{line.text || ' '}</code></div>)}</div>}
    </section>)}</div>
  </aside>;
}
