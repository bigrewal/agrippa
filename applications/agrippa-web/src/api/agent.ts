export interface AgentStatus {
  accountLabel?: string;
  hosted?: boolean;
  codingWorker?: 'docker' | 'agentcore';
  repository: string;
  repositoryPath: string;
  revision: string;
  defaultModelId: string;
  models: AgentModel[];
  capabilities?: AgentCapability[];
  knowledgeSources?: KnowledgeSource[];
}

export type KnowledgeSource = 'jira' | 'confluence' | 'documents';
type CitationSource = KnowledgeSource | 'jama' | 'github';
export const knowledgeSourceLabels: Record<CitationSource, string> = {
  jira: 'Jira', confluence: 'Confluence', documents: 'Uploaded documents', jama: 'Jama', github: 'GitHub',
};
export type KnowledgeCitation = { id: string; title: string; location?: string } & (
  { source: 'jira' | 'confluence' | 'jama' | 'github'; url: string } |
  ({ source: 'documents'; documentId: string } & ({ sectionId: string; figureId?: never } | { figureId: string; sectionId?: never }))
);
export type KnowledgeSourcesEvent = {
  type: 'knowledge_sources';
  citations: KnowledgeCitation[];
  states: { source: KnowledgeSource; status: 'found' | 'empty' | 'unavailable' }[];
};
export interface AgentCapability { id: string; label: string; description: string; status: string }
export interface ImageAttachment { name: string; url: string }
export interface AgentSkill { name: string; description: string }
export interface AgentGoal { objective: string; status: string; tokensUsed: number }
export interface GitHubSource { repository: string; branch: string; revision: string; canPush?: boolean }
export interface GitHubPublication { status: 'preparing' | 'prepared' | 'pushed' | 'created'; version: string; title: string; body: string; branch: string; base: string; pullRequest?: { number: number; url: string; draft: boolean } }
export interface McpServer { name: string; authStatus: string; runtimeStatus: string | null; tools: string[]; toolsError: boolean; managed: boolean; url?: string; clientId?: string; callbackUrl?: string; hasClientSecret?: boolean; scopes?: string[]; removed?: boolean; login?: { status: string; error?: string | null } | null }
export interface McpConnectionInput { name: string; url: string; clientId: string; clientSecret: string; scopes: string; callbackUrl: string; editing?: boolean }
export async function addMcpServer(connection: McpConnectionInput): Promise<void> {
  const response = await fetch('/api/agent/mcp/servers', { method: connection.editing ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(connection) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not add the connection.');
}

export async function getMcpServers(): Promise<McpServer[]> {
  const response = await fetch('/api/agent/mcp/servers');
  if (!response.ok) throw new Error('Could not load connections.');
  return (await response.json()).servers;
}
export async function reloadMcpServers(sessionId: string): Promise<void> {
  const response = await fetch(`/api/agent/sessions/${sessionId}/mcp-refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (!response.ok) { const result = await response.json(); throw new Error(result.error || 'Could not refresh connections.'); }
}
export async function signInMcp(name: string): Promise<string> {
  const response = await fetch(`/api/agent/mcp/servers/${encodeURIComponent(name)}/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not start sign-in.');
  return result.authorizationUrl;
}
export async function removeMcpServer(name: string): Promise<void> {
  const response = await fetch(`/api/agent/mcp/servers/${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (!response.ok) { const result = await response.json(); throw new Error(result.error || 'Could not remove the connection.'); }
}
export async function restoreMcpServer(name: string): Promise<void> {
  const response = await fetch(`/api/agent/mcp/servers/${encodeURIComponent(name)}/restore`, { method: 'POST' });
  if (!response.ok) { const result = await response.json(); throw new Error(result.error || 'Could not restore the connection.'); }
}

export async function discoverSkills(repositoryPath: string, sessionId?: string): Promise<AgentSkill[]> {
  const response = sessionId
    ? await fetch(`/api/agent/sessions/${sessionId}/capabilities`)
    : await fetch('/api/agent/discover', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repositoryPath }) });
  if (!response.ok) throw new Error('Could not load skills.');
  return (await response.json()).skills;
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

export interface AgentInteraction {
  id: string; kind: 'command' | 'file' | 'permissions' | 'question' | 'elicitation'; itemId: string;
  source?: string;
  reason?: string; command?: string; cwd?: string; grantRoot?: string;
  networkApprovalContext?: unknown; additionalPermissions?: unknown; decisions?: string[];
  decisionDetails?: { id: string; label: string; details: unknown }[];
  questions?: { id: string; header: string; question: string; isOther?: boolean; isSecret?: boolean; options?: { label: string; description: string }[] | null }[];
  isBlocking?: boolean;
  elicitation?: { mode: 'form' | 'url' | 'json'; message: string; serverName: string; url?: string; schema?: { required?: string[]; properties: Record<string, { type: string; title?: string; description?: string; choices?: { value: string; label: string }[]; format?: string }> } };
}
export type InteractionResponse = { decision: string } | { answers: Record<string, string> } | { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> };

export interface JiraDraft {
  id: string; sessionId: string; runId: string; projectKey: string; issueType: string; summary: string; description: string;
  state: 'draft' | 'creating' | 'created' | 'uncertain'; version: string; createdAt: string; chatTitle?: string;
  issue?: { key: string; url: string }; error?: string | null;
}
export interface JiraState { configured: boolean; site: string | null; drafts: JiraDraft[]; connectionAvailable?: boolean; writable?: boolean }
export interface JiraWork { key: string; title: string; url: string }
export interface AssignedJiraIssue { key: string; url: string; summary: string; status: string | null; issueType: string | null; sessionId: string | null }
export interface WorkspaceRepository extends GitHubSource { id: string; canPublish?: boolean; publication?: GitHubPublication }

export type AgentEvent =
  | { type: 'status'; message: string }
  | { type: 'external_change'; change: import('./changes').ExternalChangeSummary }
  | { type: 'delta' | 'message'; itemId: string; text: string }
  | { type: 'thinking_delta'; itemId: string; kind: 'summary' | 'content'; index: number; text: string }
  | { type: 'thinking_done'; itemId: string; summary: string[]; content: string[] }
  | { type: 'steer'; itemId: string; text: string }
  | { type: 'tool'; itemId: string; tool: string; detail: string; status: 'running' | 'completed' | 'failed'; output?: string; exitCode?: number }
  | { type: 'tool_output'; itemId: string; text: string }
  | { type: 'interaction'; interaction: AgentInteraction }
  | { type: 'interaction_resolved'; interactionId: string; outcome: string; summary?: { question: string; answer: string }[] }
  | { type: 'jira_draft'; draft: JiraDraft }
  | { type: 'jira_work'; issue: JiraWork }
  | { type: 'open_jira_work'; sessionId: string }
  | { type: 'workspace_repository'; repository: WorkspaceRepository }
  | KnowledgeSourcesEvent
  | { type: 'goal'; goal: AgentGoal | null }
  | { type: 'done'; status: 'completed' | 'interrupted' | 'failed'; message?: string };

export interface SavedChatSummary {
  id: string; title: string; updatedAt: string; modelId: string; homeModelId: string; effort: string | null; mode?: 'ask' | 'code'; repositoryPath?: string; branch?: string;
  running: boolean;
}
export interface SavedChat extends SavedChatSummary {
  worker?: 'docker' | 'agentcore';
  repositoryLabel?: string;
  threadId: string | null;
  activeRunId: string | null;
  goal?: AgentGoal | null;
  github?: GitHubSource;
  publication?: GitHubPublication;
  jiraWork?: JiraWork;
  repositories?: WorkspaceRepository[];
  proposal?: { id: string; key: string; title: string; jiraIssue?: { key: string; url: string } };
  events: { requestId: string; prompt?: string; images?: ImageAttachment[]; skills?: string[]; sources?: KnowledgeSource[]; event?: AgentEvent }[];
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

export async function getJira(): Promise<JiraState> {
  const response = await fetch('/api/agent/jira');
  if (!response.ok) throw new Error('Could not load Jira drafts.');
  return response.json();
}
export async function getAssignedJiraIssues(cursor?: string, signal?: AbortSignal): Promise<{ issues: AssignedJiraIssue[]; nextPageToken: string | null }> {
  const query = cursor ? '?' + new URLSearchParams({ cursor }) : '';
  const response = await fetch('/api/agent/jira/assigned' + query, { signal });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not load your assigned Jira tickets.');
  return result;
}

export async function startJiraWork(key: string): Promise<string> {
  const response = await fetch('/api/agent/jira/work', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not open the Jira work session.');
  return result.sessionId;
}
export async function updateJiraDraft(draft: JiraDraft, changes: Pick<JiraDraft, 'projectKey' | 'issueType' | 'summary' | 'description'>): Promise<JiraDraft> {
  const response = await fetch(`/api/agent/jira/drafts/${draft.sessionId}/${draft.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...changes, version: draft.version }) });
  if (!response.ok) { const result = await response.json().catch(() => null); throw new Error(result?.error || 'Could not save the draft.'); }
  return (await response.json()).draft;
}
export async function createJiraIssue(draft: JiraDraft): Promise<JiraDraft> {
  const response = await fetch(`/api/agent/jira/drafts/${draft.sessionId}/${draft.id}/create`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: draft.version }) });
  if (!response.ok) { const result = await response.json().catch(() => null); throw new Error(result?.error || 'Could not create the Jira issue.'); }
  return (await response.json()).draft;
}
export async function reconcileJiraDraft(draft: JiraDraft, resolution: 'not-created' | 'created', issueKey?: string): Promise<JiraDraft> {
  const response = await fetch(`/api/agent/jira/drafts/${draft.sessionId}/${draft.id}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: draft.version, resolution, issueKey }) });
  if (!response.ok) { const result = await response.json().catch(() => null); throw new Error(result?.error || 'Could not update the ticket.'); }
  return (await response.json()).draft;
}

export async function getWorkspaceDiff(id: string, repositoryId?: string): Promise<{ diff: string; version: string }> {
  const query = repositoryId ? '?' + new URLSearchParams({ repository: repositoryId }) : '';
  const response = await fetch(`/api/agent/sessions/${id}/diff${query}`);
  if (!response.ok) { const error = await response.json().catch(() => null); throw new Error(error?.error || 'Could not load changes.'); }
  return response.json();
}

export async function applyWorkspaceChanges(id: string, version: string): Promise<void> {
  const response = await fetch(`/api/agent/sessions/${id}/apply`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version }) });
  if (!response.ok) { const error = await response.json().catch(() => null); throw new Error(error?.error || 'Could not apply changes.'); }
}

export async function validateRepository(path: string): Promise<string> {
  const response = await fetch('/api/agent/repositories/validate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
  if (!response.ok) { const error = await response.json().catch(() => null); throw new Error(error?.error || 'Could not open this repository.'); }
  return (await response.json()).path;
}

export async function getRepositoryBranches(path: string): Promise<{ current: string | null; branches: { name: string; revision: string }[] }> {
  const response = await fetch('/api/agent/repositories/branches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
  if (!response.ok) { const error = await response.json().catch(() => null); throw new Error(error?.error || 'Could not load branches.'); }
  return response.json();
}

export async function githubPatStatus(): Promise<boolean> {
  const response = await fetch('/api/agent/github/pat/status');
  return response.ok && (await response.json()).configured === true;
}
export async function githubDiscover(data: { kind: 'repositories' | 'branches'; repository?: string; page?: number }): Promise<{ repositories?: { fullName: string; private: boolean; defaultBranch: string | null }[]; branches?: { name: string; sha: string }[]; nextPage: number | null }> {
  const response = await fetch('/api/agent/github/pat/discover', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not browse GitHub.'); return result;
}
export async function prepareGitHubRepository(repository: string, branch: string, sha: string): Promise<{ path: string; repository: string; branch: string; revision: string }> {
  const response = await fetch('/api/agent/github/pat/prepare', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({repository,branch,sha}) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not open GitHub repository.'); return result;
}
export async function publishGitHubChanges(id: string, version: string, title: string, body: string, repositoryId?: string): Promise<GitHubPublication> {
  const response = await fetch(`/api/agent/sessions/${id}/publish`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({version,title,body,repositoryId}) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not publish the pull request.'); return result.publication;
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
  if (response.status === 401) throw new Error('Sign in again by reloading Agrippa.');
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Start the local agent API to ask a repository question.');
  }
  return response.json();
}

async function post(sessionId: string, operation: 'turns' | 'interrupt' | 'steer' | 'respond', data: object, signal?: AbortSignal) {
  const response = await fetch(`/api/agent/sessions/${sessionId}/${operation}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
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
  mode: 'ask' | 'code',
  repositoryPath: string,
  onEvent: (event: AgentEvent) => void,
  editOf?: string,
  onAccepted?: () => void,
  images?: ImageAttachment[],
  skills?: string[],
  goal?: boolean,
  resumeGoal?: boolean,
  branch?: string,
  sources?: KnowledgeSource[],
) {
  const controller = new AbortController();
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const refreshWatchdog = () => { clearTimeout(watchdog); watchdog = setTimeout(() => controller.abort(), 20_000); };
  const response = await post(sessionId, 'turns', { requestId, prompt, followup, modelId, effort, mode, repositoryPath, ...(editOf ? { editOf } : {}), ...(images?.length ? { images } : {}), ...(skills?.length ? { skills } : {}), ...(goal ? { goal } : {}), ...(resumeGoal ? { resumeGoal } : {}), ...(branch ? { branch } : {}), ...(sources && { sources }) }, controller.signal);
  if (!response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) {
    throw new Error('The agent API did not return a stream.');
  }
  onAccepted?.();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  refreshWatchdog();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('The agent stream ended before the turn finished.');
      refreshWatchdog();
      pending += value;
      let end = pending.indexOf('\n');
      while (end !== -1) {
        const event: AgentEvent | { type: 'heartbeat' } = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (event.type === 'heartbeat') { end = pending.indexOf('\n'); continue; }
        onEvent(event);
        if (event.type === 'done') return event.status;
        end = pending.indexOf('\n');
      }
    }
  } finally {
    clearTimeout(watchdog);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function clearAgentGoal(sessionId: string): Promise<void> {
  const response = await fetch(`/api/agent/sessions/${sessionId}/goal`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'clear' }) });
  if (!response.ok) { const result = await response.json().catch(() => null); throw new Error(result?.error || 'Could not clear the goal.'); }
}

export async function interruptTurn(sessionId: string, requestId: string) {
  await post(sessionId, 'interrupt', { requestId });
}

export async function steerTurn(sessionId: string, requestId: string, prompt: string) {
  const messageId = crypto.randomUUID();
  await post(sessionId, 'steer', { requestId, prompt, messageId });
  return messageId;
}

export async function respondToInteraction(sessionId: string, requestId: string, interactionId: string, response: InteractionResponse) {
  await post(sessionId, 'respond', { requestId, interactionId, ...response });
}
