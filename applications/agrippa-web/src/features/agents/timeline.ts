import type { AgentEvent, ImageAttachment, KnowledgeSource, KnowledgeSourcesEvent } from '../../api/agent';

type ToolEvent = Extract<AgentEvent, { type: 'tool' }>;
type ToolOutputEvent = Extract<AgentEvent, { type: 'tool_output' }>;
type ThinkingEvent = Extract<AgentEvent, { type: 'thinking_delta' | 'thinking_done' }>;

export type ActivityEntry =
  | { kind: 'thinking'; id: string; parts: Record<string, string>; text: string }
  | { kind: 'tool'; id: string; tool: string; detail: string; status: ToolEvent['status'] | 'unfinished'; output?: string; exitCode?: number };

export interface Message {
  id: string;
  role: 'user' | 'agent' | 'activity' | 'interaction';
  text: string;
  images?: ImageAttachment[];
  skills?: string[];
  sources?: KnowledgeSource[];
  knowledge?: KnowledgeSourcesEvent;
  runId?: string;
  entries?: ActivityEntry[];
  finished?: boolean;
  turnStatus?: 'completed' | 'failed' | 'interrupted';
}

export interface TranscriptTurn {
  id: string;
  prompt?: Message;
  activity: Message[];
  answer?: Message;
}

export function updateKnowledge(messages: Message[], runId: string, knowledge: KnowledgeSourcesEvent) {
  return messages.map(message => {
    if (message.id !== runId || message.role !== 'user') return message;
    if (!message.knowledge) return { ...message, knowledge };
    const citations = new Map([...message.knowledge.citations, ...knowledge.citations].map(citation => [citation.id, citation]));
    const states = new Map([...message.knowledge.states, ...knowledge.states].map(state => [state.source, state]));
    for (const { source } of citations.values()) {
      if (source !== 'jira' && source !== 'confluence' && source !== 'documents') continue;
      if (states.has(source)) states.set(source, { source, status: 'found' });
    }
    return { ...message, knowledge: { ...knowledge, citations: [...citations.values()], states: [...states.values()] } };
  });
}

// Steering messages belong to the current run, even though they are user messages.
export function groupTurns(messages: Message[]): TranscriptTurn[] {
  const turns: { id: string; prompt?: Message; items: Message[] }[] = [];
  for (const message of messages) {
    let turn = turns.at(-1);
    if (!turn || (message.role === 'user' && (!message.runId || message.runId === message.id))) {
      turn = { id: message.runId ?? message.id, items: [] };
      turns.push(turn);
      if (message.role === 'user') { turn.prompt = message; continue; }
    }
    turn.items.push(message);
  }
  return turns.map(({ id, prompt, items }) => {
    // Completed turns can receive bookkeeping or tool events after the final
    // message. Keep the latest response visible, while retaining all activity.
    let answerIndex = items.at(-1)?.role === 'agent' ? items.length - 1 : -1;
    if (answerIndex < 0 && prompt?.turnStatus) {
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].role === 'user') break;
        if (items[i].role === 'agent') { answerIndex = i; break; }
      }
    }
    return { id, prompt, activity: items.filter((_, index) => index !== answerIndex), answer: answerIndex < 0 ? undefined : items[answerIndex] };
  });
}

export function updateActivity(messages: Message[], runId: string, event: ToolEvent | ToolOutputEvent | ThinkingEvent): Message[] {
  const itemId = event.itemId;
  const entryKind = event.type === 'tool' || event.type === 'tool_output' ? 'tool' : 'thinking';
  const group = messages.find(message => message.role === 'activity' && message.runId === runId && message.entries?.some(entry => entry.id === itemId && entry.kind === entryKind));
  const previous = group?.entries?.find(entry => entry.id === itemId && entry.kind === entryKind);
  let entry: ActivityEntry;
  if (event.type === 'tool') {
    entry = { kind: 'tool', id: itemId, tool: event.tool, detail: event.detail, status: event.status, output: event.output ?? (previous?.kind === 'tool' ? previous.output : undefined), exitCode: event.exitCode };
  } else if (event.type === 'tool_output') {
    const prior: Extract<ActivityEntry, { kind: 'tool' }> = previous?.kind === 'tool' ? previous : { kind: 'tool', id: itemId, tool: 'command', detail: '', status: 'running' };
    entry = { ...prior, output: ((prior.output ?? '') + event.text).slice(0, 65_536) };
  } else {
    const parts = { ...(previous?.kind === 'thinking' ? previous.parts : {}) };
    if (event.type === 'thinking_delta') {
      const key = `${event.kind}:${event.index}`;
      parts[key] = (parts[key] ?? '') + event.text;
    } else {
      event.summary.forEach((text, index) => { if (text) parts[`summary:${index}`] = text; });
      event.content.forEach((text, index) => { if (text) parts[`content:${index}`] = text; });
    }
    const keys = Object.keys(parts);
    const selected = keys.some(key => key.startsWith('summary:')) ? 'summary:' : 'content:';
    const text = keys.filter(key => key.startsWith(selected)).sort((a, b) => Number(a.slice(selected.length)) - Number(b.slice(selected.length))).map(key => parts[key]).join('\n\n');
    if (!text) return messages;
    entry = { kind: 'thinking', id: itemId, parts, text };
  }
  if (group) return messages.map(message => message === group ? { ...message, entries: message.entries!.map(item => item === previous ? entry : item) } : message);
  const last = messages.at(-1);
  if (last?.role === 'activity' && last.runId === runId && !last.finished) {
    return [...messages.slice(0, -1), { ...last, entries: [...(last.entries ?? []), entry] }];
  }
  return [...messages, { id: `activity:${runId}:${messages.length}`, role: 'activity', text: '', runId, entries: [entry] }];
}

export function finishActivity(messages: Message[], runId: string, status?: Message['turnStatus']): Message[] {
  return messages.map(message => message.role === 'user' && message.id === runId && status ? { ...message, turnStatus: status } : message.role === 'activity' && message.runId === runId
    ? { ...message, finished: true, entries: message.entries?.map(entry => entry.kind === 'tool' && entry.status === 'running' ? { ...entry, status: 'unfinished' } : entry) }
    : message);
}
