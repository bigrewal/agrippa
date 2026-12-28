import { useEffect, useState, type ReactNode } from 'react';
import type { Link, Root, RootContent, Text } from 'mdast';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { knowledgeSourceLabels, type KnowledgeCitation, type KnowledgeSourcesEvent } from '../../api/agent';
import { documentFigure, readCitation } from '../../api/knowledge';
import { DomainDialog } from '../../components/DomainDialog';

export type DocumentCitation = Extract<KnowledgeCitation, { source: 'documents' }>;
type OpenDocument = (citation: DocumentCitation) => void;

function replaceCitationMarkers(node: Root | RootContent, citations: Map<string, KnowledgeCitation>) {
  if (node.type === 'link' || node.type === 'linkReference' || !('children' in node)) return;
  const children = node.children as RootContent[];
  children.splice(0, children.length, ...children.flatMap<RootContent>(child => {
    if (child.type !== 'text') {
      replaceCitationMarkers(child, citations);
      return [child];
    }
    const replacements: (Text | Link)[] = [];
    let end = 0;
    for (const match of child.value.matchAll(/\[(K\d+)\]/g)) {
      if (!citations.has(match[1])) continue;
      if (match.index > end) replacements.push({ type: 'text', value: child.value.slice(end, match.index) });
      replacements.push({ type: 'link', url: '#agrippa-citation-' + match[1], children: [{ type: 'text', value: match[1] }] });
      end = match.index + match[0].length;
    }
    if (end < child.value.length) replacements.push({ type: 'text', value: child.value.slice(end) });
    return replacements;
  }));
}

function SourceLink({ citation, onOpenDocument, children, className }: { citation: KnowledgeCitation; onOpenDocument: OpenDocument; children: ReactNode; className: string }) {
  const label = citation.title || knowledgeSourceLabels[citation.source];
  return citation.source === 'documents'
    ? <button type="button" className={className} onClick={() => onOpenDocument(citation)} title={label}>{children}</button>
    : <a className={className} href={citation.url} target="_blank" rel="noopener noreferrer" title={label}>{children}</a>;
}

export function ChatAnswer({ text, citations, onOpenDocument }: { text: string; citations: Map<string, KnowledgeCitation>; onOpenDocument: OpenDocument }) {
  return <div className="agent-msg">
    <ReactMarkdown remarkPlugins={[remarkGfm, () => (tree: Root) => replaceCitationMarkers(tree, citations)]} components={{
      a: ({ href, children }) => {
        const id = href?.match(/^#agrippa-citation-(K\d+)$/)?.[1];
        const citation = id ? citations.get(id) : undefined;
        return citation ? <SourceLink citation={citation} onOpenDocument={onOpenDocument} className="chat-citation">{children}</SourceLink>
          : <a href={href}>{children}</a>;
      },
    }}>{text}</ReactMarkdown>
  </div>;
}

export function ChatSources({ knowledge, onOpenDocument }: { knowledge: KnowledgeSourcesEvent; onOpenDocument: OpenDocument }) {
  const misses = knowledge.states.filter(item => item.status !== 'found');
  return <section className="chat-sources" aria-label="Sources">
    {knowledge.citations.length > 0 && <><h3>Sources</h3><ul>{knowledge.citations.map(citation => <li key={citation.id}>
      <SourceLink citation={citation} onOpenDocument={onOpenDocument} className="chat-source">
        <span className="chat-source-id">{citation.id}</span>
        <span>{citation.title}</span>
        <small>{knowledgeSourceLabels[citation.source]}{citation.location && ` · ${citation.location}`}</small>
      </SourceLink>
    </li>)}</ul></>}
    {misses.length > 0 && <p role="status">{misses.map(item => `${knowledgeSourceLabels[item.source]} · ${item.status === 'empty' ? 'No matches' : 'Unavailable'}`).join('  /  ')}</p>}
  </section>;
}

export function DocumentCitationDialog({ citation, onClose }: { citation: DocumentCitation; onClose: () => void }) {
  const [section, setSection] = useState<Awaited<ReturnType<typeof readCitation>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (citation.figureId) return;
    const controller = new AbortController();
    void readCitation({ documentId: citation.documentId, sectionId: citation.sectionId! }, controller.signal).then(setSection, (error: Error) => {
      if (!controller.signal.aborted) setError(error.message);
    });
    return () => controller.abort();
  }, [citation]);
  return <DomainDialog labelledBy="chat-document-title" onClose={onClose} wide>
    <header className="domain-dialog-header"><h2 id="chat-document-title">{citation.title}</h2><button className="iconbtn" type="button" aria-label="Close source" onClick={onClose}>×</button></header>
    {citation.figureId && !error ? <><p>{citation.location}</p><img className="knowledge-figure" alt={citation.location ?? citation.title}
      src={documentFigure(citation.documentId, citation.figureId)} onError={() => setError('This figure is unavailable.')} /></>
      : section ? <><p>{section.label} · Lines {section.lineStart}–{section.lineEnd}</p><pre className="chat-source-text">{section.text}</pre></>
      : error ? <p role="alert">{error}</p> : <p role="status">Loading source…</p>}
  </DomainDialog>;
}
