# ISE-agrippa capability gaps

This comparison uses the local ISE-agrippa checkout at commit `38cdbb0` and the agrippa checkout at `6dc7c75`. It compares capabilities visible in source. It does not assert which optional features are enabled in a deployed environment. ISE source paths in the guides are relative to the sibling `ISE-agrippa` checkout. Proposed modules, contracts and safeguards are marked in each guide's implementation section.

| Capability | agrippa-web | Gap |
| --- | --- | --- |
| [Jira Cloud](./jira/README.md) | Partial | Draft, edit, create, search and issue lookup are present using a gateway account. Import and lifecycle updates are missing. |
| [Atlassian OAuth](./atlassian-oauth/README.md) | Missing | Per-user Jira and Confluence consent, token storage and connection state. |
| [Confluence](./confluence/README.md) | Missing | User-scoped page search, excerpts and citations. |
| [CodeSense](./codesense/README.md) | Missing | Repository discovery and deep code questions via the CodeSense service. |
| [GitHub](./github/README.md) | Partial | Local workspaces, PAT-backed remote selection and reviewed draft PR publication are present. Indexed discovery, multi-repo and greenfield workflows are missing. |
| [OpenSearch code index](./code-index/README.md) | Missing | Cross-repo semantic and symbol search, ingestion and an indexed repo picker. |
| [Ticket lifecycle](./ticket-workflow/README.md) | Partial | The local draft lifecycle exists. Durable proposals, scoping jobs, linked issue/PR progress and amendments are missing. |
| [Agent workflows](./agent-workflows/README.md) | Partial | Codex Ask and Code exist. ISE's task personas, multi-repo tools and Aider runtime are missing. |
| [Legere chat](./legere-chat/README.md) | Partial | Chat persistence and live interaction exist. Multi-source retrieval, citations and Dig Deeper are missing. |
| [Document ingestion](./document-ingest/README.md) | Missing | Upload, processing, indexing, access rules and source figures. |
| [External change approvals](./change-approval/README.md) | Partial | Jira creation and local patch apply have review. A generalized approvals queue and isolated executors are missing. |
| [Jama Connect / MCP](./jama/README.md) | Missing | Requirements search, traceability, comments and gated writes. |
| [Requirements workflow](./requirements/README.md) | Missing | Cited extraction, candidate review, Jama upload and Epic/child ticket proposals. |
| [Jira analytics](./jira-analytics/README.md) | Missing | Sprint resolution, worklogs, effort variance and breakdown coverage. |
| [Sprint planning](./sprint-planning/README.md) | Missing | Jira selection, engineering roster, OR-Tools schedule and reviewed Jira push. |
| [CloudWatch](./cloudwatch/README.md) | Missing | Read-only log discovery, Logs Insights queries and correlation tracing. |
| [Microsoft Teams](./teams/README.md) | Missing | Bot identity linking, chat, ticket actions and thread notifications. |
| [Hosted platform](./hosted-platform/README.md) | Missing | Shared identity, storage, worker orchestration, isolation and deployment infrastructure. |
| [Model Lab](./model-lab/README.md) | Partial | Model picker is present. Admin catalog, probes/evals, role routing and fallback are missing. |
| [Model Gateway](./model-gateway/README.md) | Missing | Machine-to-machine model API, client quotas and authenticated playground. |
| [Usage reporting](./usage-reporting/README.md) | Missing | Per-model usage, estimated cost and admin dashboard. |
| [Dev deployment](./dev-deployment/README.md) | Missing | Admin deployment of a published ticket branch to a development target. |
| [Email notifications](./email-notifications/README.md) | Missing | SES-backed lifecycle notifications. |
| [Feedback](./feedback/README.md) | Missing | Cross-product feedback form and persistence. |

## Implementation order

For Jira and Confluence, start with per-user Atlassian OAuth and wire the smallest read-only tools. CodeSense can be added independently once the service grants access. Add the OpenSearch code index before relying on index-backed repo discovery, or seed the GitHub picker with a configured repo allowlist. The existing Code workspace and diff viewer provide the starting point for reviewed PR publication.

For a shared rollout, establish hosted identity, owner-scoped run storage and isolated workers before putting user tokens, private documents or write credentials behind the gateway. Ticket and external change records provide the shared workflow for GitHub publication, requirements transfers, Teams actions and deployment. Document ingestion and the source adapters provide the inputs for Legere chat. Jira search also supports the analytics and planning guides.

`agrippa-web/README.md` describes the working local gateway, repo snapshots, Code workspaces, provider selection, chat interactions and Jira draft flow. Those features are already usable at the reviewed revision.
