export interface AgentStatus {
  repository: string;
  revision: string;
  defaultModelId: string;
  models: AgentModel[];
}

export interface AgentModel {
  id: string;
  model: string;
  label: string;
  provider: string;
  efforts: string[];
  defaultEffort: string | null;
  switchableFrom?: string[];
}

export type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'delta' | 'message'; itemId: string; text: string }
  | { type: 'thinking_delta'; itemId: string; kind: 'summary' | 'content'; index: number; text: string }
  | { type: 'thinking_done'; itemId: string; summary: string[]; content: string[] }
  | { type: 'steer'; itemId: string; text: string }
  | { type: 'tool'; itemId: string; tool: string; detail: string; status: 'running' | 'completed' | 'failed' }
  | { type: 'done'; status: 'completed' | 'interrupted' | 'failed'; message?: string };

export interface SavedChatSummary {
  id: string; title: string; updatedAt: string; modelId: string; homeModelId: string; effort: string | null;
}
export interface SavedChat extends SavedChatSummary {
  threadId: string | null;
  activeRunId: string | null;
  running: boolean;
  events: { requestId: string; prompt?: string; event?: AgentEvent }[];
}

export async function listAgentSessions(): Promise<SavedChatSummary[]> {
  const response = await fetch('/api/agent/sessions');
  if (!response.ok) throw new Error('Could not load recent chats.');
  return (await response.json()).sessions;
}

export async function getAgentSession(id: string): Promise<SavedChat> {
  const response = await fetch(`/api/agent/sessions/${id}`);
  if (!response.ok) throw new Error('Could not load this chat.');
  return response.json();
}

export async function saveChatSettings(id: string, modelId: string, effort: string | null) {
  const response = await fetch(`/api/agent/sessions/${id}/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ modelId, effort }),
  });
  if (!response.ok) throw new Error('Could not save chat model settings.');
}

async function chatMutation(id: string, method: 'PATCH' | 'DELETE', payload?: object) {
  const response = await fetch(`/api/agent/sessions/${id}`, { method, ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}) });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Could not update this chat.');
  }
}
export const renameAgentSession = (id: string, title: string) => chatMutation(id, 'PATCH', { title });
export const deleteAgentSession = (id: string) => chatMutation(id, 'DELETE');

export async function getAgentStatus(signal: AbortSignal): Promise<AgentStatus> {
  const response = await fetch('/api/agent/status', { signal });
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Start the local agent API to ask a repository question.');
  }
  return response.json();
}

async function post(sessionId: string, operation: 'turns' | 'interrupt' | 'steer', data: object) {
  const response = await fetch(`/api/agent/sessions/${sessionId}/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'Could not reach the local agent API.');
  }
  return response;
}

export async function streamTurn(
  sessionId: string,
  requestId: string,
  prompt: string,
  followup: boolean,
  modelId: string,
  effort: string | null,
  onEvent: (event: AgentEvent) => void,
) {
  const response = await post(sessionId, 'turns', { requestId, prompt, followup, modelId, effort });
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    throw new Error('The agent API did not return a stream.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('The agent stream ended before the turn finished.');
      pending += value;
      let end = pending.indexOf('\n');
      while (end !== -1) {
        const event: AgentEvent = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        onEvent(event);
        if (event.type === 'done') return event.status;
        end = pending.indexOf('\n');
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function interruptTurn(sessionId: string, requestId: string) {
  await post(sessionId, 'interrupt', { requestId });
}

export async function steerTurn(sessionId: string, requestId: string, prompt: string) {
  const messageId = crypto.randomUUID();
  await post(sessionId, 'steer', { requestId, prompt, messageId });
  return messageId;
}
