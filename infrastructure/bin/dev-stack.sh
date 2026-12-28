#!/bin/sh
set -eu

if [ "$#" -ne 1 ]; then
  printf '%s\n' 'Usage: infrastructure/bin/dev-stack.sh synth|diff|deploy' >&2
  exit 2
fi
case "$1" in
  synth|diff|deploy) action=$1 ;;
  *) printf '%s\n' 'Choose synth, diff or deploy.' >&2; exit 2 ;;
esac

: "${AWS_REGION:?Set AWS_REGION to the region for Agrippa and the ACM certificate.}"
: "${AGRIPPA_DOMAIN:?Set AGRIPPA_DOMAIN to the pilot hostname.}"
: "${AGRIPPA_CERTIFICATE_ARN:?Set AGRIPPA_CERTIFICATE_ARN to an issued ACM certificate.}"
: "${AGRIPPA_COGNITO_PREFIX:?Set AGRIPPA_COGNITO_PREFIX to an available Cognito domain prefix.}"
: "${AGRIPPA_BEDROCK_MODEL:?Set AGRIPPA_BEDROCK_MODEL to an invokable Bedrock model or inference profile.}"

infra=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$infra"
if [ ! -x .build/codex ] || [ ! -s .build/codex-revision ]; then
  printf '%s\n' 'Prepare the Linux ARM64 release with infrastructure/bin/build-codex.sh first.' >&2
  exit 2
fi

arns=${AGRIPPA_BEDROCK_RESOURCE_ARNS:-}
if [ -z "$arns" ]; then
  profile=$(aws bedrock get-inference-profile --region "$AWS_REGION" --inference-profile-identifier "$AGRIPPA_BEDROCK_MODEL" --output json)
  arns=$(printf '%s' "$profile" | python3 -c 'import json,sys; p=json.load(sys.stdin); print(",".join([p["inferenceProfileArn"], *(m["modelArn"] for m in p["models"])]))')
fi
certificate_status=$(aws acm describe-certificate --region "$AWS_REGION" --certificate-arn "$AGRIPPA_CERTIFICATE_ARN" --query 'Certificate.Status' --output text)
if [ "$certificate_status" != ISSUED ]; then
  printf '%s\n' 'The ACM certificate must be issued before deployment.' >&2
  exit 2
fi

set -- "$action" AgrippaDev -c "domain=$AGRIPPA_DOMAIN" -c "certificateArn=$AGRIPPA_CERTIFICATE_ARN" \
  -c "cognitoPrefix=$AGRIPPA_COGNITO_PREFIX" -c "bedrockModel=$AGRIPPA_BEDROCK_MODEL" -c "bedrockResources=$arns"
if [ -n "${AGRIPPA_ROUTE53_ZONE_ID:-}" ]; then set -- "$@" -c "zoneId=$AGRIPPA_ROUTE53_ZONE_ID"; fi
if [ -n "${AGRIPPA_INGRESS_CIDR:-}" ]; then set -- "$@" -c "allowedCidr=$AGRIPPA_INGRESS_CIDR"; fi
if [ -n "${AGRIPPA_JAMA_SECRET_ARN:-}" ]; then set -- "$@" -c "jamaSecretArn=$AGRIPPA_JAMA_SECRET_ARN"; fi
if [ -n "${AGRIPPA_ATLASSIAN_SECRET_ARN:-}" ]; then set -- "$@" -c "atlassianSecretArn=$AGRIPPA_ATLASSIAN_SECRET_ARN"; fi
if [ -n "${AGRIPPA_JIRA_STORY_POINTS_FIELD:-}" ]; then set -- "$@" -c "jiraStoryPointsField=$AGRIPPA_JIRA_STORY_POINTS_FIELD"; fi
if [ -n "${AGRIPPA_HOSTED_MCP_SECRET_ARN:-}" ]; then set -- "$@" -c "hostedMcpSecretArn=$AGRIPPA_HOSTED_MCP_SECRET_ARN"; fi
if [ -n "${AGRIPPA_WORKER_IMAGE_URI:-}" ]; then
  : "${AGRIPPA_WORKER_REPOSITORY:?Set AGRIPPA_WORKER_REPOSITORY to the approved repository name.}"
  : "${AGRIPPA_WORKER_REVISION:?Set AGRIPPA_WORKER_REVISION to the pinned Git commit.}"
  set -- "$@" -c "workerImageUri=$AGRIPPA_WORKER_IMAGE_URI" -c "workerRepository=$AGRIPPA_WORKER_REPOSITORY" -c "workerRevision=$AGRIPPA_WORKER_REVISION"
fi
if [ -n "${AGRIPPA_GITHUB_SECRET_ARN:-}" ]; then set -- "$@" -c "githubSecretArn=$AGRIPPA_GITHUB_SECRET_ARN"; fi
if [ -n "${AGRIPPA_GITHUB_PUBLISH_BASE:-}" ]; then set -- "$@" -c "githubPublishBase=$AGRIPPA_GITHUB_PUBLISH_BASE"; fi
if [ -n "${AGRIPPA_WORKSPACE_REPOSITORIES_SECRET_ARN:-}" ]; then set -- "$@" -c "workspaceRepositoriesSecretArn=$AGRIPPA_WORKSPACE_REPOSITORIES_SECRET_ARN"; fi
if [ "${AGRIPPA_CODE_INDEX_ENABLED:-}" = 1 ]; then set -- "$@" -c "codeIndexEnabled=1"; fi
if [ "${AGRIPPA_SEMANTIC_SEARCH_ENABLED:-}" = 1 ]; then set -- "$@" -c "semanticSearchEnabled=1"; fi
if [ -n "${AGRIPPA_GREENFIELD_SECRET_ARN:-}" ]; then set -- "$@" -c "greenfieldSecretArn=$AGRIPPA_GREENFIELD_SECRET_ARN"; fi
if [ -n "${CODESENSE_API_URL:-}${CODESENSE_API_STAGE_ARN:-}${CODESENSE_SECRET_ARN:-}${CODESENSE_LAMBDA_ARN:-}${CODESENSE_REPO_NAME:-}${AGRIPPA_CODESENSE_REPOSITORY:-}${AGRIPPA_CODESENSE_ALLOWED_SUBJECTS:-}" ]; then
  : "${CODESENSE_API_URL:?Set the CodeSense HTTPS stage URL.}"
  : "${CODESENSE_API_STAGE_ARN:?Set the CodeSense execute-api stage ARN.}"
  : "${CODESENSE_SECRET_ARN:?Set the CodeSense API-key secret ARN.}"
  : "${CODESENSE_REPO_NAME:?Set the exact CodeSense index name.}"
  : "${AGRIPPA_CODESENSE_REPOSITORY:?Set the owner/repository that this index serves.}"
  : "${AGRIPPA_CODESENSE_ALLOWED_SUBJECTS:?Set the comma-separated Cognito user subjects approved for the repository.}"
  set -- "$@" -c "codeSenseApiUrl=$CODESENSE_API_URL" -c "codeSenseApiStageArn=$CODESENSE_API_STAGE_ARN" \
    -c "codeSenseSecretArn=$CODESENSE_SECRET_ARN" -c "codeSenseIndex=$CODESENSE_REPO_NAME" \
    -c "codeSenseRepository=$AGRIPPA_CODESENSE_REPOSITORY" -c "codeSenseSubjects=$AGRIPPA_CODESENSE_ALLOWED_SUBJECTS"
  if [ -n "${CODESENSE_LAMBDA_ARN:-}" ]; then set -- "$@" -c "codeSenseLambdaArn=$CODESENSE_LAMBDA_ARN"; fi
fi
if [ "$action" = deploy ]; then set -- "$@" --outputs-file .build/dev-outputs.json; fi
export AWS_DEFAULT_REGION="$AWS_REGION"
exec npm run cdk -- "$@"
