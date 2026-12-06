import { useEffect, useRef, useState } from 'react';
import { closeAgentSession, getAgentStatus, interruptTurn, streamTurn, type AgentStatus } from '../../api/agent';
import { finishActivity, updateActivity, type Message } from './timeline';

export function useAgentSession() {
  const [agent, setAgent] = useState<AgentStatus>();
  const [modelId, setModelId] = useState('');
  const [effort, setEffort] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [activity, setActivity] = useState('');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const activeRun = useRef<{ sessionId: string; requestId: string } | null>(null);
  const sessionId = useRef<string | null>(null);
  const followup = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    getAgentStatus(controller.signal).then(setAgent).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, []);

  const model = agent?.models?.find(choice => choice.id === (modelId || agent.defaultModelId));

  function chooseModel(id: string) {
    if (sessionId.current || activeRun.current) return;
    setModelId(id);
    setEffort('');
  }

  async function send(prompt: string) {
    if (!model || !prompt || activeRun.current) return;
    const id = sessionId.current ??= crypto.randomUUID();
    const requestId = crypto.randomUUID();
    activeRun.current = { sessionId: id, requestId };
    setRunning(true);
    setActivity('Starting Codex…');
    setError('');
    setMessages(previous => [...previous, { id: requestId, role: 'user', text: prompt }]);
    try {
      const status = await streamTurn(id, requestId, prompt, followup.current, model.id, effort || model.defaultEffort || null, event => {
        if (event.type === 'status') {
          setActivity(event.message);
        } else if (event.type === 'done') {
          setActivity(event.status === 'interrupted' ? 'Run stopped.' : '');
          setError(event.status === 'failed' ? event.message || 'The Codex turn failed.' : '');
          setMessages(previous => finishActivity(previous, requestId));
        } else if (event.type === 'tool' || event.type === 'thinking_delta' || event.type === 'thinking_done') {
          setMessages(previous => updateActivity(previous, requestId, event));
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
    }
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
    if (sessionId.current) void closeAgentSession(sessionId.current).catch(() => {});
    sessionId.current = null;
    followup.current = false;
    setMessages([]);
    setActivity('');
    if (agent) setError('');
  }

  return { agent, model, effort, chooseModel, setEffort, messages, activity, error, running, stopping, send, stop, reset };
}
