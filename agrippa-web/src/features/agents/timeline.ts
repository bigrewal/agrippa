import type { AgentEvent } from '../../api/agent';

type ToolEvent = Extract<AgentEvent, { type: 'tool' }>;
type ThinkingEvent = Extract<AgentEvent, { type: 'thinking_delta' | 'thinking_done' }>;

export type ActivityEntry =
  | { kind: 'thinking'; id: string; parts: Record<string, string>; text: string }
  | { kind: 'tool'; id: string; tool: string; detail: string; status: ToolEvent['status'] | 'unfinished' };

export interface Message {
  id: string;
  role: 'user' | 'agent' | 'activity';
  text: string;
  runId?: string;
  entries?: ActivityEntry[];
  finished?: boolean;
}

export function updateActivity(messages: Message[], runId: string, event: ToolEvent | ThinkingEvent): Message[] {
  const itemId = event.itemId;
  const group = messages.find(message => message.role === 'activity' && message.runId === runId && message.entries?.some(entry => entry.id === itemId && entry.kind === (event.type === 'tool' ? 'tool' : 'thinking')));
  const previous = group?.entries?.find(entry => entry.id === itemId && entry.kind === (event.type === 'tool' ? 'tool' : 'thinking'));
  let entry: ActivityEntry;
  if (event.type === 'tool') {
    entry = { kind: 'tool', id: itemId, tool: event.tool, detail: event.detail, status: event.status };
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

export function finishActivity(messages: Message[], runId: string): Message[] {
  return messages.map(message => message.role === 'activity' && message.runId === runId
    ? { ...message, finished: true, entries: message.entries?.map(entry => entry.kind === 'tool' && entry.status === 'running' ? { ...entry, status: 'unfinished' } : entry) }
    : message);
}
