import { useEffect, useState } from 'react';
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
  const [chatMenu, setChatMenu] = useState<string | null>(null);
  const [chatDialog, setChatDialog] = useState<{ action: 'rename' | 'delete'; id: string; title: string } | null>(null);
  const [chatName, setChatName] = useState('');
  const [chatError, setChatError] = useState('');
  const [chatSaving, setChatSaving] = useState(false);
  const session = useAgentSession();
  const { agent, messages, running } = session;
  const page = section && Object.hasOwn(pages, section) ? pages[section] : undefined;

  useEffect(() => {
    if (!chatMenu) return;
    function dismiss(event: PointerEvent) { if (!(event.target as Element).closest('.chat-actions')) setChatMenu(null); }
    function escape(event: globalThis.KeyboardEvent) { if (event.key === 'Escape') setChatMenu(null); }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, [chatMenu]);

  async function updateChat() {
    if (!chatDialog || chatSaving) return;
    setChatSaving(true);
    setChatError('');
    try {
      if (chatDialog.action === 'rename') await session.renameChat(chatDialog.id, chatName);
      else await session.deleteChat(chatDialog.id);
      setChatDialog(null);
    } catch (cause) { setChatError(cause instanceof Error ? cause.message : 'Could not update this chat.'); }
    finally { setChatSaving(false); }
  }

  function visit(path: string, newChat = false) {
    if (newChat) {
      session.reset();
      setText('');
    }
    setSidebar(false);
    navigate(path);
  }

  async function send() {
    const prompt = text.trim();
    if (!prompt || !session.model) return;
    if (running) {
      if (await session.steer(prompt)) setText(current => current.trim() === prompt ? '' : current);
      return;
    }
    setText('');
    void session.send(prompt);
  }

  const composer = (
    <Composer
      text={text} onTextChange={setText} onSend={() => void send()}
      onStop={() => void session.stop()}
      model={session.model} models={agent?.models ?? []} onModelChange={session.chooseModel}
      homeModelId={session.homeModelId} effort={session.effort} onEffortChange={session.setEffort}
      running={running} stopping={session.stopping} steering={session.steering}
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
      <div className="section-label">Recent</div>{session.recent.length ? session.recent.map(chat => <div className="chat-row" key={chat.id}>
        <button className={`session ${session.selectedId === chat.id ? 'active' : ''}`} disabled={running} onClick={() => { void session.openChat(chat.id); visit('/'); }}><i className="session-dot" /><span>{chat.title}</span></button>
        <div className="chat-actions"><button className="chat-menu-trigger" aria-label={`Actions for ${chat.title}`} aria-expanded={chatMenu === chat.id} disabled={running} onClick={() => setChatMenu(chatMenu === chat.id ? null : chat.id)}>⋯</button>
          {chatMenu === chat.id && <div className="chat-menu" role="menu">
            <button role="menuitem" onClick={() => { setChatMenu(null); setChatName(chat.title); setChatError(''); setChatDialog({ action: 'rename', id: chat.id, title: chat.title }); }}>Rename</button>
            <button role="menuitem" className="chat-delete" onClick={() => { setChatMenu(null); setChatError(''); setChatDialog({ action: 'delete', id: chat.id, title: chat.title }); }}>Delete</button>
          </div>}
        </div>
      </div>) : <div className="empty-side">No recent sessions</div>}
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
    {chatDialog && <div className="scrim" onClick={() => { if (!chatSaving) setChatDialog(null); }}><div className="dialog chat-dialog" role="dialog" aria-modal="true" aria-labelledby="chat-dialog-title" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape' && !chatSaving) setChatDialog(null); }}>
      <h2 id="chat-dialog-title">{chatDialog.action === 'rename' ? 'Rename chat' : 'Delete chat?'}</h2>
      {chatDialog.action === 'rename' ? <form onSubmit={event => { event.preventDefault(); void updateChat(); }}><input autoFocus aria-label="Chat name" value={chatName} maxLength={120} onChange={event => setChatName(event.target.value)} /><div className="chat-dialog-actions"><button type="button" disabled={chatSaving} onClick={() => setChatDialog(null)}>Cancel</button><button className="primary-action" disabled={chatSaving || !chatName.trim()} type="submit">Save</button></div></form> : <><p>Delete “{chatDialog.title}” and its saved conversation? This cannot be undone.</p><div className="chat-dialog-actions"><button autoFocus disabled={chatSaving} onClick={() => setChatDialog(null)}>Cancel</button><button className="delete-action" disabled={chatSaving} onClick={() => void updateChat()}>Delete chat</button></div></>}
      {chatError && <p role="alert">{chatError}</p>}
    </div></div>}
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
