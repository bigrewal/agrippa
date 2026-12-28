import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AtlassianError } from './atlassian.mjs';
import { KnowledgeError, readDocument, textLimit } from './document-source.mjs';
import { DocumentSharing } from './document-sharing.mjs';

export const knowledgePath = '/api/agent/knowledge';
const uuid = /^[a-f0-9-]{36}$/;
const batchLimit = 10_000;
const maxExtractions = 100;
const maxDocuments = 50;

function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function save(path, data) {
  const temp = path + '.new';
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
  renameSync(temp, path);
}

function list(directory) {
  try {
    return readdirSync(directory).filter(name => /^[a-f0-9-]{36}\.json$/.test(name))
      .map(name => read(join(directory, name))).filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function requireText(value, label, max, optional = false) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || (!optional && !value.trim())) {
    throw new KnowledgeError(`${label} must contain ${optional ? 'at most' : '1 to'} ${max} characters.`);
  }
  return value.trim();
}

function docView({ sections, ...meta }) { return { ...meta, sectionCount: sections.length }; }
function runView({ candidates, ...meta }) { return { ...meta, candidateCount: candidates.length }; }

function createBatches(documents) {
  const batches = [];
  const citations = new Map();
  let batch = [], size = 0;
  for (const document of documents) {
    for (const section of document.sections) {
      if (batch.length && size + section.text.length > batchLimit) {
        batches.push(batch);
        batch = [];
        size = 0;
      }
      const sourceId = 'S' + (citations.size + 1);
      const location = section.label + ' · lines ' + section.lineStart + '–' + section.lineEnd;
      const path = `${knowledgePath}/documents/${document.id}/sections/${section.id}`;
      citations.set(sourceId, { document: document.name, documentId: document.id, sectionId: section.id, location, path });
      batch.push({ sourceId, document: document.name, location, text: section.text });
      size += section.text.length;
    }
  }
  if (batch.length) batches.push(batch);
  return { batches, citations };
}

export class Knowledge {
  #parsing = 0;
  #jobs = new Map();

  constructor(root, runAgent, python, publishing, { hosted = false, semantic } = {}) {
    this.root = root;
    this.runAgent = runAgent;
    this.python = python;
    this.publishing = publishing;
    this.sharing = hosted ? new DocumentSharing(join(root, 'sharing')) : null;
    this.semantic = semantic;
  }

  documentFile(owner, id) { return join(this.root, owner, 'documents', id + '.json'); }

  documentOwner(reader, id) {
    if (!reader || typeof id !== 'string' || !uuid.test(id)) return null;
    if (existsSync(this.documentFile(reader, id))) return reader;
    return this.sharing?.ownerFor(id, reader) ?? null;
  }

  canRead(reader, id) { return !!this.documentOwner(reader, id); }

  getDocument(reader, id) {
    const owner = this.documentOwner(reader, id);
    return owner ? read(this.documentFile(owner, id)) : null;
  }

  documents(reader) {
    const privateDocs = list(join(this.root, reader, 'documents'));
    const shared = (this.sharing?.list(reader) ?? []).map(grant => read(this.documentFile(grant.owner, grant.id))).filter(Boolean);
    return [...privateDocs, ...shared.map(doc => ({ ...doc, shared: true }))].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  listDocuments(owner) {
    return this.documents(owner).map(docView);
  }

  readSection(owner, documentId, sectionId) {
    const document = this.getDocument(owner, documentId);
    const section = document?.sections.find(item => item.id === sectionId);
    if (!section) throw new KnowledgeError('Source section not found.', 404);
    return { document: document.name, ...section };
  }

  figures(reader, documentId) {
    const document = this.getDocument(reader, documentId);
    if (!document) throw new KnowledgeError('Document not found.', 404);
    return { title: document.name, figures: document.figures ?? [] };
  }

  readFigure(reader, documentId, figureId) {
    if (typeof figureId !== 'string' || !/^\d{1,2}$/.test(figureId)) throw new KnowledgeError('Figure not found.', 404);
    const owner = this.documentOwner(reader, documentId);
    const document = owner && read(this.documentFile(owner, documentId));
    const figure = document?.figures?.find(item => item.id === figureId);
    if (!figure) throw new KnowledgeError('Figure not found.', 404);
    return { ...figure, title: document.name, contents: readFileSync(join(this.root, owner, 'figures', documentId, figureId + '.bin')) };
  }

  searchSections(owner, terms) {
    if (!terms.length) return [];
    const matches = [];
    for (const document of this.documents(owner)) {
      const title = document.name.toLowerCase();
      const titleMatches = terms.filter(term => title.includes(term)).length;
      for (const section of document.sections) {
        const content = section.text.toLowerCase();
        const offsets = terms.map(term => content.indexOf(term)).filter(offset => offset >= 0);
        if (!offsets.length && !titleMatches) continue;
        const start = offsets.length ? Math.max(0, Math.min(...offsets) - 320) : 0;
        matches.push({ score: offsets.length + titleMatches * 2, title: document.name,
          documentId: document.id, sectionId: section.id, location: `${section.label} · lines ${section.lineStart}–${section.lineEnd}`,
          text: section.text.slice(start, start + 2600) });
      }
    }
    return matches.sort((a, b) => b.score - a.score).slice(0, 4).map(({ score: _, ...section }) => section);
  }

  sectionEntries(doc) {
    return doc.sections.map(section => ({ id: section.id, tag: doc.id, text: doc.name + '\n' + section.label + '\n' + section.text }));
  }

  queueSemantic(doc) {
    this.semantic?.schedule('document/' + doc.id, doc.id, this.sectionEntries(doc));
  }

  async searchDocuments(owner, query, terms, signal) {
    const lexical = this.searchSections(owner, terms);
    if (!this.semantic) return lexical;
    const vector = await this.semantic.embed(query, signal).catch(() => null);
    if (!vector) return lexical;
    const matches = [];
    for (const doc of this.documents(owner)) {
      if (signal?.aborted) break;
      this.queueSemantic(doc);
      const scores = await this.semantic.scores('document/' + doc.id, this.sectionEntries(doc), vector).catch(() => []);
      for (const hit of scores.slice(0, 4)) {
        const section = doc.sections.find(item => item.id === hit.id);
        if (section) matches.push({ score: hit.score, title: doc.name, documentId: doc.id, sectionId: section.id,
          location: `${section.label} · lines ${section.lineStart}–${section.lineEnd}`, text: section.text.slice(0, 2600) });
      }
    }
    const seen = new Set();
    return [...lexical.slice(0, 2), ...matches.sort((left, right) => right.score - left.score), ...lexical]
      .filter(item => {
        const key = item.documentId + '/' + item.sectionId;
        if (seen.has(key) || !this.canRead(owner, item.documentId)) return false;
        seen.add(key);
        return true;
      }).slice(0, 6).map(({ score, ...item }) => item);
  }

  recover(path, run) {
    if (run.status !== 'running' || this.#jobs.has(run.id)) return run;
    const updated = { ...run, status: 'failed', error: 'The gateway restarted during extraction. Retry to review this source again.' };
    save(path, updated);
    return updated;
  }

  start(path, run, documents) {
    if (this.#jobs.size >= 2) throw new KnowledgeError('Extraction workers are busy. Try again shortly.', 429);
    const { batches, citations } = createBatches(documents);
    if (!batches.length) throw new KnowledgeError('Choose at least one document with readable text for requirements extraction.', 422);
    const active = { ...run, status: 'running', error: null, progress: { completed: 0, total: batches.length }, candidates: [] };
    save(path, active);
    const controller = new AbortController();
    this.#jobs.set(run.id, controller);
    void this.extract(path, active, batches, citations, controller.signal)
      .catch(error => console.error('Could not persist extraction:', error.code ?? error.name))
      .finally(() => this.#jobs.delete(run.id));
    return active;
  }

  async extract(path, run, batches, citations, signal) {
    const candidates = new Map();
    const progress = { ...run.progress };
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(6 * 60_000)]);
      for (const sections of batches) {
        const results = await this.runAgent({ title: run.title, instructions: run.instructions, sections }, deadline);
        deadline.throwIfAborted();
        for (const item of results) {
          const refs = item.citations.map(cite => ({ ...citations.get(cite.sourceId), quote: cite.quote }));
          const key = item.text.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?]$/, '');
          const prior = candidates.get(key);
          if (!prior) candidates.set(key, { ...item, citations: refs });
          else {
            if (item.verdict === 'Needs clarification') {
              prior.verdict = item.verdict;
              prior.issue ||= item.issue;
            }
            for (const ref of refs) {
              if (!prior.citations.some(cite => cite.path === ref.path && cite.quote === ref.quote)) prior.citations.push(ref);
            }
          }
        }
        progress.completed++;
        save(path, { ...run, progress });
      }
      const reviewed = [...candidates.values()].map((item, index) => ({
        ...item, id: 'REQ-' + String(index + 1).padStart(2, '0'), originalText: item.text, selected: item.verdict === 'Ready',
      }));
      save(path, { ...run, progress, status: 'ready', candidates: reviewed, version: run.version + 1 });
    } catch (error) {
      const message = error.name === 'TimeoutError' ? 'Extraction timed out. Retry or choose fewer documents.'
        : 'Codex could not complete a fully cited extraction. Retry, or choose a smaller source.';
      save(path, { ...run, progress, status: 'failed', error: message });
    }
  }

  update(path, run, data) {
    if (run.status !== 'ready') throw new KnowledgeError('Wait for extraction to complete before reviewing.', 409);
    if (data?.version !== run.version) throw new KnowledgeError('This review changed. Reopen it before saving.', 409);
    if (!Array.isArray(data.candidates) || data.candidates.length !== run.candidates.length) throw new KnowledgeError('Send one review decision for each candidate.');
    const updates = new Map(data.candidates.map(item => [item?.id, item]));
    if (updates.size !== run.candidates.length) throw new KnowledgeError('Each candidate needs one review decision.');
    const candidates = run.candidates.map(item => {
      const review = updates.get(item.id);
      if (typeof review?.selected !== 'boolean') throw new KnowledgeError('A review decision is missing.');
      return { ...item, text: requireText(review.text, 'Requirement text', 1500), selected: review.selected };
    });
    const saved = { ...run, candidates, version: run.version + 1 };
    save(path, saved);
    return saved;
  }

  async route(request, response, url, { owner, atlassianOwner, body, json }) {
    const suffix = url.pathname.slice(knowledgePath.length);
    if (!owner) {
      json(response, 403, { error: 'Open Knowledge to initialize this browser session.' });
      return;
    }
    const documentsDir = join(this.root, owner, 'documents');
    const runsDir = join(this.root, owner, 'extractions');
    const method = request.method;
    const getDoc = id => this.getDocument(owner, id);
    const readableRun = run => !!run && run.sources.every(doc => this.canRead(owner, doc.id));
    try {
      if (suffix === '/documents' && method === 'GET') return json(response, 200, { documents: this.listDocuments(owner) });
      if (suffix === '/documents' && method === 'POST') {
        if (this.#parsing >= 2) throw new KnowledgeError('Document workers are busy. Try again shortly.', 429);
        this.#parsing++;
        try {
          const parsed = await readDocument(request, url.searchParams.get('name'), this.python);
          if (list(documentsDir).length >= maxDocuments) throw new KnowledgeError('This browser has reached the 50-document limit.', 409);
          const { figures = [], ...document } = parsed;
          const doc = { id: randomUUID(), createdAt: new Date().toISOString(), ...document };
          if (figures.length) {
            const directory = join(this.root, owner, 'figures', doc.id);
            mkdirSync(directory, { recursive: true, mode: 0o700 });
            doc.figures = figures.map(({ data, ...figure }) => {
              writeFileSync(join(directory, figure.id + '.bin'), Buffer.from(data, 'base64'), { mode: 0o600 });
              return figure;
            });
          }
          mkdirSync(documentsDir, { recursive: true, mode: 0o700 });
          save(join(documentsDir, doc.id + '.json'), doc);
          this.queueSemantic(doc);
          return json(response, 201, { document: docView(doc) });
        } finally { this.#parsing--; }
      }
      const source = /^\/documents\/([a-f0-9-]{36})\/sections\/(\d{1,3})$/.exec(suffix);
      if (source && method === 'GET') return json(response, 200, this.readSection(owner, source[1], source[2]));
      const figure = /^\/documents\/([a-f0-9-]{36})\/figures\/(\d{1,2})$/.exec(suffix);
      if (figure && method === 'GET') {
        const image = this.readFigure(owner, figure[1], figure[2]);
        response.writeHead(200, { 'Content-Type': image.mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        response.end(image.contents);
        return;
      }
      if (this.sharing && suffix === '/documents/join' && method === 'POST') {
        const data = await body(request, 2000);
        const grant = this.sharing.join(owner, data?.code);
        const doc = getDoc(grant.id);
        if (!doc) throw new KnowledgeError('Document not found.', 404);
        return json(response, 200, { document: docView({ ...doc, ...(grant.owner !== owner && { shared: true }) }) });
      }
      const share = /^\/documents\/([a-f0-9-]{36})\/sharing$/.exec(suffix);
      if (this.sharing && share && this.documentOwner(owner, share[1]) === owner) {
        if (method === 'GET') return json(response, 200, this.sharing.view(this.sharing.read(share[1])));
        if (method === 'POST') {
          const data = await body(request, 2000);
          return json(response, 200, this.sharing.manage(share[1], owner, data?.action));
        }
      }
      if (suffix === '/extractions' && method === 'GET') {
        const extractions = list(runsDir).filter(readableRun).map(run => runView(this.recover(join(runsDir, run.id + '.json'), run)));
        return json(response, 200, { extractions });
      }
      if (suffix === '/extractions' && method === 'POST') {
        const data = await body(request, 12_000);
        const ids = data?.documentIds;
        if (!Array.isArray(ids) || !ids.length || ids.length > 4 || ids.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(ids).size !== ids.length) {
          throw new KnowledgeError('Select up to four distinct documents.');
        }
        const documents = ids.map(getDoc);
        if (documents.some(doc => !doc)) throw new KnowledgeError('One or more source documents are unavailable.', 404);
        if (documents.reduce((total, doc) => total + doc.characters, 0) > textLimit) throw new KnowledgeError('Select documents with up to 120,000 characters in total.', 413);
        if (list(runsDir).length >= maxExtractions) throw new KnowledgeError('This browser has reached the extraction limit.', 409);
        const id = randomUUID();
        const run = {
          id, title: requireText(data.title, 'Title', 150), instructions: requireText(data.instructions, 'Instructions', 2000, true),
          sources: documents.map(docView), version: 0, createdAt: new Date().toISOString(),
        };
        mkdirSync(runsDir, { recursive: true, mode: 0o700 });
        return json(response, 202, { extraction: this.start(join(runsDir, id + '.json'), run, documents) });
      }
      if (this.publishing && method === 'GET' && (suffix === '/integrations' || suffix.startsWith('/jama/') || suffix === '/jira/options')) {
        return json(response, 200, await this.publishing.browse(suffix, url.searchParams, atlassianOwner));
      }
      const publish = /^\/extractions\/([a-f0-9-]{36})\/publish\/(jama|jira)(?:\/(retry|reconcile))?$/.exec(suffix);
      if (publish && this.publishing) {
        const [, id, system, action] = publish;
        const reviewPath = join(runsDir, id + '.json');
        const readReview = () => { const review = read(reviewPath); return readableRun(review) ? review : null; };
        if (!readReview()) throw new KnowledgeError('Extraction not found.', 404);
        const batchPath = join(runsDir, id + '.' + system + '.json');
        if (method === 'GET' && !action) return json(response, 200, { batch: this.publishing.view(batchPath) });
        if (method !== 'POST') throw new KnowledgeError('Knowledge endpoint not found.', 404);
        const data = await body(request, 80_000);
        if (!data) throw new KnowledgeError('Expected a publishing request.');
        if (action === 'retry') return json(response, 202, { batch: this.publishing.retry(batchPath, atlassianOwner) });
        if (action === 'reconcile') return json(response, 200, { batch: await this.publishing.reconcile(batchPath, atlassianOwner, data) });
        const batch = await this.publishing.approve(batchPath, readReview, system, atlassianOwner, data, url.origin);
        return json(response, 202, { batch });
      }
      const match = /^\/extractions\/([a-f0-9-]{36})(\/retry)?$/.exec(suffix);
      if (!match) throw new KnowledgeError('Knowledge endpoint not found.', 404);
      const path = join(runsDir, match[1] + '.json');
      const found = read(path);
      if (!readableRun(found)) throw new KnowledgeError('Extraction not found.', 404);
      if (method === 'GET' && !match[2]) return json(response, 200, { extraction: this.recover(path, found) });
      if (method === 'PATCH' && !match[2]) {
        const data = await body(request, 1_600_000);
        const current = read(path);
        if (!readableRun(current)) throw new KnowledgeError('Extraction not found.', 404);
        return json(response, 200, { extraction: this.update(path, current, data) });
      }
      if (method === 'POST' && match[2]) {
        if (!(await body(request, 2000))) throw new KnowledgeError('Expected a JSON retry request.');
        const current = this.recover(path, read(path));
        if (!readableRun(current)) throw new KnowledgeError('Extraction not found.', 404);
        if (current.status !== 'failed') throw new KnowledgeError('Only an incomplete extraction can be retried.', 409);
        return json(response, 202, { extraction: this.start(path, current, current.sources.map(doc => getDoc(doc.id))) });
      }
      throw new KnowledgeError('Knowledge endpoint not found.', 404);
    } catch (error) {
      const expected = error instanceof KnowledgeError || error instanceof AtlassianError;
      if (!expected) console.error('Knowledge request failed:', error.code ?? error.name);
      json(response, expected ? error.status : 500, { error: expected ? error.message : 'Could not complete the Knowledge request.' });
    }
  }

  stop() {
    for (const controller of this.#jobs.values()) controller.abort();
  }
}
