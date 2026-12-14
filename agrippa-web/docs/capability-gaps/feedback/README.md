# Product feedback collection

**Gap.** ISE-agrippa has a feedback widget and durable feedback API. agrippa-web lacks a corresponding surface.

## ISE implementation

`POST /feedback` accepts `{feedback,source?}`. It trims feedback, rejects empty text or more than 2,000 characters, caps the source label, uses the Cognito identity and writes `{username,timestamp,feedback,source}` to the configured `FEEDBACK_TABLE_NAME`. The response includes a success flag and timestamp. The UI mounts a shared FeedbackWidget.

## Build in agrippa-web

Add a small feedback dialog to the workspace with an optional context label. Send the contract through the authenticated gateway, validate type and length server-side, and persist with a unique record ID and authenticated owner. Show success or a retryable error. If retaining any chat context, make that inclusion explicit in the submission preview. Give feedback readers a separate role from submitters. A local implementation can persist in its own private store under `AGRIPPA_DATA_DIR`.

## Acceptance

Test valid, empty, overlong and unauthenticated submissions. Verify identity is taken from the session and the UI clears the textarea only after successful storage.

ISE references: `applications/feedback_api/lambda_function.py`, `applications/ui/src/components/FeedbackWidget/index.js`.
