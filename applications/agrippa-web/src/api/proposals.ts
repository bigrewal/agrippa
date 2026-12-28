export type ScopeFields = { scope: string; criteria: string; risk: string };
export type JiraEdit = { summary: string; requirements: string; criteria: string };
export type JiraEditPreview = { current: { summary: string; description: string }; sourceVersion: string; ticketVersion: number; draft: JiraEdit };

export type ImplementationTarget = { repository: string; branch: string; revision: string };

export type ProposalImplementation = {
  sessionId: string;
  github?: ImplementationTarget;
  status: 'running' | 'completed' | 'failed' | 'interrupted' | 'missing';
  applied: boolean;
  pullRequest?: { number: number; url: string; draft: boolean };
};

export type Proposal = ScopeFields & {
  id: string;
  key: string;
  title: string;
  repository: string;
  revision: string;
  description: string;
  version: number;
  stage: 'Submitted' | 'Scoping' | 'Scope failed' | 'In review' | 'Needs revision' | 'Ready to build';
  activity: { at: string; text: string }[];
  files: string[];
  scopeError: string | null;
  revisionNotes: string;
  implementation?: ProposalImplementation;
  context?: string;
  pendingJiraEdit?: { fields: JiraEdit } | null;
  jiraAmendment?: { fields: JiraEdit; appliedAt: string; implementationRunId?: string };
  jiraIssue?: { key: string; url: string; status: string | null; issueType: string | null; priority: string | null };
};

export type ProposalList = { repository: string; revision: string; proposals: Proposal[] };
export type ProposalAction =
  | { action: 'scope' | 'cancel' | 'rerun-implementation' }
  | { action: 'implement'; target: 'local' | 'agentcore' }
  | ({ action: 'implement'; target: 'github' } & ImplementationTarget)
  | ({ action: 'submit' | 'approve' | 'revise'; notes?: string } & ScopeFields);

async function request<T>(path: string, method = 'GET', data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/agent/proposals' + path, {
    method, signal,
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Could not reach the proposal service.');
  return result;
}

export function listProposals(signal?: AbortSignal) {
  return request<ProposalList>('', 'GET', undefined, signal);
}

export async function createProposal(title: string, description: string) {
  return (await request<{ proposal: Proposal }>('', 'POST', { title, description })).proposal;
}

export async function updateProposal(ticket: Proposal, action: ProposalAction) {
  return (await request<{ proposal: Proposal }>('/' + ticket.id, 'PATCH', { version: ticket.version, ...action })).proposal;
}

export function previewJiraEdit(ticket: Proposal, instruction: string) {
  return request<JiraEditPreview>(`/${ticket.id}/jira-amendment/preview`, 'POST', { version: ticket.version, instruction });
}

export async function approveJiraEdit(ticketId: string, preview: JiraEditPreview, fields: JiraEdit) {
  return (await request<{ proposal: Proposal }>(`/${ticketId}/jira-amendment/approve`, 'POST', {
    version: preview.ticketVersion, sourceVersion: preview.sourceVersion, ...fields,
  })).proposal;
}

export async function retryJiraEdit(ticket: Proposal) {
  return (await request<{ proposal: Proposal }>(`/${ticket.id}/jira-amendment/retry`, 'POST', { version: ticket.version })).proposal;
}

export type JiraIssuePreview = {
  issue: { key: string; url: string; summary: string; description: string; status: string | null; issueType: string | null; priority: string | null };
  source: { repository: string; revision: string };
  version: string;
  existing: Proposal | null;
};

export function previewJiraIssue(key: string) {
  return request<JiraIssuePreview>('/jira/preview', 'POST', { key });
}

export async function importJiraIssue(preview: JiraIssuePreview, context: string) {
  const result = await request<{ proposal: Proposal; created: boolean }>('/jira/import', 'POST', {
    key: preview.issue.key, version: preview.version, context,
  });
  return result.proposal;
}

export function implementationTargets(id: string, signal?: AbortSignal) {
  return request<{ github: ImplementationTarget[] }>('/' + id + '/implementation-targets', 'GET', undefined, signal);
}
