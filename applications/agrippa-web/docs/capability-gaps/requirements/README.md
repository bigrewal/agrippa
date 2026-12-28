# Requirements extraction and transfer to Jama or Jira

**Status.** Agrippa can extract candidates from uploaded documents using Codex, verify source quotes, and save edited text and review selections. The extraction screen can publish reviewed items to configured Jama destinations and create a Jira Epic and its children through the user's Atlassian connection. Live tenant verification remains.

## ISE implementation

`POST /extractions` takes `{doc_id,improve_requirements?,derive_requirements?}` for a processed or indexed document and launches a REQUIREMENTS worker. Agent extraction tools read the document and submit candidates with a verdict, issues and mandatory location citations. The UI lists runs, displays candidate evidence and saves edits and selections with `PATCH /extractions/{id}`. Jama enrichment supplies compatible item types and field values. `GET /extractions/targets` supplies writable projects, types and parent options. `POST /extractions/{id}/upload` claims the run and returns `202` in AWS. The async worker processes selected candidates individually through the proposal/execution path. The UI polls `GET /extractions/{id}` for progress and per-candidate outcomes. The handler has a synchronous fallback for local/test environments.

`POST /jira-proposals` launches JIRA_ENRICH against the supplied `extraction_id`. The UI edits the resulting set and explicitly sends it via `POST /jira-proposals/{id}/send`. That handler returns `202` when queued, and the UI can poll `GET /jira-proposals/{id}`. The worker creates the Epic before its children. ISE applies `JIRA_DEFAULT_LABELS` and `JIRA_REQ_EXTRA_LABELS`.

## Transfer behavior

1. Reviewed Jama batches use [Jama](../jama/README.md) and [change approval](../change-approval/README.md). Treat each item as a separately tracked operation with a durable result and vendor ID. Present partial failures, retain unresolved candidates and reconcile ambiguous calls before retry.
2. Jira drafts include an editable Epic and one editable child title per selected requirement. Each issue retains its source links. Edit or deselect child drafts before submission. Use the reviewed create path, persist the Epic's key before attempting children, and attach children through the target project's configured parent field. On resume, skip issues that already have a recorded key and reconcile uncertain creates. Use [Jira configuration](../jira/README.md) for permissions, ADF and links.

## Acceptance

Run against an indexed fixture specification whose requirements cover early and late sections. Reject a fabricated citation. Review selected rows and verify an unselected candidate generates no external write. Inject failure after the first Jama item and after Epic creation and confirm retry preserves successful IDs and the correct parent.

ISE references: `applications/change_api/extractions.py`, `applications/change_api/jira_proposals.py`, `applications/shared/requirement_extractions.py`, `applications/shared/jira_proposals.py`, `applications/ai_agent/tools/extraction.py`, `docs/JAMA_REQUIREMENTS_STANDARD.md`.
