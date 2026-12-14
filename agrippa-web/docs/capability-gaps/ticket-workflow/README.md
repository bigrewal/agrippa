# Ticket lifecycle and background agent runs

**Gap.** agrippa-web has interactive chats and Jira drafts. ISE-agrippa has independently tracked engineering proposals, background scoping and implementation, review and rerun history.

## ISE implementation

`POST /tickets` saves a proposal with requester, type, description, repository and optional reference repos, model and greenfield selection. It returns `202` and queues SCOPE. The current path uses `submitted → scoping → draft` or `enrichment_failed`. The older Lambda enrichment path remains in the code. Admin review can reject or send a draft to Jira. A Jira-linked ticket can be queued for implementation, then goes through `agent_queued → agent_running → sent_to_github/complete` or `agent_failed`. Greenfield has separate eligibility. The store enforces transitions. SQS and ECS handle async work and the agent records progress and result. `POST/GET/DELETE /agent/{ticket_id}` support launch, inspect and cancel. The ticket amendment path accepts `{update_prompt,mode,model?}` and guards in-flight states. It can update the linked Jira issue and then rerun SCOPE or CODER while keeping prompt history.

## Build in agrippa-web

1. Add a ticket entity linked to, but independently stored from, a chat. Include `{id,owner,type,title,description,repoRef,referenceRepos,status,version,jiraIssue,activeRunId,runHistory}`. Add list/detail/create and versioned transition endpoints. Implement the state table in one service so the browser, bot and worker use the same rules.
2. Keep analysis in a background job using Codex Ask and a validated output shape such as `{enrichedContent,impactedRepos,relevantFiles,risks,acceptanceCriteria}`. Persist results before exposing the reviewed draft. Put the Jira create action behind the existing reviewed draft behavior and link the returned Jira key. [Jira import](../jira/README.md) begins on a linked ticket and still queues scoping.
3. Add an implementation job that reuses the Code workspace and pins the trusted repository ref. Persist `runId`, mode, requester, job status, heartbeat, patch artifact and progress events. Claim jobs transactionally and use a versioned outbox or equivalent durable queue dispatch. Allow at most one active run per ticket. Cancel the scheduled job and reconcile late completions against the active run ID. [GitHub](../github/README.md) covers the reviewed publication step.
4. Add list/detail pages for progress, review, rejection, submission, linked Jira/PR URLs and amendments. Store the previous scope and prompt when rerunning. Present any Jira amendment and the external effects before confirmation. Implement server-side caller and role checks for every action. Aider and the Python ReAct loop are ISE runtime choices. The current Codex protocol can remain the execution engine.

## Acceptance

Create a proposal and let scoping finish with the browser closed. Verify the review can be resumed, competing transitions return a conflict, a launch failure is recoverable, an implementation result shows its patch and a cancelled run cannot overwrite a newer one. Validate amendments and Jira-imported tickets end to end.

ISE references: `applications/tickets_api/lambda_function.py`, `applications/tickets_api/tickets_client.py`, `applications/tickets_api/bedrock_enricher.py`, `applications/agent_launcher/lambda_function.py`, `applications/ai_agent/main.py`, `applications/ui/src/components/TicketDetail/index.js`.
