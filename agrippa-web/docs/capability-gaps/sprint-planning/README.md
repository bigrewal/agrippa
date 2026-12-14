# Jira sprint planning and optimization

**Gap.** agrippa-web has no sprint planning workspace. ISE-agrippa can select Jira issues, manage engineers and capacity, generate a schedule and explicitly push plan metadata to Jira.

## ISE implementation

`/plan/plans` provides list/create and per-plan detail/edit/delete, with copy, optimize, status and push actions. `/plan/engineers` manages a roster. `POST /plan/jira/search` and `/plan/jira/natural-search` fetch data through the caller's Jira OAuth. The second endpoint turns natural language into JQL. The UI sends tickets, engineers with skills/leave/free-time, dependencies and dates to the plan API. `/optimize` launches an ECS worker using `PLAN_ID` and `PLANS_TABLE_NAME`. `plan_optimizer/optimizer.py` uses OR-Tools CP-SAT. Effort precedence is manual mandays, Jira original estimate, story points, AI mandays, then a default. Hard constraints cover one engineer per scheduled ticket, matching skills or a manual pin, leave, dependencies and no overlap. Free-time overage is a penalty. Unscheduled work and warnings are returned with the schedule. The owner explicitly pushes the completed plan. The ISE code uses a reusable plan label and sets Jira **Original Estimate** for AI-estimated tickets. Re-push reconciles removed tickets. It returns the label, Jira filter URL and counts.

## Build in agrippa-web

1. Add plans, engineer profiles and immutable optimization inputs. Use typed lists such as `tickets[{key,priority,labels,original_estimate_seconds,manual_mandays}]`, `engineers[{id,skills,blocked_days,free_time_pct,default_hours_per_day}]` and `dependencies[{from_key,to_key}]`, plus start/end and default day length. Build issue selection on [Jira search](../jira/README.md).
2. Package the Python optimizer and estimator as a background worker. Use a durable record per version with `queued/optimizing/complete/failed` status. Validate dates and dependencies before dispatch. Persist schedule, dropped and bumped tickets, metrics, warnings and solver status. Use the existing OR-Tools model for parity. Prevent an old worker from overwriting newer edits.
3. Add ticket selection, roster/calendar, dependency editing, result review and Gantt display. Show why work was dropped and which inputs were manually entered or estimated. Bind Jira push to a specific completed plan version and present labels and changed estimates for review.
4. Apply writes with the owner's OAuth. Use stable labels, capture each label/estimate/removal result, persist the last pushed schedule, and reconcile partial results on retry. Allow the plan to be used without writing to Jira.

## Acceptance

Schedule a fixture with leave, a hard skill mismatch, a manually assigned ticket and a dependency. Verify correct ordering, no overlap and sensible unscheduled reasons. Modify the plan while a prior job is running and verify it cannot overwrite the edited version. Push twice in a Jira test project and check the stable label and removed-ticket reconciliation.

ISE references: `applications/plan_api/lambda_function.py`, `applications/plan_api/jira_fetcher.py`, `applications/plan_optimizer/optimizer.py`, `applications/plan_optimizer/SCHEDULING_LOGIC.md`, `applications/ui/src/data/PlanAPI.js`, `infrastructure/app_stacks/plan_stack.py`.
