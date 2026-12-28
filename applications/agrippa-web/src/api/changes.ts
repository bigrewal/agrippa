export type ChangeStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'conflict' | 'failed' | 'uncertain' | 'expired';
export type ExternalChangeSummary = { id: string; title: string; target: string };
export type ExternalChange = ExternalChangeSummary & {
  system: 'jira' | 'jama' | 'github'; version: number; status: ChangeStatus; url?: string;
  changes: { label: string; before: string; after: string }[];
  result?: { url: string; repository?: string }; error?: string; sessionId?: string;
};
export type ProjectTemplate = { id: string; label: string; team: string; permission: string; organization: string };

async function request<T>(suffix = '', data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/agent/changes' + suffix, { signal, ...(data && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  }) });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Could not complete this change request.');
  return result;
}
export const listExternalChanges = (signal?: AbortSignal) => request<{ changes: ExternalChange[]; templates: ProjectTemplate[] }>('', undefined, signal);
export const draftProject = (data: { templateId: string; name: string; description: string }) => request<{ change: ExternalChange }>('', data);
export const decideExternalChange = (change: ExternalChange, action: 'approve' | 'reject') =>
  request<{ change: ExternalChange }>('/' + change.id, { version: change.version, action });
