import { queryTerms } from './chat-knowledge.mjs';
import { numericId } from './jama.mjs';

const textField = (description, maxLength = 160) => ({ type: 'string', description, maxLength });
const offsetField = { type: 'integer', minimum: 0, maximum: 1000 };
const idField = { type: 'string', pattern: '^[1-9]\\d{0,14}$' };

export function chatTool(name, description, properties, required, invoke) {
  return { spec: { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required } }, invoke };
}

function boundedText(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`Enter ${label} of 1–${max} characters.`);
  return value.trim();
}

function offset(value = 0) {
  if (!Number.isInteger(value) || value < 0 || value > 1000) throw new Error('Choose a valid result offset.');
  return value;
}

export function documentChatTools(knowledge, owner) {
  const requireOwner = () => {
    const caller = owner();
    if (!caller) throw new Error('Open Knowledge to access this browser’s uploaded documents.');
    return caller;
  };
  const evidence = (sections, run) => {
    const citations = run.addKnowledge(sections.map(({ text: _, ...section }) => ({ source: 'documents', ...section })));
    return sections.map((section, index) => ({ ...section, citationId: citations[index].id }));
  };
  return [
    chatTool('list_uploaded_documents', 'List accessible uploaded and shared documents, their text sections and available figures.', {}, [],
      () => ({ documents: knowledge.listDocuments(requireOwner()) })),
    chatTool('search_uploaded_documents', 'Find relevant sections in accessible uploaded and shared documents. Results include source locations and citation IDs.',
      { query: textField('Document title or focused search terms.', 500) }, ['query'], async (args, run) => {
        const query = boundedText(args.query, 500, 'a document query');
        const sections = await knowledge.searchDocuments(requireOwner(), query, queryTerms(query), run.abort.signal);
        run.abort.signal.throwIfAborted();
        return { sections: evidence(sections, run) };
      }),
    chatTool('list_document_figures', 'Find figures in an accessible document by document ID.', { documentId: textField('Document ID from a lookup.', 36) },
      ['documentId'], args => knowledge.figures(requireOwner(), args.documentId)),
    chatTool('view_document_figure', 'View a figure from a document and receive its citation. Cite the figure when referring to visual evidence.',
      { documentId: textField('Document ID from a lookup.', 36), figureId: textField('Figure ID from document metadata.', 2) }, ['documentId', 'figureId'], (args, run) => {
        if ((run.figureCalls = (run.figureCalls ?? 0) + 1) > 4) throw new Error('This turn has reached the document figure limit.');
        const figure = knowledge.readFigure(requireOwner(), args.documentId, args.figureId);
        const [citation] = run.addKnowledge([{ source: 'documents', title: figure.title, location: figure.label, documentId: args.documentId, figureId: args.figureId }]);
        return { contentItems: [
          { type: 'inputText', text: JSON.stringify({ title: figure.title, location: figure.label, citationId: citation.id }) },
          { type: 'inputImage', imageUrl: `data:${figure.mime};base64,${figure.contents.toString('base64')}` },
        ] };
      }),
    chatTool('read_uploaded_document_section', 'Read an exact section from one of the current user’s uploaded documents and return a citation.',
      { documentId: textField('Document ID from a previous document lookup.', 36), sectionId: { type: 'string', pattern: '^\\d{1,3}$' } },
      ['documentId', 'sectionId'], (args, run) => {
        const section = knowledge.readSection(requireOwner(), args.documentId, args.sectionId);
        const location = `${section.label} · lines ${section.lineStart}–${section.lineEnd}`;
        return { section: evidence([{ title: section.document, documentId: args.documentId, sectionId: section.id, location, text: section.text.slice(0, 12000) }], run)[0] };
      }),
  ];
}

export function jamaChatTools(jama) {
  if (!jama.config) return [];
  const itemCitation = (item, run) => {
    const [citation] = run.addKnowledge([{ source: 'jama', title: item.name, location: item.key, url: item.url }]);
    return { ...item, description: item.description.slice(0, 3200), citationId: citation.id };
  };
  return [
    chatTool('jama_list_projects', 'List available Jama Connect requirements projects.', {}, [], () => ({ projects: jama.config.projects })),
    chatTool('jama_search', 'Find Jama requirements in an available project by text or exact requirement key. Results include citation IDs.',
      { projectId: idField, query: textField('Requirement key or search text.'), offset: offsetField }, ['projectId', 'query'], async (args, run) => {
        const result = await jama.search(args.projectId, boundedText(args.query, 160, 'a Jama query'), offset(args.offset), 6, run.abort.signal);
        run.abort.signal.throwIfAborted();
        return { items: result.items.map(item => itemCitation(item, run)), next: result.next };
      }),
    chatTool('jama_get_item', 'Read an accessible Jama requirement by item ID and return its citation.',
      { itemId: idField }, ['itemId'], async (args, run) => {
        const item = jama.view(await jama.item(args.itemId, run.abort.signal));
        run.abort.signal.throwIfAborted();
        return { item: itemCitation(item, run) };
      }),
    chatTool('jama_trace', 'Trace upstream or downstream relationships for a Jama requirement, including suspect links and citations to accessible related items.',
      { itemId: idField, direction: { type: 'string', enum: ['upstream', 'downstream'] }, offset: offsetField },
      ['itemId', 'direction'], async (args, run) => {
        if (!numericId(args.itemId) || !['upstream', 'downstream'].includes(args.direction)) throw new Error('Choose a Jama item and trace direction.');
        const result = await jama.trace(args.itemId, args.direction, offset(args.offset), run.abort.signal);
        run.abort.signal.throwIfAborted();
        return { relationships: result.relationships.map(row => ({ ...row, related: itemCitation(row.related, run) })), next: result.next };
      }),
  ];
}

export function githubChatTools(client, repository) {
  if (!client || !repository) return [];
  return [
    chatTool('github_repository', 'Read GitHub metadata for this chat’s repository, including its default branch.', {}, [],
      async () => {
        const repo = await client.repository(repository);
        return { repository: repo.fullName, defaultBranch: repo.defaultBranch, url: 'https://github.com/' + repo.fullName };
      }),
    chatTool('github_get_issue', 'Read a numbered GitHub issue or pull request in this chat’s repository. Results include a citation.',
      { number: { type: 'integer', minimum: 1 } }, ['number'], async (args, run) => {
        const item = await client.issue(repository, args.number, run.abort.signal);
        run.abort.signal.throwIfAborted();
        const [citation] = run.addKnowledge([{ source: 'github', title: item.title, location: '#' + item.number, url: item.url }]);
        return { ...item, citationId: citation.id };
      }),
  ];
}
