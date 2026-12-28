const api = '/api/agent/knowledge';

export type KnowledgeDocument = {
  id: string; name: string; createdAt: string; kind: string; characters: number; bytes: number; sectionCount: number; skipped: number;
  shared?: boolean; figures?: { id: string; label: string; mime: string }[];
};
export type RequirementCitation = { document: string; documentId: string; sectionId: string; location: string; path: string; quote: string };
export type RequirementCandidate = {
  id: string; text: string; originalText: string; verdict: 'Ready' | 'Needs clarification';
  issue: string; selected: boolean; citations: RequirementCitation[];
};
type ExtractionState = {
  id: string; title: string; createdAt: string; sources: KnowledgeDocument[]; version: number;
  status: 'running' | 'ready' | 'failed'; error: string | null; progress: { completed: number; total: number };
};
export type ExtractionSummary = ExtractionState & { candidateCount: number };
export type Extraction = ExtractionState & { candidates: RequirementCandidate[] };
type SourceSection = { document: string; label: string; lineStart: number; lineEnd: number; text: string };

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(api + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? 'Could not reach the Knowledge gateway.');
  return data;
}

function body(method: 'POST' | 'PATCH', data: object): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) };
}

export function listDocuments(signal?: AbortSignal) {
  return request<{ documents: KnowledgeDocument[] }>('/documents', { signal });
}
export type DocumentSharing = { count: number; invite: string | null };
export const documentFigure = (id: string, figure: string) => `${api}/documents/${encodeURIComponent(id)}/figures/${encodeURIComponent(figure)}`;
export const getDocumentSharing = (id: string) => request<DocumentSharing>(`/documents/${id}/sharing`);
export const updateDocumentSharing = (id: string, action: 'invite' | 'revoke') => request<DocumentSharing>(`/documents/${id}/sharing`, body('POST', { action }));
export const joinSharedDocument = (code: string) => request<{ document: KnowledgeDocument }>('/documents/join', body('POST', { code }));

export function uploadDocument(file: File) {
  return request<{ document: KnowledgeDocument }>('/documents?' + new URLSearchParams({ name: file.name }), {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file, signal: AbortSignal.timeout(40_000),
  });
}

export function listExtractions(signal?: AbortSignal) {
  return request<{ extractions: ExtractionSummary[] }>('/extractions', { signal });
}

export function startExtraction(input: { title: string; instructions: string; documentIds: string[] }) {
  return request<{ extraction: Extraction }>('/extractions', body('POST', input));
}

export function getExtraction(id: string) {
  return request<{ extraction: Extraction }>('/extractions/' + id);
}

export function retryExtraction(id: string) {
  return request<{ extraction: Extraction }>(`/extractions/${id}/retry`, body('POST', {}));
}

export function saveExtraction(id: string, version: number, candidates: Pick<RequirementCandidate, 'id' | 'text' | 'selected'>[]) {
  return request<{ extraction: Extraction }>('/extractions/' + id, body('PATCH', { version, candidates }));
}

export function readCitation(citation: Pick<RequirementCitation, 'documentId' | 'sectionId'>, signal: AbortSignal) {
  return request<SourceSection>(`/documents/${citation.documentId}/sections/${citation.sectionId}`, { signal });
}

export type RequirementsIntegrations = {
  jama: boolean;
  jira: boolean;
  jamaProjects: { id: string; name: string }[];
  jamaDestinations: { id: string; projectId: string; parentId: string; itemTypeId: string; name: string }[];
};
export type JamaItem = { id: string; projectId: string; key: string; name: string; description: string; url: string };
export type JamaRelationship = { id: string; related: JamaItem; suspect: boolean; type: string };
export type PublishSystem = 'jama' | 'jira';
export type Publication = {
  status: 'running' | 'paused' | 'complete';
  error?: string;
  entries: {
    id: string; title: string; marker: string; status: 'pending' | 'sending' | 'created' | 'failed' | 'uncertain';
    key?: string; url?: string; error?: string;
  }[];
};
export type JiraOptions = {
  site: { id: string; name: string }; project: string;
  epics: { id: string; name: string }[]; children: { id: string; name: string }[];
};

export function getRequirementsIntegrations(signal: AbortSignal) {
  return request<RequirementsIntegrations>('/integrations', { signal });
}
export function searchJama(project: string, q: string, start = 0, signal?: AbortSignal) {
  return request<{ items: JamaItem[]; next: number | null }>('/jama/search?' + new URLSearchParams({ project, q, start: String(start) }), { signal });
}
export function getJamaItem(id: string, signal?: AbortSignal) {
  return request<{ item: JamaItem }>('/jama/items/' + id, { signal });
}
export function getJamaTrace(id: string, direction: 'upstream' | 'downstream', start = 0, signal?: AbortSignal) {
  return request<{ relationships: JamaRelationship[]; next: number | null }>(`/jama/items/${id}/${direction}?start=${start}`, { signal });
}
export function getJiraOptions(project: string) {
  return request<JiraOptions>('/jira/options?' + new URLSearchParams({ project }));
}
export function getPublication(id: string, system: PublishSystem, signal?: AbortSignal) {
  return request<{ batch: Publication | null }>(`/extractions/${id}/publish/${system}`, { signal });
}
export function approvePublication(id: string, system: PublishSystem, data: object) {
  return request<{ batch: Publication }>(`/extractions/${id}/publish/${system}`, body('POST', data));
}
export function resumePublication(id: string, system: PublishSystem, action: 'retry' | 'reconcile', data = {}) {
  return request<{ batch: Publication }>(`/extractions/${id}/publish/${system}/${action}`, body('POST', data));
}
