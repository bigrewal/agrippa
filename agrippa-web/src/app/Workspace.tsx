import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useNavigate, useParams } from 'react-router';
import { Icon } from '../components/Icon';
import { Composer } from '../features/agents/Composer';
import { useAgentSession } from '../features/agents/useAgentSession';
import type { ActivityEntry } from '../features/agents/timeline';

const navigation = [
  { path: '/', icon: 'chat', label: 'New chat' },
  { path: '/tickets', icon: 'ticket', label: 'Tickets' },
  { path: '/knowledge', icon: 'book', label: 'Knowledge' },
  { path: '/planning', icon: 'plan', label: 'Sprint planning' },
  { path: '/customize', icon: 'settings', label: 'Customize' },
];
const pages: Record<string, [string, string, string, string]> = {
  tickets: ['Tickets', 'Create, enrich, and review engineering tickets.', 'No tickets yet', 'Jira and the Agrippa ticket service will appear here once connected.'],
  knowledge: ['Knowledge', 'Explore your code and connected documents.', 'Your knowledge, in one place', 'Connect repositories and document sources to search them with Agrippa.'],
  planning: ['Sprint planning', 'Plan work across your team.', 'No plans yet', 'Sprint planning will be available once the Agrippa planning service is connected.'],
  customize: ['Customize', 'Manage your workspace and agent capabilities.', 'Integrations and tools', 'Jira, Confluence, Jama, and model configuration will be available here.'],
};
const suggestions = [
  { icon: 'code', title: 'Explore the repository', description: 'Find the main entry points', prompt: 'What are the main entry points in this repository? Cite the relevant files.' },
  { icon: 'plan', title: 'Understand the architecture', description: 'See how the main pieces fit together', prompt: 'Explain this repository’s architecture and cite the files that show how it works.' },
];

export function Workspace() {
  const { section } = useParams();
  const navigate = useNavigate();
  const [sidebar, setSidebar] = useState(false);
  const [search, setSearch] = useState(false);
  const [text, setText] = useState('');
  const session = useAgentSession();
  const { agent, messages, running } = session;
  const page = section && Object.hasOwn(pages, section) ? pages[section] : undefined;

  function visit(path: string, newChat = false) {
    if (newChat) {
      session.reset();
      setText('');
    }
    setSidebar(false);
    navigate(path);
  }

  function send() {
    const prompt = text.trim();
    if (!prompt || !session.model || running) return;
    setText('');
    void session.send(prompt);
  }

  const composer = (
    <Composer
      text={text} onTextChange={setText} onSend={send}
      onStop={() => void session.stop()}
      model={session.model} models={agent?.models ?? []} onModelChange={session.chooseModel}
      modelLocked={messages.length > 0} effort={session.effort} onEffortChange={session.setEffort}
      running={running} stopping={session.stopping}
    />
  );

  return <div className={`app ${sidebar ? 'sidebar-toggled' : ''}`}>
    <aside className={`sidebar ${sidebar ? 'open' : ''}`}>
      <div className="top"><div className="brand"><span className="brandmark">A</span></div><div className="topbuttons">
        <button className="iconbtn" aria-label="Toggle sidebar" onClick={() => setSidebar(!sidebar)}><Icon name="panel" /></button>
        <button className="iconbtn" aria-label="Search" onClick={() => setSearch(true)}><Icon name="search" /></button>
      </div></div>
      <nav className="nav" aria-label="Main navigation">{navigation.map(item => <button key={item.path} className={(section ? `/${section}` : '/') === item.path ? 'active' : ''} disabled={item.path === '/' && running} onClick={() => visit(item.path, item.path === '/')}><Icon name={item.icon} />{item.label}</button>)}</nav>
      <div className="section-label">Projects</div><div className="empty-side">{agent ? agent.repository : 'No repository connected'}</div>
      <div className="section-label">Recent</div>{messages.length ? <button className="session" onClick={() => visit('/')}><i className="session-dot" /><span>{messages[0].text.slice(0, 38)}</span></button> : <div className="empty-side">No recent sessions</div>}
      <div className="bottom"><button className="profile" onClick={() => visit('/customize')}><span className="avatar">A</span>Agrippa workspace</button></div>
    </aside>
    <main className="main">
      <header className="header"><div className="row"><button className="iconbtn mobile-toggle" aria-label="Open sidebar" onClick={() => setSidebar(!sidebar)}><Icon name="panel" /></button><span className="header-title">{page ? page[0] : messages.length ? 'Agent session' : ''}</span></div><div className="header-actions"><span className="preview">Preview</span></div></header>
      {section && !page ? <div className="view"><h1>Page not found</h1><button onClick={() => visit('/')}>Go to new chat</button></div> : page ? <div className="view"><h1>{page[0]}</h1><p>{page[1]}</p><div className="empty-card"><h2>{page[2]}</h2><p>{page[3]}</p></div></div> : messages.length ? (
        <div className="chat">
          <div className="messages" aria-label="Conversation">
            {messages.map(message => (
              message.role === 'activity' ? (
                <AgentActivity key={message.id} entries={message.entries ?? []} finished={!!message.finished} />
              ) : (
                <div key={message.id} className={message.role === 'user' ? 'user-msg' : 'agent-msg'}>
                  {message.role === 'agent' ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown> : message.text}
                </div>
              )
            ))}
          </div>
          {session.activity && <p className="status" role="status">{session.activity}</p>}
          {session.error && <p className="notice" role="alert">{session.error}</p>}
          {composer}
          <div className="status">Local workspace{session.model && ` · ${session.model.provider}`}</div>
        </div>
      ) : (
        <div className="center">
          <div className="landing">
            <div className="context-line">
              <span className="select-button"><Icon name="code" />{agent ? agent.repository : 'No repository connected'}</span>
              <span className="select-button"><Icon name="cloud" />{session.model?.provider ?? 'Local workspace'}</span>
            </div>
            {composer}
            <div className="suggestions">
              {suggestions.map(item => (
                <button className="suggestion" key={item.title} onClick={() => {
                  setText(item.prompt);
                  document.querySelector<HTMLTextAreaElement>('#prompt')?.focus();
                }}>
                  <Icon name={item.icon} /><span>{item.title}</span><small>{item.description}</small><span className="chev">›</span>
                </button>
              ))}
            </div>
            {session.error ? <p className="hint" role="status">{session.error}</p> : agent && (
              <p className="hint">Read-only repository snapshot at {agent.revision.slice(0, 8)}.</p>
            )}
          </div>
        </div>
      )}
    </main>
    {search && <div className="scrim" onClick={() => setSearch(false)}><div className="dialog" role="dialog" aria-label="Search sessions" onClick={event => event.stopPropagation()}><input autoFocus placeholder="Search sessions" aria-label="Search sessions" /><p>Search will be available when session history is connected.</p><button onClick={() => setSearch(false)}>Close</button></div></div>}
  </div>;
}

function AgentActivity({ entries, finished }: { entries: ActivityEntry[]; finished: boolean }) {
  const toolCount = entries.filter(entry => entry.kind === 'tool').length;
  return <details className="tool-activity" key={finished ? 'finished' : 'running'} open={!finished}>
    <summary>{finished ? `Worked${toolCount ? ` · ${toolCount} ${toolCount === 1 ? 'tool call' : 'tool calls'}` : ''}` : 'Working…'}</summary>
    <div className="tool-activity-list">{entries.map(entry => entry.kind === 'thinking'
      ? <div key={`thinking:${entry.id}`} className="activity-thinking"><span>Thinking</span><div>{entry.text}</div></div>
      : <div key={`tool:${entry.id}`} className="tool-activity-row">
        <span aria-label={entry.status === 'unfinished' ? 'not completed' : entry.status}>{entry.status === 'running' ? '◌' : entry.status === 'completed' ? '✓' : '×'}</span>
        <span>{entry.tool === 'read_repository_file' ? 'Read file' : entry.tool === 'list_repository_files' ? 'List files' : entry.tool}{entry.detail && <> <code>{entry.detail}</code></>}{entry.status === 'unfinished' && ' (not completed)'}</span>
      </div>)}</div>
  </details>;
}
