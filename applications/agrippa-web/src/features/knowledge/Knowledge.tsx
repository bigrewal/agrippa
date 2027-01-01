import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Icon } from '../../components/Icon';
import { RequirementsReview } from './RequirementsReview';
import { DomainDialog } from '../../components/DomainDialog';
import { DocumentsDialog } from './DocumentsDialog';
import { DocumentRequirements, ExtractionForm } from './DocumentRequirements';
import { JamaSource } from './JamaSource';
import { getRequirementsIntegrations, getExtraction, listDocuments, listExtractions, retryExtraction, type Extraction, type ExtractionSummary, type KnowledgeDocument, type RequirementsIntegrations } from '../../api/knowledge';
import { AtlassianConnection, getAtlassianConnection, type Connection } from './AtlassianConnection';
import { FeatureGuide } from '../onboarding/FeatureGuide';
import { knowledgeGuide } from '../onboarding/featureGuides';

const sources = [
  { name: 'Confluence', icon: 'book', description: 'Find pages and bring documentation into your work.' },
  { name: 'CodeSense', icon: 'code', description: 'Explore indexed repositories and ask deeper code questions.' },
  { name: 'Documents', icon: 'book', description: 'Upload specifications and cite them in requirements.' },
  { name: 'Jama Connect', icon: 'ticket', description: 'Find requirements and maintain traceability.' },
];
type Source = typeof sources[number];

export function Knowledge({ hosted = false }: { hosted?: boolean }) {
  const [tab, setTab] = useState<'Sources' | 'Requirements'>('Sources');
  const [params, setParams] = useSearchParams();
  const callback = params.get('atlassian');
  const connectAtlassian = params.get('connect') === 'atlassian';
  const linkedRun = params.get('extraction');
  const linkedCandidate = params.get('candidate') ?? undefined;
  const [integrations, setIntegrations] = useState<RequirementsIntegrations>();
  const [selected, setSelected] = useState<Source | null>(() => callback || connectAtlassian ? sources[0] : null);
  const [connection, setConnection] = useState<Connection>();
  const [connectionError, setConnectionError] = useState('');
  useEffect(() => {
    if (hosted && !integrations?.jira) return;
    const controller = new AbortController();
    void getAtlassianConnection(controller.signal).then(setConnection).catch(() => {
      if (!controller.signal.aborted) setConnectionError('Could not load the Atlassian connection.');
    });
    return () => controller.abort();
  }, [hosted, integrations?.jira]);
  useEffect(() => {
    if (connectAtlassian) setSelected(sources[0]);
  }, [connectAtlassian]);

  function closeSource() {
    setSelected(null);
    if (callback || connectAtlassian) setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete('atlassian');
      next.delete('connect');
      return next;
    }, { replace: true });
  }
  const [reviewing, setReviewing] = useState(false);
  const [requirements, setRequirements] = useState(false);
  const [documents, setDocuments] = useState<KnowledgeDocument[]>();
  const [initialDocument, setInitialDocument] = useState<string>();
  const [runs, setRuns] = useState<ExtractionSummary[]>([]);
  const [activeRun, setActiveRun] = useState<Extraction>();
  const [busyRun, setBusyRun] = useState('');
  const [knowledgeError, setKnowledgeError] = useState('');
  const [loadDocuments, setLoadDocuments] = useState(0);
  const documentsReady = !!documents;
  const running = runs.some(run => run.status === 'running');

  useEffect(() => {
    const controller = new AbortController();
    void listDocuments(controller.signal).then(result => {
      if (!controller.signal.aborted) setDocuments(result.documents);
    }).catch(() => {
      if (!controller.signal.aborted) setKnowledgeError('Could not load Knowledge documents.');
    });
    return () => controller.abort();
  }, [loadDocuments]);

  useEffect(() => {
    if (!documentsReady) return;
    const controller = new AbortController();
    void getRequirementsIntegrations(controller.signal).then(result => {
      if (!controller.signal.aborted) setIntegrations(result);
    }).catch(() => { if (!controller.signal.aborted) setKnowledgeError('Could not load Knowledge integrations.'); });
    return () => controller.abort();
  }, [documentsReady]);

  useEffect(() => {
    if (!documentsReady || !linkedRun || !/^[a-f0-9-]{36}$/.test(linkedRun)) return;
    let cancelled = false;
    setTab('Requirements');
    void getExtraction(linkedRun).then(({ extraction }) => {
      if (!cancelled && extraction.status === 'ready') setActiveRun(extraction);
    }).catch(() => { if (!cancelled) setKnowledgeError('This extraction could not be opened for your account.'); });
    return () => { cancelled = true; };
  }, [documentsReady, linkedRun]);

  useEffect(() => {
    if (!documentsReady || tab !== 'Requirements') return;
    const controller = new AbortController();
    async function refresh() {
      try {
        const { extractions } = await listExtractions(controller.signal);
        if (!controller.signal.aborted) setRuns(extractions);
      } catch {
        if (!controller.signal.aborted) setKnowledgeError('Could not load extractions.');
      }
    }
    void refresh();
    const timer = running ? window.setInterval(() => void refresh(), 1250) : undefined;
    return () => { controller.abort(); if (timer !== undefined) window.clearInterval(timer); };
  }, [documentsReady, tab, running]);

  function newExtraction(documentId?: string) {
    setSelected(null);
    setTab('Requirements');
    setInitialDocument(documentId);
    setRequirements(true);
  }

  function record(run: Extraction) {
    const { candidates, ...metadata } = run;
    setRuns(current => [{ ...metadata, candidateCount: candidates.length }, ...current.filter(item => item.id !== run.id)]);
  }

  async function openRun(run: ExtractionSummary) {
    if (busyRun) return;
    setBusyRun(run.id);
    setKnowledgeError('');
    try {
      if (run.status === 'failed') record((await retryExtraction(run.id)).extraction);
      else setActiveRun((await getExtraction(run.id)).extraction);
    } catch (error) { setKnowledgeError(error instanceof Error ? error.message : 'Could not open this extraction.'); }
    finally { setBusyRun(''); }
  }

  function closeReview() {
    setActiveRun(undefined);
    if (linkedRun) setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete('extraction');
      next.delete('candidate');
      return next;
    }, { replace: true });
  }

  function sourceStatus(source: Source) {
    if (source.name === 'Jama Connect' && integrations?.jama) return 'Available';
    if (source.name === 'Documents') return documents ? `${documents.length} ${documents.length === 1 ? 'document' : 'documents'}` : '';
    if (source.name === 'Confluence' && connection?.state === 'connected') return 'Connected';
    if (source.name === 'Confluence' && connection?.state === 'select-site') return 'Choose site';
    return 'Not connected';
  }
  const [query, setQuery] = useState('');
  const visible = sources.filter(source => (!hosted || source.name === 'Documents' || (source.name === 'Jama Connect' && integrations?.jama) ||
    (source.name === 'Confluence' && integrations?.jira)) && `${source.name} ${source.description} ${source.name === 'Confluence' ? 'Atlassian Jira' : ''}`.toLowerCase().includes(query.toLowerCase()));
  return <div className="domain-view"><div className="domain-heading"><div><h1>Knowledge</h1><p>Manage sources for chat and extract requirements from documents.</p></div>{tab === 'Requirements' && <button className="domain-primary" onClick={() => newExtraction()} disabled={!documentsReady}><Icon name="plus" /> New extraction</button>}</div>
    <FeatureGuide items={knowledgeGuide(hosted)} />
    <div className="domain-tabs knowledge-tabs" role="tablist" aria-label="Knowledge sections">{(['Sources', 'Requirements'] as const).map(item => <button key={item} data-tour={item === 'Sources' ? 'knowledge' : undefined}
      role="tab" aria-selected={tab === item} onClick={() => setTab(item)}>{item}</button>)}</div>
    {knowledgeError && <p role="alert" className="domain-error">{knowledgeError} {!documentsReady && <button className="domain-secondary" onClick={() => { setKnowledgeError(''); setLoadDocuments(n => n + 1); }}>Retry</button>}</p>}
    {tab === 'Sources' ? <><div className="domain-panel-heading knowledge-heading"><div><h2>Sources</h2><p>Choose where Agrippa can find context for your work.</p></div><div className="ticket-search"><Icon name="search" /><input aria-label="Filter sources" placeholder="Filter sources" value={query} onChange={event => setQuery(event.target.value)} /></div></div>
      <div className="source-grid">{visible.map(source => <button className="source-card" key={source.name} onClick={() => setSelected(source)} disabled={source.name === 'Documents' && !documentsReady}><span className="source-card-icon"><Icon name={source.icon} /></span><span className="source-card-title">{hosted && source.name === 'Confluence' ? 'Atlassian' : source.name} <small>{sourceStatus(source)}</small></span><span className="source-card-description">{hosted && source.name === 'Confluence' ? 'Connect your Jira account for reviewed publishing.' : source.description}</span><span className="source-card-action">{source.name === 'Jama Connect' && integrations?.jama ? 'Search requirements' : 'View details'} <span>›</span></span></button>)}</div>{!visible.length && <div className="planning-empty">No matching sources.</div>}
    </> : runs.length ? <div className="domain-list">
      {runs.map(run => <div className="domain-static-row" key={run.id}>
        <span className="domain-list-title">{run.title}<small>{run.sources.map(doc => doc.name).join(', ')}</small>
          {run.status === 'failed' && <small className="domain-error">{run.error}</small>}</span>
        {run.status === 'running' ? <span className="knowledge-muted" role="status">Reading sources · {run.progress.completed} / {run.progress.total} batches</span>
          : <button className="domain-secondary" disabled={!!busyRun} onClick={() => void openRun(run)}>
            {run.status === 'failed' ? 'Retry' : `Review ${run.candidateCount} ${run.candidateCount === 1 ? 'candidate' : 'candidates'}`}
          </button>}
      </div>)}
    </div> : <div className="domain-empty"><div className="domain-empty-icon"><Icon name="ticket" /></div><h2>Turn source material into requirements</h2><p>Extract candidates from uploaded documents and review their source citations.</p>
      {!hosted && <button className="domain-secondary" onClick={() => setReviewing(true)}>Review example extraction</button>}
    </div>}
    {reviewing && <RequirementsReview onClose={() => setReviewing(false)} />}
    {selected && (selected.name === 'Confluence'
      ? <AtlassianConnection connection={connection} callback={callback} loadError={connectionError} onClose={closeSource} jiraPublishing={!!integrations?.jira} hosted={hosted} />
      : selected.name === 'Documents'
        ? <DocumentsDialog documents={documents ?? []} hosted={hosted} onUpload={doc => setDocuments(previous => [doc, ...(previous ?? []).filter(item => item.id !== doc.id)])} onExtract={newExtraction} onClose={closeSource} />
        : selected.name === 'Jama Connect' && integrations?.jama
          ? <JamaSource projects={integrations.jamaProjects} onClose={closeSource} />
          : <SourceDialog source={selected} onClose={closeSource} />)}
    {requirements && <ExtractionForm documents={documents?.filter(doc => doc.sectionCount > 0) ?? []} initialId={initialDocument} onStart={run => { record(run); setRequirements(false); }}
      onDocuments={() => { setRequirements(false); setSelected(sources[2]); }} onClose={() => setRequirements(false)} />}
    {activeRun && <DocumentRequirements key={activeRun.id} extraction={activeRun} onSave={record} onClose={closeReview} capabilities={integrations} initialCandidate={linkedCandidate}
      jiraConnected={connection?.state === 'connected' && !!connection.jiraWrite}
      onConnect={() => { closeReview(); setSelected(sources[0]); }} />}

  </div>;
}

function SourceDialog({ source, onClose }: { source: Source; onClose: () => void }) {
  return <DomainDialog labelledBy="source-title" onClose={onClose}>
    <div className="domain-dialog-header"><div className="domain-dialog-logo"><Icon name={source.icon} /></div><button className="domain-icon-button" aria-label="Close source details" onClick={onClose}>×</button></div>
    <h2 id="source-title">{source.name}</h2><p>{source.description}</p><div className="domain-preview-note"><span>Not connected</span> This source will be available when its integration is ready.</div>
    <div className="import-preview"><strong>What you’ll be able to do</strong><p>{source.name === 'Jama Connect' ? 'Search requirements, review their source and trace them to related work.' : 'Find relevant code across indexed repositories and use it as context.'}</p></div>
    <div className="domain-dialog-actions"><button className="domain-secondary" onClick={onClose}>Close</button><button className="domain-primary" disabled>Connect</button></div>
  </DomainDialog>;
}

