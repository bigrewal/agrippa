import { useEffect, useState, type FormEvent } from 'react';
import { DomainDialog } from '../../components/DomainDialog';
import {
  approvePublication, getJiraOptions, getPublication, resumePublication,
  type Extraction, type JiraOptions, type Publication, type PublishSystem, type RequirementsIntegrations,
} from '../../api/knowledge';

export function RequirementsPublish({ extraction, system, capabilities, jiraConnected, onConnect, onBack, onClose }: {
  extraction: Extraction; system: PublishSystem; capabilities: RequirementsIntegrations; jiraConnected: boolean;
  onConnect: () => void; onBack: () => void; onClose: () => void;
}) {
  const jama = system === 'jama';
  const name = jama ? 'Jama' : 'Jira';
  const maxTitle = jama ? 150 : 255;
  const [drafts, setDrafts] = useState(() => extraction.candidates.filter(item => item.selected).map(item => ({
    ...item, include: true, description: item.text, title: item.text.split('\n')[0].slice(0, maxTitle),
  })));
  const [destination, setDestination] = useState('');
  const [project, setProject] = useState('');
  const [options, setOptions] = useState<JiraOptions>();
  const [epicType, setEpicType] = useState('');
  const [childType, setChildType] = useState('');
  const [epicTitle, setEpicTitle] = useState(extraction.title.slice(0, 255));
  const [epicDescription, setEpicDescription] = useState('');
  const [batch, setBatch] = useState<Publication | null>();
  const [readAttempt, setReadAttempt] = useState(0);
  const [resultKey, setResultKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = batch?.status === 'running';
  const uncertain = batch?.entries.find(item => item.status === 'uncertain');
  const selected = drafts.filter(item => item.include);
  const targetReady = jama ? !!destination : !!(options && epicType && childType && epicTitle.trim());
  const eligible = targetReady && !!selected.length && selected.length <= 50 && selected.every(item => item.title.trim() && (jama || item.description.trim()));

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await getPublication(extraction.id, system, controller.signal);
        if (!controller.signal.aborted) setBatch(result.batch);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load publishing results.');
      }
    }
    void load();
    const timer = running ? window.setInterval(() => void load(), 1500) : undefined;
    return () => { controller.abort(); if (timer) window.clearInterval(timer); };
  }, [extraction.id, system, running, readAttempt]);

  async function loadProject() {
    setBusy(true);
    setError('');
    try {
      const result = await getJiraOptions(project.trim().toUpperCase());
      setOptions(result);
      setEpicType(result.epics.find(item => item.name === 'Epic')?.id ?? result.epics[0]?.id ?? '');
      setChildType(result.children.find(item => item.name === 'Story')?.id ?? result.children.find(item => item.name === 'Task')?.id ?? result.children[0]?.id ?? '');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not load the Jira project.'); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!eligible || busy) return;
    setBusy(true);
    setError('');
    try {
      const items = selected.map(({ id, title, description }) => ({ id, title, ...(jama ? {} : { description }) }));
      const target = jama ? { destination } : { project: options?.project, siteId: options?.site.id, epicType, childType, epicTitle, epicDescription };
      const result = await approvePublication(extraction.id, system, { version: extraction.version, items, ...target });
      setBatch(result.batch);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not start publishing.');
      setReadAttempt(value => value + 1);
    } finally { setBusy(false); }
  }

  async function resume() {
    setBusy(true);
    setError('');
    try {
      const result = await resumePublication(extraction.id, system, uncertain ? 'reconcile' : 'retry',
        uncertain ? { id: uncertain.id, key: resultKey } : {});
      setBatch(result.batch);
      setResultKey('');
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not update publishing.'); }
    finally { setBusy(false); }
  }

  return <DomainDialog labelledBy="requirements-publish-title" wide onClose={busy ? () => {} : onClose}>
    <div className="domain-detail-heading">
      <button className="domain-secondary" type="button" disabled={busy} onClick={onBack}>‹ Requirements</button>
      <button className="domain-icon-button" type="button" aria-label="Close publishing" disabled={busy} onClick={onClose}>×</button>
    </div>
    <h2 id="requirements-publish-title">{batch ? name + ' publishing' : jama ? 'Review Jama items' : 'Review Jira Epic and issues'}</h2>
    <p>{extraction.title}</p>
    {error && <p className="domain-error" role="alert">{error}</p>}
    {batch === undefined && (error ? <button className="domain-secondary" onClick={() => { setError(''); setReadAttempt(value => value + 1); }}>Reload</button> : <p role="status">Loading review…</p>)}
    {batch ? <>
      <div className="domain-list requirements-results">
        {batch.entries.map(entry => <div className="domain-static-row" key={entry.id}>
          <span className="domain-key">{entry.id === 'EPIC' ? 'Epic' : entry.id}</span>
          <span className="domain-list-title">{entry.title}{entry.error && <small className="domain-error">{entry.error}</small>}</span>
          {entry.url && entry.key ? <a className="requirements-link" href={entry.url} target="_blank" rel="noreferrer">{entry.key} ↗</a>
            : <small className="knowledge-muted">{({ pending: 'Pending', sending: 'Creating…', created: 'Created', failed: 'Needs attention', uncertain: 'Unconfirmed' })[entry.status]}</small>}
        </div>)}
      </div>
      {batch.error && <p role="alert" className="domain-error">{batch.error}</p>}
      {uncertain && <form className="domain-form" onSubmit={event => { event.preventDefault(); if (resultKey.trim() && !busy) void resume(); }}>
        <p>Find this reference in {name} to confirm the item was created.</p>
        <code className="requirements-reference">{uncertain.marker}</code>
        <label>{jama ? 'Jama item ID' : 'Jira issue key'}<input value={resultKey} onChange={event => setResultKey(event.target.value)} disabled={busy} required /></label>
        <div className="domain-dialog-actions"><button className="domain-primary" disabled={busy || !resultKey.trim()}>Confirm existing item</button></div>
      </form>}
      <div className="domain-dialog-actions requirement-actions">
        <span role="status">{batch.entries.filter(item => item.status === 'created').length} of {batch.entries.length} created</span>
        {!jama && !jiraConnected && <button className="domain-secondary" onClick={onConnect}>Connect Atlassian</button>}
        {batch.status === 'paused' && !uncertain && <button className="domain-primary" disabled={busy || (!jama && !jiraConnected)} onClick={() => void resume()}>Resume publishing</button>}
        {batch.status !== 'paused' && <button className="domain-secondary" disabled={busy} onClick={onClose}>{running ? 'Close and continue' : 'Done'}</button>}
      </div>
    </> : batch === null && <form className="domain-form requirements-publish-form" onSubmit={submit}>
      {jama ? <label>Destination<select value={destination} disabled={busy} onChange={event => setDestination(event.target.value)} required>
        <option value="">Choose a Jama destination</option>
        {capabilities.jamaDestinations.map(item => <option key={item.id} value={item.id}>{capabilities.jamaProjects.find(project => project.id === item.projectId)?.name} · {item.name}</option>)}
      </select></label> : jiraConnected ? <>
        <div className="requirements-project">
          <label>Jira project<input value={project} disabled={busy} maxLength={20} placeholder="Project key" onChange={event => { setProject(event.target.value); setOptions(undefined); }} /></label>
          <button className="domain-secondary" type="button" disabled={busy || !project.trim()} onClick={() => void loadProject()}>Load issue types</button>
        </div>
        {options && <>
          <p className="knowledge-muted">{options.site.name} · {options.project}</p>
          <div className="requirements-type-grid">
            <label>Epic issue type<select value={epicType} disabled={busy} onChange={event => setEpicType(event.target.value)} required>
              <option value="">Choose an Epic type</option>{options.epics.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <label>Child issue type<select value={childType} disabled={busy} onChange={event => setChildType(event.target.value)} required>
              <option value="">Choose a child type</option>{options.children.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
          </div>
          {(!options.epics.length || !options.children.length) && <p className="domain-warning">This account needs permission to create both an Epic and a child issue in the project.</p>}
          <label>Epic title<input value={epicTitle} maxLength={255} onChange={event => setEpicTitle(event.target.value)} disabled={busy} required /></label>
          <label>Epic description<textarea value={epicDescription} maxLength={3000} onChange={event => setEpicDescription(event.target.value)} disabled={busy} rows={2} /></label>
        </>}
      </> : <div className="requirements-toolbar"><p>Connect Atlassian with Jira write access to choose a project.</p><button className="domain-secondary" type="button" onClick={onConnect}>Connect Atlassian</button></div>}
      <fieldset className="requirements-drafts" disabled={busy}>
        <legend>{jama ? 'Jama items' : 'Child issues'}</legend>
        {drafts.length === 0 && <p>Select and save requirements in the extraction review.</p>}
        {drafts.map(item => <div className="requirements-draft" key={item.id}>
          <div className="requirements-draft-controls">
            <input type="checkbox" checked={item.include} aria-label={'Include ' + item.id}
              onChange={event => setDrafts(current => current.map(draft => draft.id === item.id ? { ...draft, include: event.target.checked } : draft))} />
            <span className="domain-key">{item.id}</span>
            <input aria-label={item.id + ' title'} maxLength={maxTitle} value={item.title} disabled={!item.include}
              onChange={event => setDrafts(current => current.map(draft => draft.id === item.id ? { ...draft, title: event.target.value } : draft))} />
          </div>
          <details className="requirement-source">
            <summary>{jama ? 'Requirement and citations' : 'Description and citations'}</summary>
            {jama ? <p>{item.text}</p> : <label>Issue description<textarea aria-label={item.id + ' description'} rows={3} value={item.description} maxLength={3000}
              disabled={!item.include} onChange={event => setDrafts(current => current.map(draft => draft.id === item.id ? { ...draft, description: event.target.value } : draft))} /></label>}
            {item.citations.map((cite, index) => <blockquote key={index}>{cite.document} · {cite.location}<br />{cite.quote}</blockquote>)}
          </details>
        </div>)}
      </fieldset>
      <div className="domain-dialog-actions requirement-actions">
        <span role="status">{selected.length > 50 ? 'Select up to 50 requirements' : `${selected.length} ${jama ? (selected.length === 1 ? 'item' : 'items') : (selected.length === 1 ? 'child issue' : 'child issues')} selected`}</span>
        <button type="button" className="domain-secondary" disabled={busy} onClick={onBack}>Back</button>
        <button className="domain-primary" disabled={busy || !eligible || (!jama && !jiraConnected)}>{busy ? 'Working…' : jama ? 'Create Jama items' : 'Create Epic and issues'}</button>
      </div>
    </form>}
  </DomainDialog>;
}
