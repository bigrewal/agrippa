# Jira sprint planning and optimization

**Current state.** Agrippa saves user-scoped plans and reusable team rosters with optional invite sharing. Codex can find relevant Jira issues, suggest missing estimates and explain a completed plan. The Python optimizer schedules the saved inputs with OR-Tools CP-SAT. The estimate priority is manual, Jira Original Estimate, calibrated story points, optional Codex suggestion and one workday. Hosted publishing uses the caller’s Jira connection to reconcile labels and write explicitly selected estimates after review. Local fixtures cover this flow. Live AWS and Jira verification remain.

## ISE implementation

`/plan/plans` provides list/create and per-plan detail/edit/delete, with copy, optimize, status and push actions. `/plan/engineers` manages a roster. `POST /plan/jira/search` and `/plan/jira/natural-search` fetch data through the caller's Jira OAuth. The second endpoint turns natural language into JQL. The UI sends tickets, engineers with skills/leave/free-time, dependencies and dates to the plan API. `/optimize` launches an ECS worker using `PLAN_ID` and `PLANS_TABLE_NAME`. `plan_optimizer/optimizer.py` uses OR-Tools CP-SAT. Effort precedence is manual mandays, Jira original estimate, story points, AI mandays, then a default. Hard constraints cover one engineer per scheduled ticket, matching skills or a manual pin, leave, dependencies and no overlap. Free-time overage is a penalty. Unscheduled work and warnings are returned with the schedule. The owner explicitly pushes the completed plan. The ISE code uses a reusable plan label and sets Jira **Original Estimate** for AI-estimated tickets. Re-push reconciles removed tickets. It returns the label, Jira filter URL and counts.

## Agrippa workflow

1. Save, load, or share a team roster from the Team tab. Loading creates a copy in the current plan, and only the roster owner can update the shared template.
2. Select Jira work, set capacity and dependencies, and generate a schedule. The Schedule tab includes a timeline, an assignment table with estimate sources, and the reasons unscheduled work did not fit.
3. Review the label changes and select the estimates to publish. Agrippa binds estimates to a specific plan version and Jira connection, rereads each selected estimate before writing, and reports conflicts and unconfirmed updates.

## Acceptance

The local fixture checks roster ownership and revocation, plan copies, estimate precedence, schedule dependencies, conflicts and recovery after Jira accepts an estimate but its response is lost. For deployment configuration and the live smoke test, see [Schedule and publish a sprint](../../../../../infrastructure/README.md#schedule-and-publish-a-sprint).

ISE references: `applications/plan_api/lambda_function.py`, `applications/plan_api/jira_fetcher.py`, `applications/plan_optimizer/optimizer.py`, `applications/plan_optimizer/SCHEDULING_LOGIC.md`, `applications/ui/src/data/PlanAPI.js`, `infrastructure/app_stacks/plan_stack.py`.
