import { useEffect, useRef, useState } from 'react';
import { clearAgentGoal, deleteAgentSession, getAgentSession, getAgentStatus, interruptTurn, listAgentSessions, renameAgentSession, respondToInteraction, saveChatSettings, steerTurn, streamTurn, validateRepository, type AgentGoal, type AgentInteraction, type AgentStatus, type GitHubPublication, type GitHubSource, type ImageAttachment, type InteractionResponse, type SavedChat, type SavedChatSummary } from '../../api/agent';
import { finishActivity, updateActivity, type Message } from './timeline';

export function useAgentSession() {
  const [agent, setAgent] = useState<AgentStatus>();
  const [modelId, setModelId] = useState('');
  const [homeModelId, setHomeModelId] = useState('');
  const [mode, setModeState] = useState<'ask' | 'code'>('code');
  const [repositoryPath, setRepositoryPathState] = useState('');
  const [branch, setBranch] = useState('');
  const [github, setGithub] = useState<GitHubSource | undefined>();
  const [publication, setPublication] = useState<GitHubPublication | undefined>();
  const [effort, setEffortState] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [currentGoal, setCurrentGoal] = useState<AgentGoal | null>(null);
  const [interactions, setInteractions] = useState<(AgentInteraction & { runId: string })[]>([]);
  const [responding, setResponding] = useState(false);
  const [recent, setRecent] = useState<SavedChatSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activity, setActivity] = useState('');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [steering, setSteering] = useState(false);
  const [validating, setValidating] = useState(false);
  const validation = useRef(false);
  const activeRun = useRef<{ sessionId: string; requestId: string; accepted: Promise<boolean> } | null>(null);
  const sessionId = useRef<string | null>(null);
  const followup = useRef(false);
  const selection = useRef(0);
  const pendingSettings = useRef<Promise<void>>(Promise.resolve());

  function refreshRecent() {
    return listAgentSessions().then(setRecent).catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load recent chats.'));
  }

  function restore(chat: SavedChat) {
    let restored: Message[] = [];
    const requests = new Map<string, AgentInteraction & { runId: string }>();
    let lastDone: { status: 'completed' | 'interrupted' | 'failed'; message?: string } | undefined;
    for (const record of chat.events) {
      if (record.prompt !== undefined) { restored.push({ id: record.requestId, runId: record.requestId, role: 'user', text: record.prompt, images: record.images, skills: record.skills }); lastDone = undefined; }
      const event = record.event;
      if (!event) continue;
      if (event.type === 'interaction') requests.set(event.interaction.id, { ...event.interaction, runId: record.requestId });
      else if (event.type === 'interaction_resolved') { requests.delete(event.interactionId); restored.push({ id: `interaction:${event.interactionId}`, runId: record.requestId, role: 'interaction', text: interactionText(event) }); }
      else if (event.type === 'tool' || event.type === 'tool_output' || event.type === 'thinking_delta' || event.type === 'thinking_done') restored = updateActivity(restored, record.requestId, event);
      else if (event.type === 'goal') restored = updateActivity(restored, record.requestId, { type: 'tool', itemId: `goal:${record.requestId}`, tool: 'Goal', detail: event.goal ? `${event.goal.status} · ${event.goal.objective}` : 'Cleared', status: event.goal?.status === 'active' ? 'running' : 'completed' });
      else if (event.type === 'done') { restored = finishActivity(restored, record.requestId, event.status); for (const [key, pending] of requests) if (pending.runId === record.requestId) requests.delete(key); lastDone = event; }
      else if (event.type === 'steer') restored.push({ id: event.itemId, runId: record.requestId, role: 'user', text: event.text });
      else if (event.type === 'delta' || event.type === 'message') {
        const existing = restored.find(message => message.id === event.itemId && message.role === 'agent');
        const text = event.type === 'delta' ? (existing?.text ?? '') + event.text : event.text;
        restored = existing ? restored.map(message => message === existing ? { ...message, text } : message) : [...restored, { id: event.itemId, runId: record.requestId, role: 'agent', text }];
      }
    }
    setMessages(restored);
    const lastGoal = [...chat.events].reverse().find(record => record.event?.type === 'goal')?.event;
    setCurrentGoal(chat.goal === undefined ? lastGoal?.type === 'goal' ? lastGoal.goal : null : chat.goal);
    setInteractions([...requests.values()]);
    sessionId.current = chat.id;
    setSelectedId(chat.id);
    setModelId(chat.modelId);
    setHomeModelId(chat.homeModelId);
    setModeState(chat.mode ?? 'ask');
    setRepositoryPathState(chat.repositoryPath ?? '');
    setBranch(chat.branch ?? '');
    setGithub(chat.github);
    setPublication(chat.publication);
    setEffortState(chat.effort ?? '');
    followup.current = !!chat.threadId;
    if (chat.running && chat.activeRunId) activeRun.current = { sessionId: chat.id, requestId: chat.activeRunId, accepted: Promise.resolve(true) };
    else if (activeRun.current?.sessionId === chat.id) activeRun.current = null;
    if (!chat.running) setStopping(false);
    setActivity(chat.running ? 'Run in progress…' : lastDone?.status === 'interrupted' ? lastDone.message || 'Previous run stopped.' : '');
    setError(lastDone?.status === 'failed' ? lastDone.message || 'The previous run failed.' : '');
    setRunning(chat.running);
    localStorage.setItem('agrippa.activeChat', chat.id);
  }

  async function openChat(id: string) {
    if (activeRun.current) return;
    const request = ++selection.current;
    try {
      let chat = await getAgentSession(id);
      if (selection.current !== request) return;
      restore(chat);
      while (chat.running && selection.current === request) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        chat = await getAgentSession(id);
        if (selection.current === request) restore(chat);
      }
    } catch (cause) {
      if (selection.current === request) { activeRun.current = null; setRunning(false); setError(cause instanceof Error ? cause.message : 'Could not load this chat.'); }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    getAgentStatus(controller.signal).then(status => { setAgent(status); setRepositoryPathState(current => current || status.repositoryPath); }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    void refreshRecent();
    const saved = localStorage.getItem('agrippa.activeChat');
    if (saved) void openChat(saved);
    return () => controller.abort();
  }, []);

  const model = agent?.models?.find(choice => choice.id === (modelId || agent.defaultModelId));

  useEffect(() => {
    if (agent && selectedId && modelId && !agent.models.some(choice => choice.id === modelId)) {
      setError('The model used by this chat is not currently configured. Enable its provider to continue.');
    }
  }, [agent, selectedId, modelId]);

  function persistSettings(id: string, selectedModel: string, selectedEffort: string) {
    pendingSettings.current = pendingSettings.current.then(() => saveChatSettings(id, selectedModel, selectedEffort || null))
      .catch(cause => { setError(cause instanceof Error ? cause.message : 'Could not save chat settings.'); });
  }

  function chooseModel(id: string) {
    if (activeRun.current) return;
    const choice = agent?.models.find(item => item.id === id);
    if (!choice || (homeModelId && !(choice.switchableFrom?.includes(homeModelId) ?? choice.id === homeModelId))) return;
    setModelId(id);
    setEffortState('');
    if (sessionId.current) persistSettings(sessionId.current, id, '');
  }

  function setEffort(value: string) {
    setEffortState(value);
    if (sessionId.current && model) persistSettings(sessionId.current, model.id, value);
  }

  function setRepositoryPath(value: string) { if (!sessionId.current && !activeRun.current) { setRepositoryPathState(value); setBranch(''); } }

  async function prepareRepository() {
    if (mode !== 'code' || sessionId.current) return true;
    if (validation.current) return false;
    validation.current = true;
    setValidating(true);
    try { setRepositoryPathState(await validateRepository(repositoryPath)); setError(''); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open this repository.'); return false; }
    finally { validation.current = false; setValidating(false); }
  }

  async function send(prompt: string, editOf?: string, onAccepted?: () => void, images?: ImageAttachment[], skills?: string[], goal?: boolean, resumeGoal?: boolean, repositoryOverride?: string) {
    if (!model || (!prompt && !images?.length) || activeRun.current) return;
    const id = sessionId.current ??= crypto.randomUUID();
    setSelectedId(id);
    localStorage.setItem('agrippa.activeChat', id);
    if (!homeModelId) setHomeModelId(model.id);
    const requestId = crypto.randomUUID();
    let resolveAccepted!: (accepted: boolean) => void;
    const accepted = new Promise<boolean>(resolve => { resolveAccepted = resolve; });
    activeRun.current = { sessionId: id, requestId, accepted };
    setRunning(true);
    setActivity('Starting Codex…');
    setError('');
    let streamAccepted = false;
    if (!editOf) setMessages(previous => [...previous, { id: requestId, runId: requestId, role: 'user', text: prompt, images, skills }]);
    try {
      await pendingSettings.current;
      const status = await streamTurn(id, requestId, prompt, followup.current, model.id, effort || null, mode, repositoryOverride ?? repositoryPath, event => {
        if (event.type === 'status') {
          setActivity(event.message);
        } else if (event.type === 'done') {
          setActivity(event.status === 'interrupted' ? 'Run stopped.' : '');
          setError(event.status === 'failed' ? event.message || 'The Codex turn failed.' : '');
          setMessages(previous => finishActivity(previous, requestId, event.status));
        } else if (event.type === 'interaction') {
          setInteractions(previous => [...previous.filter(item => item.id !== event.interaction.id), { ...event.interaction, runId: requestId }]);
        } else if (event.type === 'interaction_resolved') {
          setInteractions(previous => previous.filter(item => item.id !== event.interactionId));
          setMessages(previous => previous.some(item => item.id === `interaction:${event.interactionId}`) ? previous : [...previous, { id: `interaction:${event.interactionId}`, runId: requestId, role: 'interaction', text: interactionText(event) }]);
        } else if (event.type === 'jira_draft') {
          setActivity('Ticket draft ready for review.');
        } else if (event.type === 'goal') {
          setCurrentGoal(event.goal);
          setMessages(previous => updateActivity(previous, requestId, { type: 'tool', itemId: `goal:${requestId}`, tool: 'Goal', detail: event.goal ? `${event.goal.status} · ${event.goal.objective}` : 'Cleared', status: event.goal?.status === 'active' ? 'running' : 'completed' }));
        } else if (event.type === 'tool' || event.type === 'tool_output' || event.type === 'thinking_delta' || event.type === 'thinking_done') {
          setMessages(previous => updateActivity(previous, requestId, event));
        } else if (event.type === 'steer') {
          setMessages(previous => previous.some(message => message.id === event.itemId) ? previous : [...previous, { id: event.itemId, runId: requestId, role: 'user', text: event.text }]);
        } else {
          setMessages(previous => {
            const existing = previous.find(message => message.id === event.itemId);
            const text = event.type === 'delta' ? (existing?.text ?? '') + event.text : event.text;
            return existing
              ? previous.map(message => message.id === existing.id ? { ...message, text } : message)
              : [...previous, { id: event.itemId, runId: requestId, role: 'agent', text }];
          });
        }
      }, editOf, () => {
        streamAccepted = true;
        resolveAccepted(true);
        if (editOf) setMessages(previous => [...previous.filter(message => message.runId !== editOf && message.id !== editOf), { id: requestId, runId: requestId, role: 'user', text: prompt, images: previous.find(message => message.id === editOf)?.images, skills: previous.find(message => message.id === editOf)?.skills }]);
        onAccepted?.();
      }, images, skills, goal, resumeGoal, !followup.current && !repositoryOverride ? branch : undefined);
      if (status !== 'failed') followup.current = true;
    } catch (cause) {
      if (streamAccepted) {
        // The gateway continues a run after a browser stream disconnects. Replay
        // its durable transcript instead of incorrectly marking the run failed.
        setActivity('Reconnecting to the agent…');
        let failures = 0;
        while (sessionId.current === id) {
          try {
            const chat = await getAgentSession(id);
            if (sessionId.current !== id) break;
            restore(chat);
            failures = 0;
            if (!chat.running) { followup.current = !!chat.threadId; break; }
          } catch {
            if (++failures >= 10) {
              setError('The agent connection was lost. Reopen this chat to check its current state.');
              break;
            }
            setActivity('Reconnecting to the agent…');
          }
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      } else {
        setActivity('');
        setMessages(previous => finishActivity(previous, requestId, 'failed'));
        setError(cause instanceof Error ? cause.message : 'The agent connection failed.');
      }
    } finally {
      resolveAccepted(false);
      activeRun.current = null;
      setRunning(false);
      setInteractions(previous => previous.filter(item => item.runId !== requestId));
      setStopping(false);
      void refreshRecent();
    }
  }

  async function clearGoal() {
    if (!sessionId.current || activeRun.current) return;
    try { await clearAgentGoal(sessionId.current); setCurrentGoal(null); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not clear the goal.'); }
  }

  function resumeGoal() {
    if (!currentGoal || currentGoal.status !== 'paused') return;
    void send('Continue working toward the existing goal.', undefined, undefined, undefined, undefined, false, true);
  }

  async function steer(prompt: string): Promise<boolean> {
    const run = activeRun.current;
    if (!run || steering || stopping || !prompt) return false;
    setSteering(true);
    try {
      const messageId = await steerTurn(run.sessionId, run.requestId, prompt);
      if (sessionId.current === run.sessionId) setMessages(previous => previous.some(message => message.id === messageId) ? previous : [...previous, { id: messageId, runId: run.requestId, role: 'user', text: prompt }]);
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send guidance.');
      return false;
    } finally { setSteering(false); }
  }

  async function respond(interactionId: string, answer: InteractionResponse) {
    const run = activeRun.current;
    if (!run || responding) return;
    setResponding(true);
    try { await respondToInteraction(run.sessionId, run.requestId, interactionId, answer); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not send your response.'); }
    finally { setResponding(false); }
  }

  async function renameChat(id: string, title: string) {
    await renameAgentSession(id, title);
    await refreshRecent();
  }

  async function deleteChat(id: string) {
    await deleteAgentSession(id);
    if (sessionId.current === id) reset();
    await refreshRecent();
  }

  async function stop() {
    const run = activeRun.current;
    if (!run || stopping) return;
    setStopping(true);
    try {
      if (!await run.accepted || activeRun.current !== run) return;
      await interruptTurn(run.sessionId, run.requestId);
    } catch (cause) {
      if (activeRun.current === run) {
        setStopping(false);
        setError(cause instanceof Error ? cause.message : 'Could not stop the run.');
      }
    }
  }

  function reset() {
    if (activeRun.current) return;
    selection.current++;
    sessionId.current = null;
    setSelectedId(null);
    localStorage.removeItem('agrippa.activeChat');
    setHomeModelId('');
    setModeState('code');
    setRepositoryPathState(agent?.repositoryPath ?? '');
    setBranch('');
    setGithub(undefined);
    setPublication(undefined);
    followup.current = false;
    setMessages([]);
    setCurrentGoal(null);
    setInteractions([]);
    setActivity('');
    if (agent) setError('');
  }

  return { agent, model, homeModelId, effort, chooseModel, setEffort, mode, repositoryPath, setRepositoryPath, branch, setBranch, github, setGithub, publication, setPublication, prepareRepository, validating, messages, recent, selectedId, openChat, activity, error, running, activeRunId: activeRun.current?.requestId, interactions, responding, respond, stopping, steering, send, steer, stop, reset, renameChat, deleteChat, currentGoal, clearGoal, resumeGoal };
}

function interactionText(event: Extract<import('../../api/agent').AgentEvent, { type: 'interaction_resolved' }>): string {
  if (event.summary?.length) return event.summary.map(item => `${item.question} ${item.answer}`).join('\n');
  return ({ accept: 'Approved', decline: 'Declined', cancel: 'Cancelled', 'mcp-accept': 'Response sent', 'mcp-decline': 'Request declined', 'mcp-cancel': 'Request cancelled', expired: 'Request expired', answered: 'Question skipped' } as Record<string, string>)[event.outcome] ?? 'Request resolved';
}
