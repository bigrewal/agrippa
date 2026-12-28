import { useEffect, useState, type FormEvent } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import { Icon } from '../../components/Icon';
import { getJamaItem, getJamaTrace, searchJama, type JamaItem, type JamaRelationship, type RequirementsIntegrations } from '../../api/knowledge';

type Direction = 'upstream' | 'downstream';

export function JamaSource({ projects, onClose }: { projects: RequirementsIntegrations['jamaProjects']; onClose: () => void }) {
  const [project, setProject] = useState(projects[0]?.id ?? '');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ project: string; query: string }>();
  const [items, setItems] = useState<JamaItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [history, setHistory] = useState<JamaItem[]>([]);
  const [direction, setDirection] = useState<Direction>('downstream');
  const [relationships, setRelationships] = useState<JamaRelationship[]>([]);
  const [traceNext, setTraceNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [tracing, setTracing] = useState(false);
  const [error, setError] = useState('');
  const active = history.at(-1);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setTracing(true);
    setRelationships([]);
    setTraceNext(null);
    setError('');
    void getJamaTrace(active.id, direction, 0, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setRelationships(result.relationships);
      setTraceNext(result.next);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason.message);
    }).finally(() => { if (!controller.signal.aborted) setTracing(false); });
    return () => controller.abort();
  }, [active, direction]);

  async function find(input: { project: string; query: string }, offset = 0) {
    setBusy(true);
    setError('');
    setSearch(input);
    if (!offset) { setItems([]); setNext(null); }
    try {
      const result = await searchJama(input.project, input.query, offset);
      setItems(previous => offset ? [...previous, ...result.items] : result.items);
      setNext(result.next);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not search Jama.'); }
    finally { setBusy(false); }
  }

  async function open(item: JamaItem) {
    setBusy(true);
    setError('');
    try {
      const result = await getJamaItem(item.id);
      setHistory(previous => [...previous, result.item]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not read the Jama item.'); }
    finally { setBusy(false); }
  }

  async function moreTrace() {
    if (!active || traceNext === null) return;
    setBusy(true);
    setError('');
    try {
      const result = await getJamaTrace(active.id, direction, traceNext);
      setRelationships(previous => [...previous, ...result.relationships]);
      setTraceNext(result.next);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load more relationships.'); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (project && query.trim() && !busy) void find({ project, query: query.trim() });
  }

  return <DomainDialog labelledBy="jama-title" onClose={onClose} wide>
    <div className="domain-dialog-header">
      <div className="domain-dialog-logo"><Icon name="ticket" /></div>
      <button className="domain-icon-button" aria-label="Close Jama" onClick={onClose}>×</button>
    </div>
    {active ? <>
      <div className="requirements-toolbar">
        <button className="domain-secondary" disabled={busy} onClick={() => { setError(''); setHistory(previous => previous.slice(0, -1)); }}>
          {history.length > 1 ? 'Back to previous item' : 'Back to results'}
        </button>
        <a className="requirements-link" href={active.url} target="_blank" rel="noreferrer">Open in Jama ↗</a>
      </div>
      <h2 id="jama-title">{active.name}</h2>
      <span className="domain-key">{active.key}</span>
      {active.description && <p className="requirements-item-description">{active.description}</p>}
      <div className="domain-tabs knowledge-tabs" role="group" aria-label="Relationship direction">
        {(['upstream', 'downstream'] as const).map(value => <button key={value} aria-pressed={direction === value} disabled={busy}
          onClick={() => setDirection(value)}>{value === 'upstream' ? 'Upstream' : 'Downstream'}</button>)}
      </div>
      {tracing ? <p role="status">Loading relationships…</p> : !relationships.length && !error && <p>No visible {direction} relationships on this page.</p>}
      <div className="domain-list requirements-results">{relationships.map(link => <button className="domain-list-row" key={link.id} disabled={busy} onClick={() => void open(link.related)}>
        <span className="domain-key">{link.related.key}</span><span className="domain-list-title">{link.related.name}{link.type && <small>{link.type}</small>}</span>
        {link.suspect && <small className="requirements-suspect">Suspect</small>}
      </button>)}</div>
      {traceNext !== null && <button className="domain-secondary" disabled={busy} onClick={() => void moreTrace()}>Load more relationships</button>}
    </> : <>
      <h2 id="jama-title">Search Jama</h2>
      <form className="domain-form requirements-search" onSubmit={submit}>
        <label>Project<select value={project} onChange={event => setProject(event.target.value)} disabled={busy}>
          {projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Search<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Requirement text or key" maxLength={160} disabled={busy} /></label>
        <button className="domain-primary" disabled={busy || !project || !query.trim()}>{busy ? 'Loading…' : 'Search'}</button>
      </form>
      {search && !busy && !items.length && !error && <p>No matching requirements.</p>}
      <div className="domain-list requirements-results">{items.map(item => <button className="domain-list-row" key={item.id} disabled={busy} onClick={() => void open(item)}>
        <span className="domain-key">{item.key}</span><span>{item.name}</span>
      </button>)}</div>
      {search && next !== null && <button className="domain-secondary" disabled={busy} onClick={() => void find(search, next)}>Load more results</button>}
    </>}
    {error && <p className="domain-error" role="alert">{error}</p>}
  </DomainDialog>;
}
