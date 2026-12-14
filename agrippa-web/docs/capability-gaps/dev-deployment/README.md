# Deploy a ticket branch to a development environment

**Gap.** agrippa-web can apply a patch locally. ISE-agrippa can deploy a published ticket branch for integration testing through an explicit admin action.

## ISE implementation

`POST /tickets/{ticket_id}/deploy` takes an optional `target_branch` (default `dev`). `applications/deploy_to_dev/lambda_function.py` checks administrators, ticket state (`complete` or `sent_to_github`), repository/source branch metadata and a protected-branch denylist. It clones and fetches the remote, force-pushes the bot branch to the selected dev branch, and may add a Jira comment. Comment failure is secondary to the deployment result. GitHub credentials and Jira credentials are read by the deployment service. This is distinct from the CI/CD pipeline that deploys Agrippa itself.

## Build in agrippa-web

1. Build on [GitHub publication](../github/README.md) and the [ticket record](../ticket-workflow/README.md). Add an authenticated admin action that lists explicitly configured dev environments, identifies current and source SHAs and shows the exact effect for review.
2. Use a separate deploy service scoped to authorized repositories and dev targets. Prefer an approved CI preview workflow or dedicated ephemeral environment for each branch. If faithfully porting a shared dev branch, use an explicit target allowlist and a lease against the reviewed target SHA. Record actor, run, repo, source, target and previous target state with an idempotency key.
3. Persist the actual result and CI URL if available. Show whether deployment was requested, queued, running or failed. Add a Jira comment only when part of the reviewed action. Keep its result independent of successful deploy status.

## Acceptance

Use a disposable repo and dev target. Verify blocked or stale targets make no remote update, deployment uses the approved source SHA and repeat requests are safe. Verify target protection and a Jira comment failure are reported separately.

ISE references: `applications/deploy_to_dev/lambda_function.py`, `applications/deploy_to_dev/git_client.py`, `docs/API_REFERENCE.md`.
