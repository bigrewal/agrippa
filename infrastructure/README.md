# Agrippa infrastructure

The CDK app uses Python. Run `cdk` from the repository root, where `cdk.json` and `app.py` live. The public `cdk.json` contains example settings for `dev`, `dev-2`, and `prod`. Put deployment-specific values in the ignored `cdk.local.json` or supply environment variables. Agrippa reads the selected account, Region, Route 53 zone, ACM certificate, IP allowlist, and first Bedrock model from that environment. Its hostname defaults to `<root_id>.<zone_name>`.

The AWS dev CDK stack deploys Agrippa chat, Knowledge, Jira tickets and sprint planning. It serves the Vite frontend and streaming API from one Linux ARM64 ECS Fargate task. An HTTPS Application Load Balancer handles Cognito sign-in. The gateway verifies the ALB's signed claims and scopes chat history, uploads, source sections, and reviews to the authenticated account. Bedrock uses the task role. Encrypted EFS preserves state across task replacement.

With the Atlassian secret, signed-in users can import Jira issues, run analytics, save sprint plans and publish reviewed changes. Knowledge also searches Jama and publishes reviewed requirements when the corresponding integration is configured. The optional AgentCore V2 worker supports hosted coding. The pilot serves one configured Bedrock chat model. If that model changes, earlier transcripts stay readable and users start new chats with the new model. The single gateway can pause during deployments. In-progress jobs may need a retry after a replacement.

## Prepare

Use Node.js 22 or 24, Python 3.11 or newer, Git, Docker with Buildx, AWS CLI v2, and access to the selected AWS account. Verify the existing **issued ACM certificate** covers the Agrippa hostname. If it does not, override the certificate or choose another unused hostname in the zone. Choose a Bedrock inference profile supported by the Codex fork in that account and Region. The app role gets invocation permission on that profile and the destination model ARNs reported by AWS. [Bedrock inference profiles](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-profiles-support.html)

From the Agrippa repository root, build the release binary from the committed fork revision.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npm install --global aws-cdk@2.1152.0
python -m unittest discover -s infrastructure
./infrastructure/bin/build-codex.sh "$HOME/Documents/codex" dev/bedrock-claude
```

The build script archives the supplied fork revision and builds the Linux ARM64 release in Docker. It records the commit in `infrastructure/.build/codex-revision`. The build uses release optimization with link-time optimization disabled to reduce Docker memory use. The first Rust build can take more than 20 minutes. To use an existing compatible Linux ARM64 release, place the executable and its commit identifier at `infrastructure/.build/codex` and `infrastructure/.build/codex-revision`.

## Deploy

If you do not already have `cdk.local.json`, copy `cdk.json` to that name and fill in the chosen environment under `context`. Set `account`, `region`, `zone_name`, `certificate`, and the real access ranges in `allowed_ips`. Fill in `hosted_zone_id` if CDK should manage DNS. The local file overrides matching fields in the public example. Environment variables override those defaults, and explicit `-c` values take precedence. Keep credentials in Secrets Manager.

Use a profile with access to the account configured for your target environment. The default is `dev`. Pass `-c deployment=dev-2` or `-c deployment=prod` when targeting one of those environments. Each gets a separate CloudFormation stack.

```sh
export AWS_PROFILE=your-dev-profile
export AGRIPPA_DEPLOYMENT=dev
export AWS_REGION=us-east-1
AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
cdk bootstrap "aws://$AWS_ACCOUNT_ID/$AWS_REGION"
cdk synth -c deployment=dev
./infrastructure/bin/dev-stack.sh diff -c deployment=dev
./infrastructure/bin/dev-stack.sh deploy -c deployment=dev
```

`AGRIPPA_DOMAIN`, `AGRIPPA_CERTIFICATE_ARN`, `AGRIPPA_COGNITO_PREFIX`, and `AGRIPPA_BEDROCK_MODEL` override the defaults. `AGRIPPA_INGRESS_CIDR` accepts a comma-separated list of IPv4 ranges in place of the ISE allowlist. For a separate AWS account, set `AGRIPPA_AWS_ACCOUNT`, `AGRIPPA_AWS_REGION`, and the matching certificate and DNS settings. Pass `-c zoneId=` to manage DNS separately, then create a CNAME to the `LoadBalancerDns` output. To skip Bedrock discovery or use a directly invokable model, set `AGRIPPA_BEDROCK_RESOURCE_ARNS` to the exact invocation ARN or comma-separated ARNs. The helper verifies the certificate before diff and deploy and writes deployment outputs to `infrastructure/.build/dev-outputs.json`.

## Requirements integrations

Set either or both secret ARNs before running the deployment script. Use complete ARNs from the deployment account and region. ECS reads the secrets on task startup. Replace the task after rotating either secret. [ECS secret injection](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)

```sh
export AGRIPPA_JAMA_SECRET_ARN='arn:aws:secretsmanager:us-east-1:123456789012:secret:agrippa-dev/jama-AbCd12'
export AGRIPPA_ATLASSIAN_SECRET_ARN='arn:aws:secretsmanager:us-east-1:123456789012:secret:agrippa-dev/atlassian-EfGh34'
./infrastructure/bin/dev-stack.sh diff
./infrastructure/bin/dev-stack.sh deploy
```

**Jama.** Store a JSON secret with the tenant origin and read credentials. Every invited Agrippa user can use the shared Jama account within the listed projects. Add separate write credentials and approved destinations to enable publishing. Each destination names its exact project, parent, and item type. Use a display name that makes the parent and type clear to reviewers. The write account should have create permission only where this pilot needs it. Omit both `write` and `destinations` for search and traceability alone. Use item types that can be created with the name and description fields.

```json
{
  "baseUrl": "https://your-tenant.jamacloud.com",
  "read": { "clientId": "read-client-id", "clientSecret": "read-client-secret" },
  "write": { "clientId": "write-client-id", "clientSecret": "write-client-secret" },
  "projects": [{ "id": "21", "name": "Flight software" }],
  "destinations": [{ "projectId": "21", "parentId": "108", "itemTypeId": "30", "name": "Release 1 / System requirements" }]
}
```

**Jira.** Configure the existing shared Atlassian OAuth app with the callback `https://YOUR_AGRIPPA_DOMAIN/api/agent/atlassian/callback` and scopes `read:jira-work`, `write:jira-work`, `read:content-details:confluence`, and `read:page:confluence`. Agrippa requests `offline_access` to refresh the grant. Store `{"clientId":"…","clientSecret":"…"}` in the secret. Users connect and select a site under **Knowledge → Atlassian**. The Jira account needs permission to create an Epic and its standard child issue type in the same project. Use a project whose create screen accepts the standard issue fields, with defaults for any extra mandatory fields. [Atlassian OAuth setup](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/) · [Jira issue creation](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post)

To verify both paths, search a Jama project and follow an upstream or downstream relationship. Open a saved extraction, select requirements, and confirm one reviewed batch in each destination. Check the external IDs, source quotes, and Jira parent links. Reopen the review and check the stored outcomes. A partial failure can be resumed from that screen. If a provider may have accepted a create request before the connection failed, find the item by its Agrippa reference and confirm its ID before resuming.

## Jira tickets and sprint planning

Use the Atlassian secret and callback above. Issue import, analytics and planning search use the signed-in user's Jira access. Jira project permissions also control whether the user can apply reviewed plan labels. The deployment image includes OR-Tools. Imported proposals and plans belong to the Agrippa account that saved them. The scheduler checks access to each Jira issue before scheduling it. Analytics snapshots expire after 30 minutes and belong to the account and connection that generated them. [Atlassian OAuth and permissions](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/)

### Schedule and publish a sprint

In **Sprint planning → Team**, save a roster from the current plan or load a saved roster into it. In the hosted workspace, owners can share a roster using a seven-day invite code and revoke future access. Loading a roster copies it into the plan. Existing plans keep their copies if the roster changes or sharing ends.

OR-Tools schedules from manual estimates, Jira time estimates, calibrated story points, optional Codex suggestions and then the one-workday default. To enable story-point conversion, set `AGRIPPA_JIRA_STORY_POINTS_FIELD` to your Jira custom field ID before deployment. Enter the team's hours per story point in a plan to apply the conversion. Enable **Fill missing estimates with Codex** when you want suggestions based on accessible Jira descriptions.

In **Schedule → Review Jira changes**, select the manual or Codex estimates you want to write alongside the plan labels. The review shows the current and proposed time for each issue. Publishing uses the caller's OAuth grant and requires the Jira issue to allow editing its Original Estimate. If the estimate changed after review, reopen the review to see and approve the new values. [Jira Cloud Edit issue](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-put)

For the AWS smoke test, share a roster with a second signed-in user and load it into a plan. Schedule a few disposable issues, select one estimate in the review, and confirm that estimate and the plan labels in Jira. Repeat after changing a pending estimate in Jira to check the conflict. The local fixture runs from `applications/agrippa-web` with the web build, OR-Tools, and the release Codex binary.

```sh
AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex" node server/test/hosted.mjs --planning
```

### Start Jira work and open multiple repositories

Connect Jira in **Knowledge**, then open **Tickets → My tickets**. **Start work** opens a linked coding chat. You can also type “Start work on ENG-41” in chat. The same user and Jira issue resolve to the same linked session. Use the composer to steer the running agent, and return through **Open session** or **Recent**. The import and scope review workflow is available when formal approval is needed.

To enable additional GitHub repositories, set `AGRIPPA_GITHUB_SECRET_ARN` to a secret containing `{"token":"…"}` and `AGRIPPA_WORKSPACE_REPOSITORIES_SECRET_ARN` to a secret containing entries like the following. Use each approved user's Cognito `sub` and a fine-grained token scoped to the repositories. Contents read access is sufficient for checkout. Draft PR publishing also needs write access to Contents and Pull requests.

```json
[
  { "repository": "your-org/service", "subjects": ["cognito-user-sub"] },
  { "repository": "your-org/client", "subjects": ["cognito-user-sub"] }
]
```

Rebuild and deploy both the gateway and worker images. Start a new chat to pick up the tools. Codex can open a repository from the issue description or your message and reuse it during follow-ups. The gateway pins each checkout to a branch commit, and only the gateway receives the token. A session can open six additional repositories with up to 32 MiB per compressed checkout. Removing a repository grant also removes access to saved chats that used it.

For the AWS smoke test, use a Jira issue that names two approved repositories. Start it from the ticket or chat, steer it during the run, and reopen the same session from **My tickets**. In **Review changes**, switch repositories and verify the patches after reconnecting. Publish a draft PR from one repository and confirm only its changes appear. Repeat checkout with a user outside the repository grant to verify access is denied.

Run the local fixture from `applications/agrippa-web` after building the app and the Docker worker.

```sh
AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex" node server/test/hosted.mjs --jira-work
```

### Import and scope a Jira issue

With the [AgentCore worker](#deploy-the-agentcore-v2-worker) enabled, open **Tickets → Import from Jira**, preview the issue, and import it. Run scoping, review the cited repository paths, and approve the scope. **Implement with Codex** opens a linked coding session. Return through the Jira key in the chat header or reopen the session from the proposal. When the run completes, **Review changes** opens the patch. Rebuild both the gateway image and the worker image for this flow so the worker can serve the pinned repository snapshot during scoping.

1. Sign in, connect Atlassian in **Knowledge**, and choose a Jira site.
2. Open **Tickets**, preview an issue you can browse, and import it. Reopen the proposal and confirm its Jira link and description.
3. Open **Tickets → Analytics**, choose the issue's project and sprint, and load a report.

### Publish a draft GitHub PR from a ticket

Set `AGRIPPA_WORKER_REPOSITORY` to the GitHub `owner/repository` bundled in the worker image. Pin the image to the current commit of the publishing base branch. Create a fine-grained GitHub PAT scoped to that repository with **Contents** and **Pull requests** set to **Read and write**. Store it as `{"token":"…"}` in an AWS Secrets Manager secret in the gateway account and Region. Invited users can publish their own ticket’s reviewed patch using this shared credential. The gateway alone receives the token. [GitHub draft PR permissions](https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request) · [ECS secret injection](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-secrets-manager.html)

```sh
export AGRIPPA_GITHUB_SECRET_ARN='arn:aws:secretsmanager:us-east-1:123456789012:secret:agrippa-dev/github-AbCd12'
export AGRIPPA_GITHUB_PUBLISH_BASE=main
./infrastructure/bin/dev-stack.sh deploy
```

To smoke-test in AWS, implement a small Jira ticket and open **Review changes**. Check the diff, choose **Create draft PR**, verify the destination and edit the title and description, then confirm. Open the PR from the linked chat and verify that it is a draft, its base is the configured branch, and its diff matches the review. Reload the chat to verify the PR link persists. If a publishing attempt is interrupted, use **Resume draft PR**. The gateway checks for an existing PR before creating another. Each repository in a hosted session supports one reviewed draft PR, and the base branch must still match the pinned commit.

### Amend a linked Jira issue

Open an imported ticket and select **Jira edit**. Describe the change in product behavior or leave the prompt blank to clarify the existing issue. **Draft Jira edit** shows the current Jira text and an editable proposal with a summary, requirements, and testable acceptance criteria. Repository evidence and implementation scope stay in Agrippa.

**Approve Jira edit** replaces the reviewed summary and description using the signed-in user’s Jira connection. It rereads those fields before writing and asks for a new preview when they changed in the meantime. The Jira account needs the Edit Issues project permission and the OAuth grant needs `write:jira-work`. If the response is lost, **Resume Jira edit** checks the issue before retrying. [Jira Cloud Edit issue](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-issueidorkey-put)

Approval marks the previous internal scope as needing review. Use **Rerun scoping** to generate a new scope. If the ticket already has a coding thread, **Rerun implementation** sends the amended requirements to that same session and checkout. A previously published draft PR retains its original branch contents.

For the AWS smoke test, import a disposable issue, run its initial implementation, and amend the Jira acceptance criteria. Confirm the approved fields in Jira, then rerun scope and implementation from the ticket. Confirm the agent reopens with its earlier conversation and that the new diff appears in **Review changes**.
4. Reopen the proposal and select **Plan this issue**. Add sprint dates, a team member and an estimate. Generate the schedule, reload it from **Sprint planning**, and confirm the saved assignment.
5. In a second Agrippa account, confirm the imported proposal, saved plan, and first account's report are unavailable. Use a Jira account without access to the issue to verify that import and scheduling reject it.

## Corporate sign-in

To reuse a company's existing Cognito pool, set `cognito_userpool_arn` and `cognito_domain_prefix` under the chosen environment in `cdk.local.json`. Set `cognito_identity_provider` to the corporate provider's configured name, or set `cognito_ui_client_id` so CDK can discover the only external provider on an existing app client using `cognito-idp:DescribeUserPoolClient`. When more than one provider is available, set the provider explicitly. Agrippa creates a dedicated OAuth authorization-code client with the ALB callback at `https://<agrippa-hostname>/oauth2/idpresponse`. Users sign in from Agrippa's `/login` page and land back on the page they requested. [AWS ALB and Cognito setup](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html)

Without a configured corporate pool, the stack defaults to a new invite-only Cognito pool. To configure corporate sign-in through the shell, set `AGRIPPA_SIGN_IN_MODE=corporate` and supply `AGRIPPA_CORPORATE_USER_POOL_ARN`, `AGRIPPA_CORPORATE_DOMAIN_PREFIX`, and `AGRIPPA_CORPORATE_IDENTITY_PROVIDER`. Set `AGRIPPA_SIGN_IN_MODE=cognito` to keep using a previously deployed Agrippa invite-only pool. Agrippa scopes saved data to the Cognito issuer and subject, so changing the pool changes which existing data a user can open.

Sign-out clears the Agrippa session and returns through Cognito to the styled signed-out page. The Microsoft browser session follows the shared pool's single sign-out configuration. [Cognito sign-out](https://docs.aws.amazon.com/cognito/latest/developerguide/logout-endpoint.html)

## Verify

Use an assigned Microsoft work account for an ISE deployment. For an invite-only deployment, create a user with `admin-create-user` so Cognito emails the initial sign-in instructions. Use `AgrippaDev2` or `AgrippaProd` for `STACK_NAME` if you deployed one of those environments.

```sh
STACK_NAME=AgrippaDev
stack_output() {
  python3 -c 'import json,sys; print(json.load(open("infrastructure/.build/dev-outputs.json"))[sys.argv[1]][sys.argv[2]])' "$STACK_NAME" "$1"
}
POOL_ID=$(stack_output UserPoolId)
AGRIPPA_URL=$(stack_output Url)
# Only for the invite-only pool.
PILOT_EMAIL=you@example.com
aws cognito-idp admin-create-user --region "$AWS_REGION" --user-pool-id "$POOL_ID" \
  --username "$PILOT_EMAIL" --user-attributes "Name=email,Value=$PILOT_EMAIL" --desired-delivery-mediums EMAIL
curl -sS -o /dev/null -w '%{http_code}\n' "$AGRIPPA_URL/"
curl -sS -o /dev/null -w '%{http_code}\n' "$AGRIPPA_URL/api/agent/status"
```

The signed-out browser route redirects to Agrippa's `/login`. The sign-in button starts Cognito authentication. The signed-out API should return HTTP 401. Then verify in the browser.

1. Open `/knowledge` while signed out. Continue with your work account and confirm you return to Knowledge. Open chat and check that Amazon Bedrock streams a response. Use the workspace menu to sign out, then confirm the signed-out page opens and the API returns HTTP 401 again.
2. Under **Knowledge → Documents**, upload a small Markdown spec with a `shall` statement in its final section. Start an extraction under **Requirements**. Open the citation, verify that the quote matches the source, and save a review edit.
3. Invite a second account and open it in a separate browser profile. Check that it has no access to the first account's chats, uploaded documents, or extraction reviews.
4. Replace the dev task, then reopen the first account's chat and saved review. This briefly interrupts the dev service.

```sh
CLUSTER=$(stack_output ClusterName)
SERVICE=$(stack_output ServiceName)
aws ecs update-service --region "$AWS_REGION" --cluster "$CLUSTER" --service "$SERVICE" --force-new-deployment --query 'service.serviceName' --output text
aws ecs wait services-stable --region "$AWS_REGION" --cluster "$CLUSTER" --services "$SERVICE"
```

Read the service logs with the group from the stack outputs.

```sh
LOG_GROUP=$(stack_output LogGroupName)
aws logs tail "$LOG_GROUP" --region "$AWS_REGION" --since 15m
```

Codex may log that it is using bundled bubblewrap or could not create helper aliases in a temporary directory. The hosted chat and extraction fixtures passed with these messages present.

The dev stack incurs ALB, ECS, EFS, backup, public IPv4, log and Bedrock costs. EFS state, its backups, the user pool, and logs are retained when the stack is removed.

## Local verification

The hosted fixture exercises AWS's ALB JWT verifier with a local test key, the release Codex app-server protocol, simulated Bedrock and ECS credentials, and persisted chat and document state.

```sh
cd applications/agrippa-web
npm ci
npm run build
AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex" node server/test/hosted.mjs
```

From the repository root, run the same fixture inside the deployment image after building the Linux release.

```sh
docker buildx build --platform linux/arm64 --load -t agrippa-dev:local -f infrastructure/Dockerfile .
docker run --rm --network none --entrypoint node \
  --mount "type=bind,source=$PWD/applications/agrippa-web/server/test,target=/opt/agrippa/applications/agrippa-web/server/test,readonly" \
  agrippa-dev:local server/test/hosted.mjs
```

The AWS stack uses [ALB authentication](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html) and [ECS IAM task roles](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html). Clients reach the load balancer over HTTPS. ALB-to-task HTTP is limited by the task security group to traffic from the ALB. EFS mounts require TLS, the task role and the specific access point.

## Interactive Codex worker

Build the worker from the Agrippa repository root. The worker uses the Linux ARM64 release of the Codex fork. If `infrastructure/.build/codex` and `codex-revision` already exist for the desired revision, run the second command.

```sh
infrastructure/bin/build-codex.sh /path/to/codex-fork
docker build --platform linux/arm64 -f infrastructure/Dockerfile.worker -t agrippa-codex-worker:local .
```

Add `AGRIPPA_CODEX_WORKER_IMAGE=agrippa-codex-worker:local` to the [local gateway command](../applications/agrippa-web/README.md#local-repository-questions) and restart the gateway. Start a new coding chat. The gateway starts one container per coding session and gives it the session's checkout and Codex state. The gateway stores the conversation and records activity while the browser is away. Existing chats keep their original worker. After a gateway restart, a previously started chat can continue with the same Codex thread and checkout. A turn interrupted by the restart must be sent again.

The Docker worker receives model credentials selected by the gateway. Jira and other Agrippa tools registered by the gateway still run there. Host-configured MCP processes and their OAuth credentials stay in the gateway, so those MCP connections are unavailable inside the Docker worker. The worker has outbound network access for model calls.

Run the focused local smoke with the native fork release and Docker running. It uses a simulated Bedrock endpoint and checks that a disconnected browser can return to a live run, send guidance, see an isolated edit, and continue the thread after restarting the gateway.

```sh
cd applications/agrippa-web
AGRIPPA_CODEX_BIN=/path/to/codex-rs/target/release/codex node server/test/docker-worker.mjs
```

### Deploy the AgentCore V2 worker

The dev stack creates an AgentCore V2 ARM64 runtime when `AGRIPPA_WORKER_IMAGE_URI` is set. Each hosted coding chat gets an isolated checkout and Codex state. The gateway binds the AgentCore session ID to the verified Cognito user, persists the transcript, and uses the same runtime session for guidance and follow-ups. The worker calls Bedrock with its own execution role. All invited users can open the one repository revision bundled with the worker, so choose a repository approved for the pilot group. The image contains the committed snapshot selected by `git archive`. Submodules need separate packaging. [AgentCore runtime sessions](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-sessions.html)

Run from the Agrippa root with the AWS profile and dev stack settings from [Deploy](#deploy). First prepare the Linux ARM64 Codex release as above. Create a private ECR repository with immutable tags in the deployment account and Region, or reuse an existing one.

```sh
export AGRIPPA_WORKER_REPOSITORY=team/pilot-repo
export AGRIPPA_WORKER_REVISION="$(sh infrastructure/bin/stage-worker-repository.sh /absolute/path/to/pilot-repo HEAD)"
account_id=$(aws sts get-caller-identity --query Account --output text)
registry="$account_id.dkr.ecr.$AWS_REGION.amazonaws.com"
aws ecr create-repository --region "$AWS_REGION" --repository-name agrippa-codex-worker --image-tag-mutability IMMUTABLE
aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$registry"
export AGRIPPA_WORKER_IMAGE_URI="$registry/agrippa-codex-worker:$AGRIPPA_WORKER_REVISION-$(date -u +%Y%m%d%H%M%S)"

docker buildx build --platform linux/arm64 --provenance=false --target agentcore \
  -f infrastructure/Dockerfile.worker -t "$AGRIPPA_WORKER_IMAGE_URI" --push .
./infrastructure/bin/dev-stack.sh deploy
```

Locally, build the default worker image and run `AGRIPPA_CODEX_BIN=/path/to/codex-rs/target/release/codex node server/test/hosted.mjs --agentcore` from `applications/agrippa-web` after `npm run build`. The fixture checks signed hosted requests, stable session routing, steering after a browser stream disconnect, and checkout and thread recovery with a recreated worker.

Use `--ticket-to-code` in place of `--agentcore` for the hosted Jira fixture. It covers per-user Jira access, pinned scope evidence, approval before launch, a single linked session, steering, and patch review.

Use `--ticket-pr` to include a local Git remote and a GitHub API fixture. It checks the committed diff, permissions, a moved base, rejected pushes, concurrent publication, and recovery after GitHub accepts a draft but its response is lost.

Use `--ticket-amendments` to check the Jira editor, stale previews, denied writes, recovery after a lost response, scoping, and implementation in the original thread.

### AWS smoke test

1. Sign in to the deployed Agrippa URL. Verify the new chat shows the approved repo and short revision. Send “Create `agrippa-worker-smoke.txt` containing `before`. Run `sleep 45` and wait for the command to exit before answering.”
2. While the command runs, click **New chat**, then reopen the running chat from **Recent** and reload the page. Send “After the command returns, change the file to contain `after` and report what you changed.” The guidance and final answer should both remain visible.
3. Open **Review changes**. The patch should add `agrippa-worker-smoke.txt` with content `after`. Open Agrippa as a second invited user and verify that the first user’s session is absent from Recent.
4. Leave the first session idle for three minutes. Reopen it and ask “Read `agrippa-worker-smoke.txt` without editing it.” The follow-up should be added to the same transcript and report `after`.

The pilot uses AgentCore managed session storage, which AWS marks as preview. It restores the worker checkout and Codex state after a session stops, expires after 14 idle days, and resets on runtime version updates. Download patches you want to retain before updating the runtime. The gateway keeps the chat transcript separately. [AgentCore storage lifecycle](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-filesystem-configurations.html)

## CodeSense

Hosted CodeSense is optional. When enabled, the dev stack binds one index to the AgentCore worker’s repository. Use the exact index name from the CodeSense catalog. List the Cognito user `sub` values approved to access that repository. The gateway applies this grant to the coding workspace, repository-backed ticket work, index queries, and replay of chats that used the index. Update the list and redeploy when repository access changes.

```sh
export CODESENSE_API_URL='https://example.execute-api.eu-west-2.amazonaws.com/pilot'
export CODESENSE_API_STAGE_ARN='arn:aws:execute-api:eu-west-2:123456789012:example/pilot'
export CODESENSE_SECRET_ARN='arn:aws:secretsmanager:eu-west-2:123456789012:secret:codesense/usage-key-AbCd12'
export CODESENSE_REPO_NAME='agrippa-index'
export AGRIPPA_CODESENSE_REPOSITORY='owner/agrippa'
export AGRIPPA_CODESENSE_ALLOWED_SUBJECTS='subject-one,subject-two'
infrastructure/bin/dev-stack.sh deploy
```

The secret must contain the JSON field `api_key`. The repository must match `AGRIPPA_WORKER_REPOSITORY`. Set `CODESENSE_LAMBDA_ARN` to use direct Lambda for queries. The stack scopes these permissions to the gateway role.

| Permission | Scope |
| --- | --- |
| `execute-api:Invoke` | The CodeSense stage's `GET /svc/repos` and, when using HTTP for queries, `POST /svc/stateless/chat`. The CodeSense API resource policy must allow the gateway role. |
| `secretsmanager:GetSecretValue` | The secret named in `CODESENSE_SECRET_NAME`. Grant `kms:Decrypt` on the key if the secret uses a customer-managed KMS key. |
| `lambda:InvokeFunction` | The configured CodeSense function, only when direct Lambda queries are enabled. For a cross-account function, also allow the gateway role in the function resource policy. |

Start a new chat after enabling CodeSense. Ask how a real call path in the repository works, then expand **Worked** to check for a CodeSense lookup. Verify file references against the pinned checkout. Sign in as a user outside the repository grant and confirm they can still use general chat. Existing Codex threads retain the tools they were created with.

To run the hosted test from `applications/agrippa-web`, use the release Codex binary and the local AgentCore worker image.

```sh
AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex" node server/test/hosted.mjs --codesense
```

Add `--preview` to try the same fixture at `http://localhost:8766/`. Ask “Where does the gateway start in this repository?”

## Incremental code search

Build and deploy the gateway with `AGRIPPA_CODE_INDEX_ENABLED=1`. Use the existing GitHub token secret and the Cognito repository grants described in [Start Jira work and open multiple repositories](#start-jira-work-and-open-multiple-repositories). The token needs read access to repository contents. The index uses the primary worker's pinned revision and the default branch of each additional granted repository. It runs inside the single gateway task and saves snapshots on its EFS volume.

```sh
export AGRIPPA_CODE_INDEX_ENABLED=1
./infrastructure/bin/dev-stack.sh deploy
```

The gateway checks changes at startup and every five minutes by default. Open a new Jira issue whose description names a function or file without naming its repository. Start a new coding session from **My tickets** and confirm Codex uses **Search code index**, opens the matching authorized repo, and cites a commit-specific file link. Rename a symbol or delete a file on an additional repository's default branch, wait for the next refresh, then confirm that a new search reflects the change. Repeat with an account outside its repository grant.

Run the Git and hosted fixtures from `applications/agrippa-web`. The hosted fixture uses the release Codex binary and the local AgentCore worker image.

```sh
node --test server/test/code-index.mjs
AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex" node server/test/hosted.mjs --code-index
```

## Reviewed changes and private projects

Open **Changes** to review proposals from chat. Jira supports summary and requirements edits, comments, and status transitions using the caller’s connected site and Jira permissions. Jama supports name and description edits, comments, and downstream trace links in configured projects. Add `reviewSubjects` containing the Cognito `sub` values allowed to use the Jama write account. Add `reviewRelationshipTypes` containing entries such as `{"id":"1","name":"Verifies"}` for the trace links allowed in your tenant. The existing Jama `write` credential needs permission for the enabled operations.

To provision private repositories, deploy with the AgentCore worker and the [workspace GitHub credential](#start-jira-work-and-open-multiple-repositories). Set `AGRIPPA_GREENFIELD_SECRET_ARN` to a separate Secrets Manager secret with this structure.

```json
{
  "organization": "your-org",
  "token": "provisioning-token",
  "subjects": ["approved-cognito-subject"],
  "templates": [
    {
      "id": "service",
      "label": "Service starter",
      "repository": "your-org/service-template",
      "team": "engineering",
      "permission": "push"
    }
  ]
}
```

The provisioning credential needs access to generate repos from the listed templates and assign them to the configured GitHub teams. The separate workspace credential also needs contents access to newly provisioned repositories so Codex can clone them. The UI shows the owner, template, visibility, and team before approval. The provisioning credential stays in the hosted gateway. [GitHub template generation](https://docs.github.com/en/rest/repos/repos#create-a-repository-using-a-template)

For the AWS smoke test, propose a change against a disposable Jira issue and Jama item, review the diff, and approve it. Verify the update in each system. Reject a second proposal and confirm the record remains unchanged. Use **Changes → New project** for a disposable repository, confirm its private visibility and team access, then choose **Open with Codex** and ask it to read a starter file. Check that a second Agrippa user without an applicable repository grant cannot open it.

## Documents

The dev image stores documents, extracted text, and supported embedded PNG/JPEG figures on encrypted EFS. Owners can issue expiring invitations under **Knowledge → Documents** and revoke a recipient’s access. Revocation also removes access through chat citations and saved chats that used the document. Requirements extraction needs text for exact source quotes.

Set `AGRIPPA_SEMANTIC_SEARCH_ENABLED=1` before deployment to enable hybrid keyword and Amazon Titan Text Embeddings V2 search. Repository search also needs `AGRIPPA_CODE_INDEX_ENABLED=1`. The stack grants the gateway invocation access to the embedding model in the deployment region. Code semantic search samples up to 1,200 source files per repository at the indexed revision. File and symbol search still cover the existing index. [Amazon Titan Text Embeddings V2](https://docs.aws.amazon.com/bedrock/latest/userguide/model-parameters-titan-embed-text.html)

For the AWS smoke test, upload a short document with a diagram, invite a second account, and use different wording from the document to ask about it in chat. Open the text and figure citations. Revoke the recipient and repeat the direct-link, search, and saved-chat checks.

Run the local fixtures from `applications/agrippa-web`. The greenfield test uses the local AgentCore worker image.

```sh
export AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex"
node server/test/hosted.mjs --reviewed-workflows
node server/test/hosted.mjs --greenfield
```

## Knowledge in chat

Connect Atlassian in Knowledge and choose the site. In a new chat, ask about a Jira issue or Confluence page. Codex can look up either source automatically and attach clickable citations. The gateway uses the signed-in caller’s Atlassian grant and checks it when each tool runs. The composer’s `+` menu and `@` also accept explicit sources, including uploaded documents.

Ask for implementation as a follow-up when the chat has an AgentCore coding worker. Jira mutations go through the existing reviewed workflows. Existing Codex threads keep the tools they were created with.

For the AWS smoke test, confirm that a connected user can retrieve and cite a known issue and page without selecting sources. Repeat with an account lacking access to the artifacts. The fixture can be run locally with the release Codex binary and local worker image from `applications/agrippa-web`.

```sh
AGRIPPA_CODEX_BIN="$HOME/Documents/codex/codex-rs/target/release/codex" node server/test/hosted.mjs --atlassian-chat
```

Add `--preview` to try it in the browser. Ask “What does ENG-41 require, and why did the retry design change?” The preview defaults to port 8766. Set `AGRIPPA_FIXTURE_PREVIEW_PORT` to run it alongside another preview.

## Automatic chat tools

New chats receive the configured tools applicable to the signed-in user and workspace. Codex chooses which tools to use for the task. Uploaded documents use the caller’s library. Jira and Confluence use the caller’s selected Atlassian grant. Jama reads use the same approved project catalog as Knowledge. GitHub reads use the configured credential and are confined to the coding session’s repository.

Jira drafts can be prepared in chat and reviewed under Tickets. Creating a draft issue in Jira requires the caller to approve it and have write access on their selected site. Sprint scheduling, requirement publishing, Jira amendments, and draft PR publication retain their separate workflows.

To provision hosted MCP, set `AGRIPPA_HOSTED_MCP_SECRET_ARN` to a Secrets Manager secret in the deployment account and region. Provide HTTPS Streamable HTTP endpoints, exact approved read-only tools, and permitted Cognito `sub` values. The optional `token` is a bearer credential for the remote server. It stays with the gateway broker.

```json
[
  {
    "name": "handbook",
    "url": "https://mcp.example.com/mcp",
    "tools": ["search", "read_page"],
    "subjects": ["approved-cognito-subject"]
  }
]
```

For the local hosted fixture, run `node server/test/hosted.mjs --tool-catalog` from `applications/agrippa-web` with `AGRIPPA_CODEX_BIN` set to the release binary and the local worker image available. Add `--preview` and ask “Check the uploaded spec, requirement trace, issue feedback, and handbook for deployment retries.”
