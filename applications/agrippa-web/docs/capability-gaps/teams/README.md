# Microsoft Teams bot

**Gap.** agrippa-web has a browser workspace. ISE-agrippa also answers chat questions and handles supported ticket actions in Teams, then posts async progress in the originating thread.

## ISE implementation

Azure Bot Service sends Bot Framework activities to `teams_bot/webhook.py` via a Lambda Function URL. `bot_auth.py` verifies bearer JWT signature, issuer, environment-specific audience, validity and equality between the token and activity `serviceUrl`. The webhook checks the tenant and queues actionable activities on SQS FIFO with thread-based grouping and activity-ID dedupe. The worker routes chat, deep investigation or ticket intents. Ticket operations go through the same tickets API logic using internal IAM-only Lambda actions. Adaptive Cards confirm side effects. Streams and `notifier.py` relay results into the thread. The bot authenticates outbound calls with its tenant-specific OAuth client-credentials token and the Bot Framework scope.

The Teams identity is linked to the user signed into Agrippa by a single-use browser nonce. ISE persists bindings, per-thread/person sessions and pending requests in DynamoDB. An Atlassian-dependent request can be parked, then resumed by the OAuth callback via the worker queue. Shared-channel context is subject to separate disclosure rules.

## Build in agrippa-web

1. Register a bot per environment, configure the Teams channel and manifest, and set the webhook URL. Store bot app ID, allowed tenant IDs and the credential separately per environment. Reuse ISE webhook validation and only queue a verified, supported activity. Bind outbound destinations to verified service URLs.
2. Add a site route protected by [hosted identity](../hosted-platform/README.md) to finish the link. Bind the verified Teams tenant/object identity to the signed-in agrippa-web account. Atomically redeem time-limited nonces. Keep a separate session per thread and person, including in a shared channel. Use shared-channel retrieval rules to prevent private docs or restricted connected-site content from being disclosed to other members.
3. Connect the queue worker to the underlying [chat](../legere-chat/README.md) and [ticket](../ticket-workflow/README.md) services through a private, service-authenticated interface. Reuse the browser's permission and state checks. Use card actions with a scoped pending ID for confirmed writes. Store activity/conversation references and the Agrippa run or ticket ID.
4. Add a completion notifier with conditional deduplication. Use the saved reference to update the card or reply in the originating thread and link to the browser result. Keep pending OAuth actions scoped to their owner, expire them and resume at most once if [Atlassian consent](../atlassian-oauth/README.md) is completed.

## Acceptance

Test invalid signature, audience, tenant and service URL before any queue or outbound call. Test duplicate activities, identity linking, two users posting in the same channel, one confirmed ticket action and a job completion after the webhook has returned. Verify private results never appear in the shared channel.

ISE references: `docs/TEAMS_INTEGRATION.md`, `docs/TEAMS_SETUP.md`, `applications/teams_bot/webhook.py`, `applications/teams_bot/bot_auth.py`, `applications/teams_bot/worker.py`, `applications/teams_bot/notifier.py`, `infrastructure/app_stacks/teams_stack.py`.
