# ISE-agrippa capability gaps

This comparison uses the local ISE-agrippa checkout at commit `38cdbb0` and the current Agrippa workspace. Fixture verification refers to local checks. ISE source paths in the guides are relative to the sibling `ISE-agrippa` checkout.

| Capability | agrippa-web | Gap |
| --- | --- | --- |
| [Jira Cloud](./jira/README.md) | Fixture verified | Hosted chat reads, scoped ticket work, analytics, planning, requirements publication, and reviewed edits, comments and transitions use per-user OAuth. |
| [Atlassian OAuth](./atlassian-oauth/README.md) | Fixture verified | Hosted per-user grants back the Jira workflows. Live Atlassian verification remains. |
| [Confluence](./confluence/README.md) | Fixture verified | User-scoped page search, lookup and citations. Live Atlassian verification remains. |
| [CodeSense](./codesense/README.md) | Fixture verified | Read-only indexed repo questions through Codex. Live access and ingestion pending. |
| [GitHub](./github/README.md) | Fixture verified | Hosted multi-repo work, reviewed draft PRs, and reviewed private template provisioning with team access. The hosted repository and branch picker is deferred. |
| [Code and symbol index](./code-index/README.md) | Fixture verified | Incremental file and symbol search, optional semantic retrieval, repository grants and commit citations. Push-triggered indexing and additional branch indexes remain. |
| [Ticket lifecycle](./ticket-workflow/README.md) | Fixture verified | Hosted Jira import, pinned scoping, scope approval, linked implementation, patch review, draft PR publishing, and reviewed Jira amendments with reruns. Live AWS verification remains. |
| [Agent workflows](./agent-workflows/README.md) | Fixture verified | Interactive Codex chat, steering, and multi-repo coding in hosted worker fixtures. |
| [Legere chat](./legere-chat/README.md) | Fixture verified | The shared chat uses Jira, Confluence, Jama and uploaded document tools. Document citations include figures. Dig Deeper is deferred. |
| [Document ingestion](./document-ingest/README.md) | Fixture verified | Hosted uploads, invite sharing and revocation, optional semantic retrieval, and figure citations. Higher-throughput processing remains rollout work. |
| [External change approvals](./change-approval/README.md) | Fixture verified | Owner-scoped queue for Jira and Jama writes and private GitHub provisioning. Existing workflow-specific reviews remain available. |
| [Jama Connect / MCP](./jama/README.md) | Fixture verified | Search, traceability, requirements publication, and reviewed standard field edits, comments and trace links. Live tenant verification remains. |
| [Requirements workflow](./requirements/README.md) | Partial | Cited extraction and saved review are connected. Reviewed Jama batches and Jira Epic/child creation are connected. Live tenant verification remains. |
| [Jira analytics](./jira-analytics/README.md) | Fixture verified | Hosted read-only sprint analytics and Codex explanations. Live Jira verification pending. |
| [Sprint planning](./sprint-planning/README.md) | Fixture verified | Hosted plans, reusable shared rosters, OR-Tools scheduling, Codex estimates, and reviewed Jira labels and time estimates. Live AWS/Jira verification remains. |
| [CloudWatch](./cloudwatch/README.md) | Missing | Read-only log discovery, Logs Insights queries and correlation tracing. |
| [Microsoft Teams](./teams/README.md) | Missing | Bot identity linking, chat, ticket actions and thread notifications. |
| [Hosted platform](./hosted-platform/README.md) | AWS dev stack | Cognito, Bedrock chat, cited extraction, encrypted state and optional AgentCore V2 coding workers. Live AWS verification remains. |
| [Model Lab](./model-lab/README.md) | Partial | Model picker is present. Admin catalog, probes/evals, role routing and fallback are missing. |
| [Model Gateway](./model-gateway/README.md) | Missing | Machine-to-machine model API, client quotas and authenticated playground. |
| [Usage reporting](./usage-reporting/README.md) | Missing | Per-model usage, estimated cost and admin dashboard. |
| [Dev deployment](./dev-deployment/README.md) | Missing | Admin deployment of a published ticket branch to a development target. |
| [Email notifications](./email-notifications/README.md) | Missing | SES-backed lifecycle notifications. |
| [Feedback](./feedback/README.md) | Missing | Cross-product feedback form and persistence. |

## Deployment verification

The [AWS runbook](../../../../infrastructure/README.md) covers optional integration settings and tenant smoke tests for Bedrock, AgentCore, Atlassian, Jira, Jama, CodeSense and GitHub. CloudWatch, Teams, usage reporting, deployment actions, notifications and feedback are separate from the core workflows above.

[The application README](../../README.md) describes the local gateway, provider selection, and working developer workflows.
