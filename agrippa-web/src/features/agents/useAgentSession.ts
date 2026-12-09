import { useEffect, useRef, useState } from 'react';
import { deleteAgentSession, getAgentSession, getAgentStatus, interruptTurn, listAgentSessions, renameAgentSession, saveChatSettings, steerTurn, streamTurn, type AgentStatus, type SavedChat, type SavedChatSummary } from '../../api/agent';
import { finishActivity, updateActivity, type Message } from './timeline';

export function useAgentSession() {
  const [agent, setAgent] = useState<AgentStatus>();
  const [modelId, setModelId] = useState('');
  const [homeModelId, setHomeModelId] = useState('');
  const [effort, setEffortState] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [recent, setRecent] = useState<SavedChatSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activity, setActivity] = useState('');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [steering, setSteering] = useState(false);
  const activeRun = useRef<{ sessionId: string; requestId: string } | null>(null);
  const sessionId = useRef<string | null>(null);
  const followup = useRef(false);
  const selection = useRef(0);
  const pendingSettings = useRef<Promise<void>>(Promise.resolve());

  function refreshRecent() {
    return listAgentSessions().then(setRecent).catch(cause => setError(cause instanceof Error ? cause.message : 'Could not load recent chats.'));
  }

  function restore(chat: SavedChat) {
    let restored: Message[] = [];
    let lastDone: { status: 'completed' | 'interrupted' | 'failed'; message?: string } | undefined;
    for (const record of chat.events) {
      if (record.prompt !== undefined) { restored.push({ id: record.requestId, role: 'user', text: record.prompt }); lastDone = undefined; }
      const event = record.event;
      if (!event) continue;
      if (event.type === 'tool' || event.type === 'thinking_delta' || event.type === 'thinking_done') restored = updateActivity(restored, record.requestId, event);
      else if (event.type === 'done') { restored = finishActivity(restored, record.requestId); lastDone = event; }
      else if (event.type === 'steer') restored.push({ id: event.itemId, role: 'user', text: event.text });
      else if (event.type === 'delta' || event.type === 'message') {
        const existing = restored.find(message => message.id === event.itemId && message.role === 'agent');
        const text = event.type === 'delta' ? (existing?.text ?? '') + event.text : event.text;
        restored = existing ? restored.map(message => message === existing ? { ...message, text } : message) : [...restored, { id: event.itemId, role: 'agent', text }];
      }
    }
    setMessages(restored);
    sessionId.current = chat.id;
    setSelectedId(chat.id);
    setModelId(chat.modelId);
    setHomeModelId(chat.homeModelId);
    setEffortState(chat.effort ?? '');
    followup.current = !!chat.threadId;
    if (chat.running && chat.activeRunId) activeRun.current = { sessionId: chat.id, requestId: chat.activeRunId };
    else if (activeRun.current?.sessionId === chat.id) activeRun.current = null;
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
    getAgentStatus(controller.signal).then(setAgent).catch(cause => {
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

  async function send(prompt: string) {
    if (!model || !prompt || activeRun.current) return;
    const id = sessionId.current ??= crypto.randomUUID();
    setSelectedId(id);
    localStorage.setItem('agrippa.activeChat', id);
    if (!homeModelId) setHomeModelId(model.id);
    const requestId = crypto.randomUUID();
    activeRun.current = { sessionId: id, requestId };
    setRunning(true);
    setActivity('Starting Codex…');
    setError('');
    setMessages(previous => [...previous, { id: requestId, role: 'user', text: prompt }]);
    try {
      await pendingSettings.current;
      const status = await streamTurn(id, requestId, prompt, followup.current, model.id, effort || null, event => {
        if (event.type === 'status') {
          setActivity(event.message);
        } else if (event.type === 'done') {
          setActivity(event.status === 'interrupted' ? 'Run stopped.' : '');
          setError(event.status === 'failed' ? event.message || 'The Codex turn failed.' : '');
          setMessages(previous => finishActivity(previous, requestId));
        } else if (event.type === 'tool' || event.type === 'thinking_delta' || event.type === 'thinking_done') {
          setMessages(previous => updateActivity(previous, requestId, event));
        } else if (event.type === 'steer') {
          setMessages(previous => previous.some(message => message.id === event.itemId) ? previous : [...previous, { id: event.itemId, role: 'user', text: event.text }]);
        } else {
          setMessages(previous => {
            const existing = previous.find(message => message.id === event.itemId);
            const text = event.type === 'delta' ? (existing?.text ?? '') + event.text : event.text;
            return existing
              ? previous.map(message => message.id === existing.id ? { ...message, text } : message)
              : [...previous, { id: event.itemId, role: 'agent', text }];
          });
        }
      });
      if (status !== 'failed') followup.current = true;
    } catch (cause) {
      setActivity('');
      setMessages(previous => finishActivity(previous, requestId));
      setError(cause instanceof Error ? cause.message : 'The agent connection failed.');
    } finally {
      activeRun.current = null;
      setRunning(false);
      setStopping(false);
      void refreshRecent();
    }
  }

  async function steer(prompt: string): Promise<boolean> {
    const run = activeRun.current;
    if (!run || steering || stopping || !prompt) return false;
    setSteering(true);
    try {
      const messageId = await steerTurn(run.sessionId, run.requestId, prompt);
      if (sessionId.current === run.sessionId) setMessages(previous => previous.some(message => message.id === messageId) ? previous : [...previous, { id: messageId, role: 'user', text: prompt }]);
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not send guidance.');
      return false;
    } finally { setSteering(false); }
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
    followup.current = false;
    setMessages([]);
    setActivity('');
    if (agent) setError('');
  }

  return { agent, model, homeModelId, effort, chooseModel, setEffort, messages, recent, selectedId, openChat, activity, error, running, stopping, steering, send, steer, stop, reset, renameChat, deleteChat };
}
