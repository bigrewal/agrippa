export type PlanningIssue = { key: string; estimate: number | null; skills: string[]; assignee: string | null };
export type PlanningMember = { id: string; name: string; skills: string[]; leave: string[]; capacity: number };
export type PlanningRoster = { id: string; version: number; name: string; members: PlanningMember[]; editable: boolean;
  invite?: { code: string; expiresAt: number } | null; readerCount?: number };
export type PlanningInput = {
  name: string; start: string; end: string; hoursPerDay: number;
  storyPointHours?: number | null; estimateMissing?: boolean;
  issues: PlanningIssue[]; members: PlanningMember[]; dependencies: { before: string; after: string }[];
};
export type PlanningResult = {
  dates: string[];
  assignments: { key: string; title: string; owner: string; dates: string[]; estimate: number; estimateSource: string; url: string | null }[];
  unscheduled: { key: string; title: string; reason: string }[];
  solverStatus: 'OPTIMAL' | 'FEASIBLE';
  capacityDays: number;
  usedDays: number;
  estimateWarning?: string;
};
export type Plan = {
  id: string;
  version: number;
  input: PlanningInput;
  result: PlanningResult | null;
  explanation: string | null;
  job: 'schedule' | 'explain' | 'publish' | null;
  error: string | null;
  publication: { label: string; jiraUrl: string; confirmed: number; failed: string[];
    estimates?: (JiraPlanningEstimate & { status: 'confirmed' | 'changed' | 'failed' })[] } | null;
};
export type JiraPlanningEstimate = { key: string; currentSeconds: number | null; proposedSeconds: number; source: 'Manual' | 'Codex' };
export type JiraPlanningReview = { version: number; label: string; add: string[]; remove: string[]; jiraUrl: string;
  estimateReviewId: string; estimates: JiraPlanningEstimate[]; unavailable: string[] };
export type JiraPlanningApproval = { version: number; estimateReviewId: string; estimateKeys: string[] };
type JiraIssue = { key: string; summary: string; status: string | null; url: string; originalEstimateSeconds: number | null };

async function request<T>(path = '', method = 'GET', data?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/agent/plans' + path, {
    method, signal, ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || 'Could not reach the planning gateway.');
  return result;
}

export function getPlans(signal?: AbortSignal) {
  return request<{ plans: Plan[]; jiraConfigured: boolean; jiraWritable: boolean; storyPointsAvailable?: boolean }>('', 'GET', undefined, signal);
}
export async function getPlan(id: string, signal?: AbortSignal) {
  return (await request<{ plan: Plan }>('/' + id, 'GET', undefined, signal)).plan;
}
export async function savePlan(input: PlanningInput, plan: Plan | null) {
  const result = plan
    ? await request<{ plan: Plan }>('/' + plan.id, 'PATCH', { version: plan.version, input })
    : await request<{ plan: Plan }>('', 'POST', input);
  return result.plan;
}
export async function runPlan(plan: Plan, action: NonNullable<Plan['job']>, approval?: JiraPlanningApproval) {
  return (await request<{ plan: Plan }>(`/${plan.id}/${action}`, 'POST', approval ?? { version: plan.version })).plan;
}
export async function previewPlanJira(plan: Plan) {
  return (await request<{ review: JiraPlanningReview }>(`/${plan.id}/jira-preview`)).review;
}
export async function searchPlanningIssues(query: string) {
  return (await request<{ issues: JiraIssue[] }>('/jira-search', 'POST', { query })).issues;
}
export async function getPlanningRosters(signal?: AbortSignal) {
  return (await request<{ rosters: PlanningRoster[] }>('/rosters', 'GET', undefined, signal)).rosters;
}
export async function savePlanningRoster(name: string, members: PlanningMember[], current?: PlanningRoster) {
  const result = await request<{ roster: PlanningRoster }>(current ? '/rosters/' + current.id : '/rosters', current ? 'PATCH' : 'POST',
    { name, members, version: current?.version });
  return result.roster;
}
export async function sharePlanningRoster(roster: PlanningRoster, action: 'invite' | 'revoke') {
  return (await request<{ roster: PlanningRoster }>(`/rosters/${roster.id}/share`, 'POST', { version: roster.version, action })).roster;
}
export async function joinPlanningRoster(code: string) {
  return (await request<{ roster: PlanningRoster }>('/rosters/join', 'POST', { code })).roster;
}
