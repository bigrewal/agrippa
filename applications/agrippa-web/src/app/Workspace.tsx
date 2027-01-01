import '@fontsource-variable/inter';
import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { Icon } from '../components/Icon';
import eutelsatLogo from '../assets/eutelsat.svg';
import { Composer } from '../features/agents/Composer';
import { ChatAnswer, ChatSources, DocumentCitationDialog, type DocumentCitation } from '../features/agents/ChatKnowledge';
import { InteractionCard } from '../features/agents/InteractionCard';
import { useAgentSession } from '../features/agents/useAgentSession';
import { groupTurns, type ActivityEntry, type Message } from '../features/agents/timeline';
import { addMcpServer, applyWorkspaceChanges, discoverSkills, getAgentSession, getJira, getMcpServers, getRepositoryBranches, getWorkspaceDiff, githubDiscover, githubPatStatus, prepareGitHubRepository, publishGitHubChanges, removeMcpServer, restoreMcpServer, signInMcp, type AgentSkill, type ImageAttachment, type JiraDraft, type JiraState, type McpServer, type McpConnectionInput } from '../api/agent';
import { ChangeReview, ChangesCard } from '../features/agents/ChangeReview';
import type { KnowledgeSource } from '../api/agent';
import { parseDiff } from '../features/agents/diff';
import { JiraDraftCard, JiraReview, JiraTicketsPage } from '../features/jira/JiraTickets';
import { SprintPlanning } from '../features/planning/SprintPlanning';
import { Knowledge } from '../features/knowledge/Knowledge';
import { ExternalChanges } from '../features/changes/ExternalChanges';
import { WorkspaceTour } from '../features/onboarding/WorkspaceTour';

const navigation = [
  { path: '/', icon: 'chat', label: 'New chat' },
  { path: '/tickets', icon: 'ticket', label: 'Tickets' },
  { path: '/knowledge', icon: 'book', label: 'Knowledge' },
  { path: '/changes', icon: 'ticket', label: 'Changes' },
  { path: '/planning', icon: 'plan', label: 'Sprint planning' },
  { path: '/customize', icon: 'settings', label: 'Customize' },
];
const pages: Record<string, [string, string, string, string]> = {
  tickets: ['Tickets', 'Create, enrich, and review engineering tickets.', 'No tickets yet', 'Jira and the Agrippa ticket service will appear here once connected.'],
  knowledge: ['Knowledge', 'Explore your code and connected documents.', 'Your knowledge, in one place', 'Connect repositories and document sources to search them with Agrippa.'],
  changes: ['Changes', '', '', ''],
  planning: ['Sprint planning', 'Plan work across your team.', 'No plans yet', 'Sprint planning will be available once the Agrippa planning service is connected.'],
  customize: ['Customize', 'Manage your workspace and agent capabilities.', 'Integrations and tools', 'Jira, Confluence, Jama, and model configuration will be available here.'],
};
const suggestions = [
  { icon: 'code', title: 'Explore the repository', description: 'Find the main entry points', prompt: 'What are the main entry points in this repository? Cite the relevant files.' },
  { icon: 'plan', title: 'Understand the architecture', description: 'See how the main pieces fit together', prompt: 'Explain this repository’s architecture and cite the files that show how it works.' },
  { icon: 'ticket', title: 'Draft a Jira ticket', description: 'Turn an idea into a reviewable ticket', prompt: 'Help me draft a Jira ticket. Ask what I want to accomplish, inspect the repository if useful, then prepare a draft for my review.' },
];

export function Workspace() {
  const { section } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [sidebar, setSidebar] = useState(false);
  const repositoryPickerRef = useRef<HTMLDetailsElement>(null);
  const branchPickerRef = useRef<HTMLDetailsElement>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchSearch, setBranchSearch] = useState('');
  const [branchMessage, setBranchMessage] = useState('');
  const [githubConfigured, setGithubConfigured] = useState(false);
  const [githubRepositories, setGithubRepositories] = useState<{ fullName:string; private:boolean; defaultBranch:string | null }[]>([]);
  const [githubNextPage, setGithubNextPage] = useState<number | null>(null);
  const [githubBranches, setGithubBranches] = useState<{ name:string; sha:string }[]>([]);
  const [githubSelected, setGithubSelected] = useState<{ repository:string; branch:string; sha:string } | null>(null);
  const [repoSearch, setRepoSearch] = useState('');
  const [githubMessage, setGithubMessage] = useState('');
  const [preparingGithub, setPreparingGithub] = useState(false);
  const preparingGithubRef = useRef(false);
  const [publishDialog, setPublishDialog] = useState(false);
  const [publishTitle, setPublishTitle] = useState('');
  const [publishBody, setPublishBody] = useState('');
  const [publishing, setPublishing] = useState(false);
  const [publishVersion, setPublishVersion] = useState('');
  const [publishError, setPublishError] = useState('');
  const [search, setSearch] = useState(false);
  const [text, setText] = useState('');
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedSources, setSelectedSources] = useState<KnowledgeSource[]>([]);
  const [documentCitation, setDocumentCitation] = useState<DocumentCitation | null>(null);
  const [goal, setGoal] = useState(false);
  const [mcpServers, setMcpServers] = useState<McpServer[]>([]);
  const [mcpMessage, setMcpMessage] = useState('');
  const [mcpLoginUrl, setMcpLoginUrl] = useState('');
  const [mcpLoginName, setMcpLoginName] = useState('');
  const [imageError, setImageError] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [editingMessage, setEditingMessage] = useState<{ id: string; text: string } | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function dismissRepositoryPicker(event: PointerEvent) {
      if (repositoryPickerRef.current && !repositoryPickerRef.current.contains(event.target as Node)) {
        repositoryPickerRef.current.open = false;
      }
      if (branchPickerRef.current && !branchPickerRef.current.contains(event.target as Node)) branchPickerRef.current.open = false;
    }
    document.addEventListener('pointerdown', dismissRepositoryPicker);
    return () => document.removeEventListener('pointerdown', dismissRepositoryPicker);
  }, []);
  const [chatMenu, setChatMenu] = useState<string | null>(null);
  const [chatDialog, setChatDialog] = useState<{ action: 'rename' | 'delete'; id: string; title: string; mode?: 'ask' | 'code' } | null>(null);
  const [chatName, setChatName] = useState('');
  const [chatError, setChatError] = useState('');
  const [chatSaving, setChatSaving] = useState(false);
  const [requestedReview, setRequestedReview] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewPatch, setReview] = useState<{ sessionId: string; repositoryId?: string; diff: string; version: string } | null>(null);
  const [reviewRepository, setReviewRepository] = useState<{ sessionId: string; id: string } | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [reviewLoading, setReviewLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [appliedVersion, setAppliedVersion] = useState('');
  const [confirmApply, setConfirmApply] = useState<string | null>(null);
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [jira, setJira] = useState<JiraState | null>(null);
  const [jiraLoading, setJiraLoading] = useState(true);
  const [selectedTicket, setSelectedTicket] = useState<JiraDraft | null>(null);
  const reviewVersion = useRef(0);
  const reviewRequest = useRef(0);
  const session = useAgentSession();
  const { agent, messages, running } = session;
  const hosted = agent?.hosted === true;
  const accountLabel = agent?.accountLabel ?? 'Signed in';
  const agentCore = session.worker === 'agentcore';
  const trackedRepository = reviewRepository?.sessionId === session.selectedId ? session.repositories.find(repo => repo.id === reviewRepository.id) : undefined;
  const review = reviewPatch?.sessionId === session.selectedId && reviewPatch?.repositoryId === trackedRepository?.id ? reviewPatch : null;
  const publishTarget = trackedRepository?.canPublish === false ? undefined : trackedRepository ?? session.github;
  const publication = trackedRepository ? trackedRepository.publication : session.publication;
  const pendingPublication = publication && publication.status !== 'created' ? publication : undefined;
  const publishedTicketPR = agentCore ? publication?.pullRequest : undefined;
  useEffect(() => { if (agent && !hosted) void githubPatStatus().then(setGithubConfigured).catch(() => {}); }, [agent, hosted]);
  async function loadGitHubRepositories(page = 1) {
    setGithubMessage('Loading repositories…');
    try {
      const result = await githubDiscover({kind:'repositories',page});
      setGithubRepositories(previous => page === 1 ? result.repositories ?? [] : [...previous,...result.repositories ?? []]);
      setGithubNextPage(result.nextPage); setGithubMessage('');
    } catch (error) { setGithubMessage(error instanceof Error ? error.message : 'Could not load repositories.'); }
  }
  async function selectGitHubRepository(repository: { fullName:string; defaultBranch:string | null }) {
    setGithubMessage('Loading branches…');
    try {
      let page: number | null = 1; const items: { name:string; sha:string }[] = [];
      while (page && items.length < 1000) { const result = await githubDiscover({kind:'branches',repository:repository.fullName,page}); items.push(...result.branches ?? []); page = result.nextPage; }
      const initial = items.find(item => item.name === repository.defaultBranch) ?? items[0];
      if (!initial) throw new Error('This repository has no accessible branches.');
      setGithubBranches(items); setGithubSelected({repository:repository.fullName,branch:initial.name,sha:initial.sha});
      session.setBranch(''); setGithubMessage(''); if (repositoryPickerRef.current) repositoryPickerRef.current.open = false;
    } catch (error) { setGithubMessage(error instanceof Error ? error.message : 'Could not load branches.'); }
  }
  async function loadBranches() {
    if (githubSelected) return;
    setBranchMessage('Loading branches…');
    try { const result = await getRepositoryBranches(session.repositoryPath); setBranches(result.branches.map(branch => branch.name)); setBranchMessage(''); }
    catch (error) { setBranches([]); setBranchMessage(error instanceof Error ? error.message : 'Could not load branches.'); }
  }
  useEffect(() => {
    if (!session.repositoryPath) return;
    let cancelled = false;
    setSkills([]);
    void discoverSkills(session.repositoryPath, session.selectedId || undefined)
      .catch(() => discoverSkills(session.repositoryPath))
      .then(result => { if (!cancelled) setSkills(result); })
      .catch(() => { if (!cancelled) setSkills([]); });
    return () => { cancelled = true; };
  }, [session.repositoryPath, session.selectedId, running]);
  const page = section && (!hosted || section !== 'customize') && Object.hasOwn(pages, section) ? pages[section] : undefined;
  const files = parseDiff(review?.diff ?? '');
  const turns = groupTurns(messages);
  const citations = new Map(turns.flatMap(turn => (turn.prompt?.knowledge?.citations ?? []).map(citation => [citation.id, citation] as const)));
  useEffect(() => {
    if (!mcpLoginName) return;
    const timer = window.setInterval(() => {
      void getMcpServers().then(servers => {
        setMcpServers(servers);
        const login = servers.find(server => server.name === mcpLoginName)?.login;
        if (login?.status === 'connected') { setMcpLoginUrl(''); setMcpLoginName(''); setMcpMessage('Connected'); }
        else if (login?.status === 'error') { setMcpLoginUrl(''); setMcpLoginName(''); setMcpMessage(login.error || 'Sign-in did not complete.'); }
      }).catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [mcpLoginName]);

  async function refreshJira(): Promise<JiraState | null> {
    try { const result = await getJira(); setJira(result); return result; }
    catch { return null; }
    finally { setJiraLoading(false); }
  }
  useEffect(() => {
    if (!agent) return;
    void refreshJira();
    if (!running || hosted) return;
    const timer = window.setInterval(() => void refreshJira(), 2000);
    return () => window.clearInterval(timer);
  }, [agent, hosted, running, session.selectedId, section]);

  useEffect(() => { reviewVersion.current++; reviewRequest.current++; setReview(null); setReviewLoading(false); setReviewError(''); setReviewOpen(false); setAppliedVersion(''); setConfirmApply(null); setFocusedPath(null); setPublishDialog(false); }, [session.selectedId]);
  useEffect(() => {
    if (requestedReview !== null && requestedReview === session.selectedId) {
      setReviewOpen(true);
      setRequestedReview(null);
    }
  }, [requestedReview, session.selectedId]);
  useEffect(() => { if (section) setReviewOpen(false); }, [section]);
  useEffect(() => { setEditingMessage(null); setSelectedSkills([]); }, [session.selectedId]);
  useEffect(() => {
    if (!editingMessage || running) return;
    function dismiss(event: PointerEvent) { if (!editorRef.current?.contains(event.target as Node)) setEditingMessage(null); }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [editingMessage?.id, running]);

  async function refreshChanges(showLoading = false) {
    if (!session.selectedId || session.mode !== 'code' || publishing || (agentCore && running)) return;
    const sessionId = session.selectedId;
    const repositoryId = trackedRepository?.id;
    const version = reviewVersion.current;
    const request = ++reviewRequest.current;
    if (showLoading) setReviewLoading(true);
    try { const result = await getWorkspaceDiff(sessionId, repositoryId); if (reviewVersion.current === version && reviewRequest.current === request) { setReview({ ...result, sessionId, repositoryId }); setReviewError(''); } }
    catch (cause) { if (reviewVersion.current === version && reviewRequest.current === request && !running) setReviewError(cause instanceof Error ? cause.message : 'Could not load changes.'); }
    finally { if (reviewVersion.current === version && reviewRequest.current === request) setReviewLoading(false); }
  }

  useEffect(() => {
    if (!session.selectedId || session.mode !== 'code') return;
    void refreshChanges(!!trackedRepository);
    if (agentCore || (!running && !reviewOpen)) return;
    const timer = window.setInterval(() => void refreshChanges(), 2500);
    return () => window.clearInterval(timer);
  }, [session.selectedId, session.mode, running, reviewOpen, publishing, agentCore, trackedRepository?.id]);

  function chooseReviewRepository(id: string) {
    reviewRequest.current++;
    setReview(null);
    setReviewError('');
    setFocusedPath(null);
    setReviewRepository(id && session.selectedId ? { sessionId: session.selectedId, id } : null);
  }

  function openReview(path?: string) {
    setFocusedPath(path ?? null); setReviewOpen(true); void refreshChanges(true);
    if (path) window.setTimeout(() => document.getElementById('focused-change')?.scrollIntoView({ block: 'start' }), 100);
  }

  async function applyChanges() {
    if (!session.selectedId || !confirmApply || running || applying) return;
    setApplying(true); setReviewError('');
    try { await applyWorkspaceChanges(session.selectedId, confirmApply); setAppliedVersion(confirmApply); setConfirmApply(null); }
    catch (cause) { setConfirmApply(null); setReviewError(cause instanceof Error ? cause.message : 'Could not apply changes.'); }
    finally { setApplying(false); }
  }
  function openPublish() {
    if (!publishTarget || (!pendingPublication && !review)) return;
    setPublishVersion(pendingPublication?.version ?? review?.version ?? '');
    const linked = session.proposal;
    const title = session.jiraWork
      ? `${session.jiraWork.key}: ${session.jiraWork.title}`.replace(/[\r\n]+/g, ' ').slice(0, 180)
      : linked
      ? `${linked.jiraIssue?.key ?? linked.key}: ${linked.title}`.replace(/[\r\n]+/g, ' ').slice(0, 180)
      : messages.find(message => message.role === 'user')?.text.split('\n')[0].slice(0, 180) || 'Agrippa changes';
    const body = session.jiraWork ? `Jira: ${session.jiraWork.url}` : linked ? `Agrippa proposal: ${linked.key}${linked.jiraIssue ? `\n\nJira: ${linked.jiraIssue.url}` : ''}` : '';
    setPublishTitle(pendingPublication?.title ?? title);
    setPublishBody(pendingPublication?.body ?? body);
    setPublishError('');
    setPublishDialog(true);
  }
  async function publishChanges() {
    if (!session.selectedId || !publishVersion || !publishTitle.trim() || publishing) return;
    setPublishing(true); setPublishError('');
    const repositoryId = trackedRepository?.id;
    try {
      const result = await publishGitHubChanges(session.selectedId, publishVersion, publishTitle, publishBody, repositoryId);
      if (repositoryId) session.setRepositories(previous => previous.map(repo => repo.id === repositoryId ? { ...repo, publication: result } : repo));
      else session.setPublication(result);
      setPublishDialog(false);
    }
    catch (error) {
      setPublishError(error instanceof Error ? error.message : 'Could not publish the pull request.');
      try {
        const chat = await getAgentSession(session.selectedId);
        if (repositoryId) session.setRepositories(chat.repositories ?? []);
        else session.setPublication(chat.publication);
      } catch { /* Keep the review open for retry. */ }
    } finally { setPublishing(false); }
  }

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

  function openImplementation(id: string, review = false) {
    if (id === session.selectedId && (review || running)) {
      visit('/');
      if (review) openReview();
      return;
    }
    void session.openChat(id, () => {
      clearComposer();
      visit('/');
      if (review) setRequestedReview(id);
    });
  }

  function clearComposer() {
    setText('');
    setImages([]);
    setSelectedSkills([]);
    setSelectedSources([]);
    setDocumentCitation(null);
    setGoal(false);
    setGithubSelected(null);
    setImageError('');
  }

  function visit(path: string, newChat = false) {
    if (newChat) {
      session.reset();
      clearComposer();
    }
    setSidebar(false);
    navigate(path);
  }

  async function send() {
    const prompt = text.trim();
    if ((!prompt && !images.length) || !session.model) return;
    if (running) {
      if (await session.steer(prompt)) setText(current => current.trim() === prompt ? '' : current);
      return;
    }
    if (preparingGithubRef.current) return;
    let repositoryOverride: string | undefined;
    let preparedSource: { repository:string; branch:string; revision:string } | undefined;
    if (githubSelected && !session.selectedId) {
      preparingGithubRef.current = true; setPreparingGithub(true); setGithubMessage('Preparing repository…');
      try {
        const prepared = await prepareGitHubRepository(githubSelected.repository,githubSelected.branch,githubSelected.sha);
        repositoryOverride = prepared.path; preparedSource = prepared; session.setRepositoryPath(prepared.path); setGithubMessage('');
      } catch (error) { setGithubMessage(error instanceof Error ? error.message : 'Could not prepare repository.'); return; }
      finally { preparingGithubRef.current = false; setPreparingGithub(false); }
    } else if (!await session.prepareRepository()) return;
    const sentImages = images;
    const sentSkills = selectedSkills;
    const sentSources = selectedSources;
    void session.send(prompt, undefined, () => {
      setText(current => current.trim() === prompt ? '' : current);
      setImages(current => current === sentImages ? [] : current);
      setSelectedSkills(current => current === sentSkills ? [] : current);
      setSelectedSources(current => current === sentSources ? [] : current);
      setImageError('');
      setGoal(false);
      if (preparedSource) session.setGithub(preparedSource);
    }, sentImages, sentSkills, goal, false, repositoryOverride, sentSources);
  }

  async function attachImages(files: File[]) {
    if (attaching) return;
    const selected = Array.from(files);
    if (images.length + selected.length > 4) { setImageError('Attach up to four images.'); return; }
    if (selected.some(file => !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || file.size > 2 * 1024 * 1024 || !file.size)) {
      setImageError('Choose PNG, JPEG, WebP or GIF images up to 2 MB each.'); return;
    }
    setAttaching(true);
    try {
      const loaded = await Promise.all(selected.map(file => new Promise<ImageAttachment>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string' ? resolve({ name: file.name, url: reader.result }) : reject(new Error('Could not read image.'));
        reader.onerror = () => reject(new Error('Could not read image.'));
        reader.readAsDataURL(file);
      })));
      setImages(current => [...current, ...loaded]);
      setImageError('');
    } catch { setImageError('Could not read the selected images.'); }
    finally { setAttaching(false); }
  }

  async function refreshMcp() {
    if (!mcpLoginName) setMcpLoginUrl('');
    setMcpMessage('Loading connections…');
    try { setMcpServers(await getMcpServers()); setMcpMessage(''); }
    catch (error) { setMcpServers([]); setMcpMessage(error instanceof Error ? error.message : 'Could not load connections.'); }
  }
  async function loginMcp(name: string) {
    setMcpMessage('Preparing sign in…');
    try { setMcpLoginUrl(await signInMcp(name)); setMcpLoginName(name); setMcpMessage(''); }
    catch (error) { setMcpMessage(error instanceof Error ? error.message : 'Could not start sign in.'); }
  }
  async function addConnection(connection: McpConnectionInput): Promise<boolean> {
    setMcpMessage('Saving connection…');
    try { await addMcpServer(connection); await refreshMcp(); return true; }
    catch (error) { setMcpMessage(error instanceof Error ? error.message : 'Could not save the connection.'); return false; }
  }
  async function removeConnection(name: string): Promise<boolean> {
    setMcpMessage('Removing connection…');
    try { await removeMcpServer(name); await refreshMcp(); return true; }
    catch (error) { setMcpMessage(error instanceof Error ? error.message : 'Could not remove the connection.'); return false; }
  }
  async function restoreConnection(name: string) {
    try { await restoreMcpServer(name); await refreshMcp(); }
    catch (error) { setMcpMessage(error instanceof Error ? error.message : 'Could not restore the connection.'); }
  }

  const composer = (
    <Composer
      text={text} onTextChange={setText} onSend={() => void send()}
      onStop={() => void session.stop()}
      model={session.model} models={agent?.models ?? []} onModelChange={session.chooseModel}
      homeModelId={session.homeModelId} effort={session.effort} onEffortChange={session.setEffort}
      running={running} stopping={session.stopping} steering={session.steering}
      capabilities={agent?.capabilities ?? []}
      knowledgeSources={agent?.knowledgeSources} selectedSources={selectedSources}
      onToggleSource={source => setSelectedSources(current => current.includes(source) ? current.filter(item => item !== source) : [...current, source])}
      skills={skills} selectedSkills={selectedSkills} onSelectSkill={name => setSelectedSkills(current => [...current, name])} onRemoveSkill={name => setSelectedSkills(current => current.filter(item => item !== name))}
      goal={goal} onGoalChange={hosted ? undefined : setGoal}
      mcpServers={mcpServers} mcpMessage={mcpMessage} mcpLoginUrl={mcpLoginUrl} onMcpOpen={hosted ? undefined : () => void refreshMcp()} onMcpRefresh={() => void refreshMcp()} onMcpLogin={name => void loginMcp(name)} onMcpAdd={addConnection} onMcpRemove={removeConnection} onMcpRestore={name => void restoreConnection(name)}
      images={images} imageError={imageError} attaching={attaching} onAttachImages={files => void attachImages(files)} onRemoveImage={index => setImages(current => current.filter((_, i) => i !== index))}
      validating={session.validating || preparingGithub}
    />
  );

  return <div className={`app ${sidebar ? 'sidebar-toggled' : ''}`}>
    <aside className={`sidebar ${sidebar ? 'open' : ''}`}>
      <div className="top"><div className="brand"><img className="brandmark" src={eutelsatLogo} alt="Eutelsat" /></div><div className="topbuttons">
        <button className="iconbtn" aria-label="Toggle sidebar" onClick={() => setSidebar(!sidebar)}><Icon name="panel" /></button>
        <button className="iconbtn" aria-label="Search" onClick={() => setSearch(true)}><Icon name="search" /></button>
      </div></div>
      <nav className="nav" aria-label="Main navigation">{navigation.filter(item => hosted ? item.path !== '/customize' : item.path !== '/changes').map(item => <button key={item.path} className={(section ? `/${section}` : '/') === item.path ? 'active' : ''} onClick={() => visit(item.path, item.path === '/')}><Icon name={item.icon} />{item.label}</button>)}</nav>
      {!hosted && <><div className="section-label">Projects</div><div className="empty-side">{agent ? agent.repository : 'No repository connected'}</div></>}
      <div className="section-label">Recent</div>{session.recent.length ? session.recent.map(chat => <div className="chat-row" key={chat.id}>
        <button className={`session ${session.selectedId === chat.id ? 'active' : ''}`} onClick={() => openImplementation(chat.id)}><i className={`session-dot ${chat.running ? 'session-dot-running' : ''}`} role={chat.running ? 'img' : undefined} aria-label={chat.running ? 'Running' : undefined} aria-hidden={!chat.running} /><span>{chat.title}</span></button>
        <div className="chat-actions"><button className="chat-menu-trigger" aria-label={`Actions for ${chat.title}`} aria-expanded={chatMenu === chat.id} disabled={chat.running || (running && session.selectedId === chat.id)} onClick={() => setChatMenu(chatMenu === chat.id ? null : chat.id)}>⋯</button>
          {chatMenu === chat.id && <div className="chat-menu" role="menu">
            <button role="menuitem" onClick={() => { setChatMenu(null); setChatName(chat.title); setChatError(''); setChatDialog({ action: 'rename', id: chat.id, title: chat.title }); }}>Rename</button>
            <button role="menuitem" className="chat-delete" onClick={() => { setChatMenu(null); setChatError(''); setChatDialog({ action: 'delete', id: chat.id, title: chat.title, mode: chat.mode }); }}>Delete</button>
          </div>}
        </div>
      </div>) : <div className="empty-side">No recent sessions</div>}
      <div className="bottom">{hosted ? <details className="hosted-account">
        <summary className="profile">
          <span className="avatar" aria-hidden="true">{Array.from(accountLabel)[0]?.toLocaleUpperCase()}</span>
          <bdi className="profile-label" title={accountLabel}>{accountLabel}</bdi>
          <Icon name="chev" />
        </summary>
        <form method="post" action="/api/agent/signout"><button type="submit">Sign out</button></form>
      </details> : <button className="profile" onClick={() => visit('/customize')}><span className="avatar">A</span>Agrippa workspace</button>}</div>
    </aside>
    <main className={`main ${reviewOpen && !section ? 'review-open' : ''}`}>
      <header className="header"><div className="row"><button className="iconbtn mobile-toggle" aria-label="Open sidebar" onClick={() => setSidebar(!sidebar)}><Icon name="panel" /></button><span className="header-title">{page ? page[0] : messages.length ? 'Agent session' : ''}</span></div><div className="header-actions">
        {!section && session.jiraWork && !session.proposal && <a className="domain-secondary proposal-chat-link" href={session.jiraWork.url} target="_blank" rel="noreferrer"><Icon name="ticket" /> {session.jiraWork.key} ↗</a>}
        {!section && session.proposal && <button className="domain-secondary proposal-chat-link" onClick={() => visit(`/tickets?proposal=${session.proposal!.id}`)}><Icon name="ticket" /> {session.proposal.key}</button>}
        <WorkspaceTour hosted={hosted} codingAvailable={agent?.codingWorker === 'agentcore'}
          ready={!!agent && session.historyLoaded}
          firstVisit={!section && !text && !running && !session.recent.length} />
        <span className="preview">Preview</span>
      </div></header>
      {section && !page ? <div className="view"><h1>Page not found</h1><button onClick={() => visit('/')}>Go to new chat</button></div> : section === 'changes' && hosted ? <ExternalChanges
        requestedId={searchParams.get('change')} onSelect={id => visit(id ? '/changes?change=' + id : '/changes')}
        onChat={id => openImplementation(id)} onProject={repo => { visit('/', true); setText(`Open ${repo} in this session and summarize the project structure.`); }} />
        : section === 'tickets' ? <JiraTicketsPage jira={jira} loading={jiraLoading} onOpen={setSelectedTicket}
        proposalId={searchParams.get('proposal')} onOpenImplementation={openImplementation}
        hosted={hosted} cloudCoding={agent?.codingWorker === 'agentcore'} onConnectJira={() => visit('/knowledge?connect=atlassian')}
        onPlanIssue={key => visit('/planning?' + new URLSearchParams({ issue: key }))} /> : section === 'planning' ?
        <SprintPlanning hosted={hosted} jiraConnectionAvailable={jira?.connectionAvailable} issueKey={searchParams.get('issue')}
          onConnectJira={() => visit('/knowledge?connect=atlassian')} onClearIssue={() => visit('/planning')} /> : section === 'knowledge' ? <Knowledge hosted={hosted} /> : page ? <div className="view"><h1>{page[0]}</h1><p>{page[1]}</p><div className="empty-card"><h2>{page[2]}</h2><p>{page[3]}</p></div></div> : messages.length ? (
        <div className="chat">
          <div className="messages" aria-label="Conversation">
            {turns.map((turn, index) => <div key={turn.id}>
              {turn.prompt && (editingMessage?.id === turn.id ? <div ref={editorRef} className="inline-editor" onKeyDown={event => { if (event.key === 'Escape' && !running && !editorRef.current?.querySelector('[aria-label="Model and thinking level"][aria-expanded="true"]')) setEditingMessage(null); }}>
                <Composer inline text={editingMessage.text} onTextChange={value => setEditingMessage(current => current ? { ...current, text: value } : current)}
                  onSend={() => { const value = editingMessage.text.trim(); if (value && !running) void session.send(value, turn.id, () => setEditingMessage(null)); }}
                  onCancel={() => setEditingMessage(null)} onStop={() => void session.stop()} model={session.model} models={agent?.models ?? []} onModelChange={session.chooseModel}
                  homeModelId={session.homeModelId} effort={session.effort} onEffortChange={session.setEffort} running={running} stopping={session.stopping} steering={session.steering}
                  validating={false} />
              </div> : index === turns.length - 1 && turn.prompt.turnStatus === 'completed' && !running && !turn.activity.some(item => item.role === 'user')
                ? <button className="user-msg editable-message" aria-label="Edit last message" onClick={() => setEditingMessage({ id: turn.id, text: turn.prompt!.text })}><UserMessageContent message={turn.prompt} /></button>
                : <div className="user-msg"><UserMessageContent message={turn.prompt} /></div>)}
              {turn.activity.some(item => item.role === 'agent' || item.role === 'activity') && <AgentActivity items={turn.activity.filter(item => item.role === 'agent' || item.role === 'activity')} finished={!(running && session.activeRunId === turn.id)} />}
              {turn.activity.filter(item => item.role === 'user' || item.role === 'interaction').map(item => <div key={item.id} className={item.role === 'user' ? 'user-msg' : 'interaction-history'}>{item.text}</div>)}
              {turn.answer && <ChatAnswer text={turn.answer.text} citations={citations} onOpenDocument={setDocumentCitation} />}
              {turn.prompt?.knowledge && <ChatSources knowledge={turn.prompt.knowledge} onOpenDocument={setDocumentCitation} />}
            </div>)}
          </div>
          {documentCitation && <DocumentCitationDialog key={documentCitation.id} citation={documentCitation} onClose={() => setDocumentCitation(null)} />}
          {session.activity && !session.interactions.length && <p className="status" role="status">{session.activity}</p>}
          {session.error && <p className="notice" role="alert">{session.error}</p>}
          {session.publication?.pullRequest && <p className="status">Draft pull request: <a href={session.publication.pullRequest.url} target="_blank" rel="noopener noreferrer">#{session.publication.pullRequest.number} ↗</a></p>}
          {session.repositories.map(repo => repo.publication?.pullRequest && <p className="status" key={repo.id}><a href={repo.publication.pullRequest.url} target="_blank" rel="noreferrer">{repo.repository} · Draft PR #{repo.publication.pullRequest.number} ↗</a></p>)}
          {session.currentGoal && <div className="goal-controls" aria-label="Current goal"><span className="goal-objective"><strong>Goal</strong> · {session.currentGoal.status} <span>{session.currentGoal.objective}</span></span><div>{session.currentGoal.status === 'paused' && <button disabled={running} onClick={session.resumeGoal}>Resume</button>}<button disabled={running} onClick={() => void session.clearGoal()}>Clear</button></div></div>}
          <JiraDraftCard drafts={jira?.drafts.filter(draft => draft.sessionId === session.selectedId) ?? []} onOpen={setSelectedTicket} />
          {!!session.externalChanges.length && <div className="changes-card">{session.externalChanges.map(change => <button className="changes-card-file" key={change.id}
            onClick={() => visit('/changes?change=' + change.id)}><Icon name="ticket" /><span className="file-path">{change.title} · {change.target}</span><span>Review ›</span></button>)}</div>}
          {session.mode === 'code' && <ChangesCard files={files} onReview={openReview} />}
          {session.mode === 'code' && !files.length && <div className="workspace-review"><button className="review-button" disabled={agentCore && running} onClick={() => openReview()}>Review changes</button></div>}
          {session.interactions.map(interaction => <InteractionCard key={interaction.id} interaction={interaction} responding={session.responding} onRespond={answer => void session.respond(interaction.id, answer)} />)}
          {composer}
          <div className="status">{agentCore ? `AgentCore worker · ${session.repositoryLabel}` : session.mode === 'code' ? `${session.worker === 'docker' ? 'Docker worker' : 'Full host access'} · ${session.github ? `${session.github.repository} · ${session.github.branch}` : `${session.repositoryPath}${session.branch ? ` · ${session.branch}` : ''}`}` : hosted ? 'AWS dev workspace' : 'Read-only chat · Start a new chat to make changes'}{session.model && ` · ${session.model.provider}`}</div>
        </div>
      ) : (
        <div className="center">
          <div className="landing">
            <div className="context-line">
              {agent?.codingWorker === 'agentcore' && <span className="select-button" title={agent.revision}><Icon name="code" />{agent.repository} · {agent.revision.slice(0, 8)}</span>}
              {!hosted && <><details className="repository-picker" ref={repositoryPickerRef} onToggle={event => { if (event.currentTarget.open && githubConfigured && !githubRepositories.length) void loadGitHubRepositories(); }}>
                <summary className="select-button"><Icon name="code" />{githubSelected?.repository ?? session.repositoryPath.split('/').filter(Boolean).at(-1) ?? 'Choose a repository'}<Icon name="chev" /></summary>
                <div className="repository-menu">
                  <label className="repository-path">Local repository<input aria-label="Repository path" value={session.repositoryPath} disabled={session.validating || preparingGithub} onChange={event => { setGithubSelected(null); session.setRepositoryPath(event.target.value); }} placeholder="/absolute/path/to/repository" /></label>
                  {githubConfigured && <div className="github-repositories"><input aria-label="Search GitHub repositories" placeholder="Search GitHub repositories…" value={repoSearch} onChange={event => setRepoSearch(event.target.value)} /><div className="context-heading">GitHub</div>
                    {githubRepositories.filter(repo => repo.fullName.toLowerCase().includes(repoSearch.toLowerCase())).map(repo => <button type="button" key={repo.fullName} onClick={() => void selectGitHubRepository(repo)}>{repo.fullName}{githubSelected?.repository === repo.fullName && <span>✓</span>}</button>)}
                    {githubNextPage && <button type="button" onClick={() => void loadGitHubRepositories(githubNextPage)}>Load more</button>}
                  </div>}
                  {githubMessage && <p className="repository-message" role="status">{githubMessage}</p>}
                </div>
              </details>
              <details className="repository-picker" ref={branchPickerRef} onToggle={event => { if (event.currentTarget.open) void loadBranches(); }}>
                <summary className="select-button">⑂ {githubSelected?.branch || session.branch || 'Working tree'}<Icon name="chev" /></summary>
                <div className="repository-menu branch-menu">
                  <input aria-label="Search branches" placeholder="Search branches" value={branchSearch} onChange={event => setBranchSearch(event.target.value)} />
                  {githubSelected ? githubBranches.filter(branch => branch.name.toLowerCase().includes(branchSearch.toLowerCase())).map(branch => <button type="button" aria-pressed={githubSelected.branch === branch.name} key={branch.name} onClick={() => { setGithubSelected({...githubSelected,branch:branch.name,sha:branch.sha}); if (branchPickerRef.current) branchPickerRef.current.open = false; }}>{branch.name}{githubSelected.branch === branch.name && <span>✓</span>}</button>) : <><button type="button" aria-pressed={!session.branch} onClick={() => { session.setBranch(''); if (branchPickerRef.current) branchPickerRef.current.open = false; }}>Working tree <small>Includes local changes</small></button>
                  {branches.filter(name => name.toLowerCase().includes(branchSearch.toLowerCase())).map(name => <button type="button" aria-pressed={session.branch === name} key={name} onClick={() => { session.setBranch(name); if (branchPickerRef.current) branchPickerRef.current.open = false; }}>{name}{session.branch === name && <span>✓</span>}</button>)}</>}
                  {branchMessage && <small>{branchMessage}</small>}
                  <small>Branches start from their committed state.</small>
                </div>
              </details></>}
              <span className="select-button"><Icon name="cloud" />{session.model?.provider ?? 'Local workspace'}</span>
            </div>
            {composer}
            {!hosted && <div className="suggestions">
              {suggestions.map(item => (
                <button className="suggestion" key={item.title} onClick={() => {
                  setText(item.prompt);
                  document.querySelector<HTMLTextAreaElement>('#prompt')?.focus();
                }}>
                  <Icon name={item.icon} /><span>{item.title}</span><small>{item.description}</small><span className="chev">›</span>
                </button>
              ))}
            </div>}
            {session.error || githubMessage ? <p className="hint" role="status">{session.error || githubMessage}</p> : agent && !hosted && (
              <p className="hint">{session.mode === 'code' ? agent.codingWorker === 'docker' ? 'Commands run in an isolated Docker checkout.' : 'Full access allows unsandboxed commands and network access without approval.' : `Read-only repository snapshot at ${agent.revision.slice(0, 8)}.`}</p>
            )}
          </div>
        </div>
      )}
      {reviewOpen && !section && session.mode === 'code' && session.selectedId && <ChangeReview key={trackedRepository?.id ?? 'primary'} files={files} running={running} loading={reviewLoading} error={reviewError} applied={!!appliedVersion && (!files.length || appliedVersion === review?.version)} applying={applying || publishing} onApply={agentCore ? undefined : () => { if (review) setConfirmApply(review.version); }} onPublish={publishTarget ? openPublish : undefined} pendingPublication={!!pendingPublication} pullRequest={publishedTicketPR} onClose={() => setReviewOpen(false)} onRefresh={() => void refreshChanges(true)} sessionId={session.selectedId} focusedPath={focusedPath}
        repositories={session.repositories} primaryRepository={session.repositoryLabel} repositoryId={trackedRepository?.id} onRepositoryChange={chooseReviewRepository} />}
    </main>

    {selectedTicket && <JiraReview key={selectedTicket.id} selected={selectedTicket} jira={jira} running={running && session.selectedId === selectedTicket.sessionId} onClose={() => setSelectedTicket(null)} onChanged={refreshJira} />}
    {publishDialog && publishTarget && <div className="scrim" onClick={() => { if (!publishing) setPublishDialog(false); }}><div className="dialog chat-dialog publish-dialog" role="dialog" aria-modal="true" aria-labelledby="publish-title" onClick={event => event.stopPropagation()}>
      <h2 id="publish-title">{pendingPublication ? 'Resume draft pull request' : 'Create draft pull request'}</h2>
      <p>{pendingPublication ? 'Resume publishing the patch approved in the previous attempt.' : 'Publish the reviewed patch on a new branch.'} <strong>{publishTarget.repository}</strong> · Base <code>{publishTarget.branch}</code></p>
      <label>Title<input aria-label="Pull request title" maxLength={200} value={publishTitle} disabled={publishing || !!pendingPublication} onChange={event => setPublishTitle(event.target.value)} /></label>
      <label>Description<textarea aria-label="Pull request description" maxLength={20000} rows={5} value={publishBody} disabled={publishing || !!pendingPublication} onChange={event => setPublishBody(event.target.value)} /></label>
      {publishError && <p role="alert">{publishError}</p>}
      <div className="chat-dialog-actions">
        <button disabled={publishing} onClick={() => setPublishDialog(false)}>Cancel</button>
        <button className="primary-action" disabled={publishing || !publishTitle.trim()} onClick={() => void publishChanges()}>{publishing ? 'Publishing…' : pendingPublication ? 'Resume publishing' : 'Create draft PR'}</button>
      </div>
    </div></div>}
    {confirmApply && <div className="scrim" onClick={() => { if (!applying) setConfirmApply(null); }}><div className="dialog chat-dialog" role="dialog" aria-modal="true" aria-labelledby="apply-title" onClick={event => event.stopPropagation()}><h2 id="apply-title">Apply changes?</h2><p>Apply the reviewed changes to {session.repositoryPath}? Changes that conflict with the current repository will not be applied.</p><div className="chat-dialog-actions"><button disabled={applying} onClick={() => setConfirmApply(null)}>Cancel</button><button className="primary-action" disabled={applying || running} onClick={() => void applyChanges()}>{applying ? 'Applying…' : 'Apply changes'}</button></div></div></div>}
    {search && <div className="scrim" onClick={() => setSearch(false)}><div className="dialog" role="dialog" aria-label="Search sessions" onClick={event => event.stopPropagation()}><input autoFocus placeholder="Search sessions" aria-label="Search sessions" /><p>Search will be available when session history is connected.</p><button onClick={() => setSearch(false)}>Close</button></div></div>}
    {chatDialog && <div className="scrim" onClick={() => { if (!chatSaving) setChatDialog(null); }}><div className="dialog chat-dialog" role="dialog" aria-modal="true" aria-labelledby="chat-dialog-title" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape' && !chatSaving) setChatDialog(null); }}>
      <h2 id="chat-dialog-title">{chatDialog.action === 'rename' ? 'Rename chat' : 'Delete chat?'}</h2>
      {chatDialog.action === 'rename' ? <form onSubmit={event => { event.preventDefault(); void updateChat(); }}><input autoFocus aria-label="Chat name" value={chatName} maxLength={120} onChange={event => setChatName(event.target.value)} /><div className="chat-dialog-actions"><button type="button" disabled={chatSaving} onClick={() => setChatDialog(null)}>Cancel</button><button className="primary-action" disabled={chatSaving || !chatName.trim()} type="submit">Save</button></div></form> : <><p>Delete “{chatDialog.title}” and its saved conversation?{chatDialog.mode === 'code' && ' Its isolated workspace and changes will also be deleted.'} This cannot be undone.</p><div className="chat-dialog-actions"><button autoFocus disabled={chatSaving} onClick={() => setChatDialog(null)}>Cancel</button><button className="delete-action" disabled={chatSaving} onClick={() => void updateChat()}>Delete chat</button></div></>}
      {chatError && <p role="alert">{chatError}</p>}
    </div></div>}
  </div>;
}

function UserMessageContent({ message }: { message: Message }) {
  return <>{message.images?.length ? <div className="message-images">{message.images.map((image, index) => <img key={`${image.name}-${index}`} src={image.url} alt={image.name} />)}</div> : null}{message.skills?.length ? <div className="message-skills">{message.skills.map(name => <span className="composer-skill" key={name}>{name}</span>)}</div> : null}{message.text}</>;
}

function AgentActivity({ items, finished }: { items: Message[]; finished: boolean }) {
  return <details className="run-activity" key={finished ? 'finished' : 'running'} open={!finished}>
    <summary>{finished ? 'Worked' : 'Working…'}<span className="activity-chevron" aria-hidden="true">›</span></summary>
    <div className="run-activity-content">{items.map(message => message.role === 'activity'
      ? <ActivityBlock key={message.id} entries={message.entries ?? []} />
      : <div key={message.id} className="agent-msg activity-commentary"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown></div>
    )}</div>
  </details>;
}

function ActivityBlock({ entries }: { entries: ActivityEntry[] }) {
  const groups: ActivityEntry[][] = [];
  for (const entry of entries) {
    const last = groups.at(-1);
    if (entry.kind === 'tool' && last?.[0].kind === 'tool') last.push(entry);
    else groups.push([entry]);
  }
  return <>{groups.map(group => {
    const first = group[0];
    if (first.kind === 'thinking') return <details className="activity-detail" key={`thinking:${first.id}`}>
      <summary>Thought<span className="activity-chevron" aria-hidden="true">›</span></summary>
      <div className="activity-thought">{first.text}</div>
    </details>;
    const tools = group.filter((entry): entry is Extract<ActivityEntry, { kind: 'tool' }> => entry.kind === 'tool');
    const running = tools.some(tool => tool.status === 'running');
    const label = tools.every(tool => tool.tool === 'command') ? `${running ? 'Running' : 'Ran'} ${tools.length} ${tools.length === 1 ? 'command' : 'commands'}`
      : tools.every(tool => tool.tool === 'read_repository_file' || tool.tool === 'list_repository_files') ? `Explored ${tools.length} ${tools.length === 1 ? 'file' : 'files'}`
      : `${running ? 'Using' : 'Used'} ${tools.length} ${tools.length === 1 ? 'tool' : 'tools'}`;
    return <details className="activity-detail" key={`tools:${first.id}`} open={running || undefined}>
      <summary>{label}<span className="activity-chevron" aria-hidden="true">›</span></summary>
      <div className="activity-tools">{tools.map(entry => <div key={entry.id} className="tool-activity-row">
        <span aria-label={entry.status === 'unfinished' ? 'not completed' : entry.status}>{entry.status === 'running' ? '◌' : entry.status === 'completed' ? '✓' : '×'}</span>
        <div><span>{entry.tool === 'read_repository_file' ? 'Read file' : entry.tool === 'list_repository_files' ? 'List files' : entry.tool === 'command' ? 'Run command' : entry.tool === 'file_change' ? 'Edit files' : entry.tool}{entry.detail && <> <code>{entry.detail}</code></>}{entry.exitCode != null && entry.exitCode !== 0 && ` (exit ${entry.exitCode})`}{entry.status === 'unfinished' && ' (not completed)'}</span>{entry.output && <details className="command-output" open={entry.status === 'running'}><summary>Output</summary><pre>{entry.output}</pre></details>}</div>
      </div>)}</div>
    </details>;
  })}</>;
}
