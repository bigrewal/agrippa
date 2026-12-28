# GitHub repository selection, branches and pull requests

**Current state.** Hosted Codex can discover and open authorized repositories in one coding session, review separate diffs, and publish draft PRs. **Changes → New project** provisions a private repository from an approved organization template, applies the configured GitHub team permission, then hands the repository to Codex. Local checkout and branch selection also work with a gateway PAT. The hosted repository and branch picker is deferred. [AWS configuration](../../../../../infrastructure/README.md#reviewed-changes-and-private-projects)

The separate read-only GitHub MCP discovery endpoint (`POST /api/agent/github/discover`) uses the official GitHub MCP server. Hosted checkout and publishing use a gateway credential with per-user repository grants. Provisioning uses a separate credential.

## ISE implementation

- The repo picker calls `GET /tickets?action=repos` and lists repositories represented in the code index. `GET /tickets?action=branches&repo=NAME` validates and checks index membership before calling GitHub. `tickets_api/github_repos.py` returns the repository's actual default branch plus branches (up to five pages, with a truncation indicator).
- The agent reads a PAT from Secrets Manager using `GITHUB_SECRET_NAME` and uses the configured `GITHUB_ORG`. `clients/git_client.py` clones, checks out branches, commits and pushes. `clients/github_client.py` uses GitHub REST to look up the repo and PRs and sends `POST /repos/{org}/{repo}/pulls` with `{title,body,head,base}`. `ensure_pull_request` looks for an existing open PR for the branch and handles repeat attempts. PR comments and labels use issue endpoints. ISE associates PR metadata with the ticket or run.
- Multi-repo work can include reference repos and optionally open a PR against a reference repo. Greenfield creates an organization repo and can assign access to a team. The broader organization permissions are distinct from normal repo/branch lookup.

## Design notes

1. Add a server-side GitHub adapter. ISE uses a PAT. For a shared deployment, a GitHub App installation limited to approved repos also fits this interface. Give the read path metadata and repository contents access. Give the separate publishing path contents and pull request write permissions on approved repos. Add issues write only for supported labels/comments. Keep organization administration on a separate greenfield path.
2. Add repo and branch selection to the Code composer. Back it with the authorized [code index](../code-index/README.md) or a small configured repository allowlist. Use metadata and paged branches to resolve a base SHA and real default branch. Clone from configured GitHub hosts. Extend `server/coding-workspace.mjs` to retain remote identity, base branch and immutable base SHA. Return these in review state. Supply credentials only for the controlled clone/publish operation, and avoid persisting them in the remote URL or exposing them to agent commands.
3. Add **Open pull request** to `src/features/agents/ChangeReview.tsx` or the review surface. Take the reviewed diff version, destination and PR metadata. Verify the current diff matches the approved patch and that the caller can publish to that repo. Use an isolated writer to apply that patch on the intended base, commit, push a unique feature branch and find or create a PR for that head/base. Use a draft PR if the UI labels it that way. Store head, commit SHA, PR number, URL and write status. If push succeeds but PR creation fails, retry the PR step for the same branch and reconcile ambiguous replies by looking up the head. Restrict the writer to the selected destination and avoid merge rights for this flow.
4. For multi-repo parity, keep a separate reviewed patch, destination and publish result per repo. Add greenfield as an independently authorized action with a name check, template and team selection, then reuse the clone and publish flow. See [ticket orchestration](../ticket-workflow/README.md) and [dev deployment](../dev-deployment/README.md).

## Acceptance

Use fixture repos with default branches such as `develop` and namespaced branches. Verify rejected repos cause no GitHub request, stale review versions cannot publish, only the approved patch lands in a test PR, and a retry finds the same PR after an ambiguous response. Verify that no token appears in Git config, logs, browser payloads or agent environments.

ISE references: `applications/tickets_api/github_repos.py`, `applications/ai_agent/clients/git_client.py`, `applications/ai_agent/clients/github_client.py`, `applications/ai_agent/tools/git.py`, `applications/ai_agent/personas/greenfield.py`.
