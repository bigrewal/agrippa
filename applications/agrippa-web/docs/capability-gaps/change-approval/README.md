# Review and apply changes to external systems

**Current state.** Hosted chat proposes Jira edits, comments and transitions, Jama edits, comments and trace links, and private GitHub template provisioning. The owner reviews the proposed values and decision history in **Changes**. The gateway checks credentials, target drift, expiry and version before applying an approved change. Hosted Codex workers receive propose tools. The gateway retains the write credentials. [AWS configuration](../../../../../infrastructure/README.md#reviewed-changes-and-private-projects)

## ISE implementation

`shared/change_proposals.py` stores target, operation, before/after values, diff, requester, timestamps, status and result. Agents propose through `tools/change_proposal.py`. In AWS the task role has propose-only DynamoDB access. The browser uses `GET /changes?status=pending`, `GET /changes/{id}` and `POST /changes/{id}/approve` or `/reject`. `change_api` conditionally transitions the proposal, checks requester and expiry, and dispatches an executor via `shared/change_executors.py`. Executors reread live target state and check drift, then mark the decision applied or failed. The ISE expiry interval is seven days. The shared ISE queue is broadly visible to signed-in users and only the requester can action newly owned records.

## Design notes

1. Define `{id,owner,sourceRun,system,operation,target,before,after,version,status,expiresAt}` and immutable decision/audit records. Render structured field differences in a separate external review view. Reuse suitable display pieces from `ChangeReview.tsx`. Apply the target's access policy before showing proposal contents to other users.
2. Register propose-only tools that validate operation and destination, read current state and create a pending record. They return the proposal ID and diff. Place vendor write credentials and write-network access in a distinct executor service that the agent cannot invoke. The current local Code mode shares the host and cannot enforce that isolation by filtering environment variables alone.
3. On explicit approval, atomically claim the exact pending version and record the actor. Revalidate caller privileges and target allowlists. Compare the live record with `before`, then use conditional vendor writes where possible. Return a conflict on drift. Mark `applied` only on success and retain structured outcomes for failures or uncertain responses. Reconcile uncertain creates before accepting a retry.
4. Add registered executors one operation at a time. [Jama](../jama/README.md) is the ISE reference for field updates, comments, relationships and item creation. Keep Jira's existing draft reconciliation while migrating any shared mechanics.

## Acceptance

Show a proposal diff, reject it without a vendor call, and apply another exactly once under two concurrent approval requests. Verify owner/role rules, stale revisions, expiry, target drift, ambiguous vendor outcomes and lack of executor access from worker credentials.

ISE references: `docs/CHANGE_APPROVAL.md`, `applications/shared/change_proposals.py`, `applications/shared/change_executors.py`, `applications/change_api/lambda_function.py`, `applications/ui/src/components/ChangeReview/index.js`.
