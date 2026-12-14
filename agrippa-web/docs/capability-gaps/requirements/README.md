# Requirements extraction and transfer to Jama or Jira

**Gap.** agrippa-web can draft a Jira issue from chat. ISE-agrippa can turn an indexed specification into cited requirement candidates, review and create selected Jama items, or generate a separate Epic and child-ticket proposal.

## ISE implementation

`POST /extractions` takes `{doc_id,improve_requirements?,derive_requirements?}` for a processed or indexed document and launches a REQUIREMENTS worker. Agent extraction tools read the document and submit candidates with a verdict, issues and mandatory location citations. The UI lists runs, displays candidate evidence and saves edits and selections with `PATCH /extractions/{id}`. Jama enrichment supplies compatible item types and field values. `GET /extractions/targets` supplies writable projects, types and parent options. `POST /extractions/{id}/upload` claims the run and returns `202` in AWS. The async worker processes selected candidates individually through the proposal/execution path. The UI polls `GET /extractions/{id}` for progress and per-candidate outcomes. The handler has a synchronous fallback for local/test environments.

`POST /jira-proposals` launches JIRA_ENRICH against the supplied `extraction_id`. The UI edits the resulting set and explicitly sends it via `POST /jira-proposals/{id}/send`. That handler returns `202` when queued, and the UI can poll `GET /jira-proposals/{id}`. The worker creates the Epic before its children. ISE applies `JIRA_DEFAULT_LABELS` and `JIRA_REQ_EXTRA_LABELS`.

## Build in agrippa-web

1. Reuse [document upload](../document-ingest/README.md). Validate access and processing state. Start an async read-only extraction job for the pinned document version. Sweep ordered sections/chunks so retrieval rank cannot silently skip parts of the specification. Persist source doc/version, owner, status, progress and candidate records like `{id,text,verdict,issues,citations,selected}`. Validate every citation against a real source locator before review.
2. Add an extraction screen with evidence, editable text, selection and version checks. Keep the original and edited text in the audit record. Render evidence alongside the proposed requirement. For Jama, obtain current type and field definitions and store the chosen project, parent and item type. Validate required fields before preparing the upload.
3. Implement a reviewed bulk action via [Jama](../jama/README.md) and [change approval](../change-approval/README.md). Treat each item as a separately tracked operation with a durable result and vendor ID. Present partial failures, retain unresolved candidates and reconcile ambiguous calls before retry.
4. Add a Jira proposal generator that produces `{epic,children,candidateIds}`, with each issue retaining its source links. Edit or deselect child drafts before submission. Use the reviewed create path, persist the Epic's key before attempting children, and attach children through the target project's configured parent field. On resume, skip issues that already have a recorded key and reconcile uncertain creates. Use [Jira configuration](../jira/README.md) for permissions, ADF and links.

## Acceptance

Run against an indexed fixture specification whose requirements cover early and late sections. Reject a fabricated citation. Review selected rows and verify an unselected candidate generates no external write. Inject failure after the first Jama item and after Epic creation and confirm retry preserves successful IDs and the correct parent.

ISE references: `applications/change_api/extractions.py`, `applications/change_api/jira_proposals.py`, `applications/shared/requirement_extractions.py`, `applications/shared/jira_proposals.py`, `applications/ai_agent/tools/extraction.py`, `docs/JAMA_REQUIREMENTS_STANDARD.md`.
