# Ticket lifecycle email notifications

**Gap.** agrippa-web shows drafts and runs in the UI. ISE-agrippa can notify people by email when a proposal is submitted or changes state. Teams thread notifications follow [their own path](../teams/README.md).

## ISE implementation

`applications/shared/email_client.py` contains the submission and state-change recipient rules, HTML/plain-text rendering and SES transport. The ticket service invokes it for relevant lifecycle events. Ticket display ID, title, status and links are available to the notification template. AWS SES is the configured sender service.

## Build in agrippa-web

1. After committing a [ticket lifecycle](../ticket-workflow/README.md) transition, persist a notification event with `{eventId,ticketId,transition,ownerId,at}`. Resolve requester and configured reviewer recipients server-side. Use a persistent event outbox so an SES error does not roll back ticket state.
2. Run a notification worker with permission to send only through the environment's verified SES identity. Use the web ticket URL and minimal ticket metadata in both HTML and plain text. Address links to the hosted application so its normal access checks apply.
3. Persist delivery attempts keyed by event and recipient. Avoid duplicated notifications on replay and distinguish successful acceptance by SES from later delivery problems. Test with a controlled recipient environment before enabling live recipients.

## Acceptance

Submit a fixture ticket and approve it, then replay the events. Check expected and only expected recipients, valid app links and that SES failure leaves ticket status intact and a visible retry record.

ISE references: `applications/shared/email_client.py`, `applications/tickets_api/lambda_function.py`, `docs/API_REFERENCE.md`.
