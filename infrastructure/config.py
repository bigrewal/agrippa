"""Resolve deployment settings from CDK, shell overrides, and local defaults."""

from dataclasses import dataclass
from ipaddress import IPv4Network
import json
import os
import re
import subprocess
from urllib.parse import urlsplit

from aws_cdk import aws_iam as iam

STACK_IDS = {"dev": "AgrippaDev", "dev-2": "AgrippaDev2", "prod": "AgrippaProd"}
SECRET_ARN = r"arn:aws:secretsmanager:([a-z0-9-]+):([0-9]{12}):secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}"
BEDROCK_ARN = r"arn:aws:bedrock:[a-z0-9-]+:(?:[0-9]{12})?:(?:foundation-model|inference-profile|application-inference-profile)/[A-Za-z0-9._:-]+"
HOSTNAME = r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}"
INTEGRATION_SECRETS = {
    "JamaSecret": ("jamaSecretArn", "AGRIPPA_JAMA_SECRET_ARN"),
    "AtlassianSecret": ("atlassianSecretArn", "AGRIPPA_ATLASSIAN_SECRET_ARN"),
    "HostedMcpSecret": ("hostedMcpSecretArn", "AGRIPPA_HOSTED_MCP_SECRET_ARN"),
    "WorkspaceRepositoriesSecret": ("workspaceRepositoriesSecretArn", "AGRIPPA_WORKSPACE_REPOSITORIES_SECRET_ARN"),
    "GreenfieldSecret": ("greenfieldSecretArn", "AGRIPPA_GREENFIELD_SECRET_ARN"),
}


def aws_json(*args):
    try:
        return json.loads(subprocess.check_output(["aws", *args, "--output", "json"], text=True))
    except FileNotFoundError as error:
        raise ValueError("Install the AWS CLI for deployment lookups, or provide their results in CDK context.") from error
    except subprocess.CalledProcessError as error:
        raise ValueError(f"AWS lookup failed for {args[0]} {args[1]}. Check the profile and Region.") from error


def load_local_context(path):
    try:
        settings = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except json.JSONDecodeError as error:
        raise ValueError("Fix the JSON in cdk.local.json.") from error
    context = settings.get("context") if isinstance(settings, dict) else None
    if not isinstance(context, dict) or any(name in context and not isinstance(context[name], dict) for name in STACK_IDS):
        raise ValueError("cdk.local.json must contain a context object with per-environment objects.")
    return context


@dataclass(frozen=True)
class CodingWorker:
    image_uri: str
    image_repository: str
    name: str
    revision: str


@dataclass(frozen=True)
class CorporateSignIn:
    user_pool_arn: str
    domain_prefix: str
    provider: str


@dataclass(frozen=True)
class CodeSense:
    api_url: str
    api_stage_arn: str
    api_region: str
    key_arn: str
    key_region: str
    lambda_arn: str | None
    repository: str
    index: str
    subjects: tuple[str, ...]

    def add_permissions(self, task_role):
        paths = ["/GET/svc/repos"] if self.lambda_arn else ["/GET/svc/repos", "/POST/svc/stateless/chat"]
        task_role.add_to_policy(iam.PolicyStatement(
            actions=["execute-api:Invoke"], resources=[self.api_stage_arn + path for path in paths],
        ))
        task_role.add_to_policy(iam.PolicyStatement(actions=["secretsmanager:GetSecretValue"], resources=[self.key_arn]))
        if self.lambda_arn:
            task_role.add_to_policy(iam.PolicyStatement(actions=["lambda:InvokeFunction"], resources=[self.lambda_arn]))

    def environment(self):
        env = {
            "CODESENSE_ENABLED": "true", "CODESENSE_API_URL": self.api_url, "CODESENSE_REGION": self.api_region,
            "CODESENSE_SECRET_NAME": self.key_arn, "CODESENSE_SECRET_REGION": self.key_region,
            "CODESENSE_REPO_NAME": self.index, "AGRIPPA_CODESENSE_REPOSITORY": self.repository,
            "AGRIPPA_CODESENSE_ALLOWED_SUBJECTS": ",".join(self.subjects),
        }
        if self.lambda_arn:
            env["CODESENSE_LAMBDA_NAME"] = self.lambda_arn
        return env


class Deployment:
    def __init__(self, node, local_context=None):
        self.node = node
        self.name = self.setting("deployment", "AGRIPPA_DEPLOYMENT", "dev")
        if self.name not in STACK_IDS:
            raise ValueError("Select a deployment with -c deployment=dev, dev-2, or prod.")
        self.stack_id = STACK_IDS[self.name]
        self.defaults = {**node.get_context(self.name), **(local_context or {}).get(self.name, {})}
        self.account = self.setting("account", "AGRIPPA_AWS_ACCOUNT", self.defaults["account"])
        self.region = self.setting("region", "AGRIPPA_AWS_REGION", self.defaults["region"])
        if not re.fullmatch(r"[0-9]{12}", self.account) or not re.fullmatch(r"[a-z]{2}(?:-[a-z0-9]+)+-\d+", self.region):
            raise ValueError("Set a valid AWS account and Region in cdk.local.json or with AGRIPPA_AWS_ACCOUNT and AGRIPPA_AWS_REGION.")
        root_id = self.defaults["root_id"]
        self.domain = self.setting("domain", "AGRIPPA_DOMAIN", f'{root_id}.{self.defaults["zone_name"]}').lower()
        self.zone_id = self.setting("zoneId", "AGRIPPA_ROUTE53_ZONE_ID", self.defaults["hosted_zone_id"])
        self.certificate_arn = self.setting("certificateArn", "AGRIPPA_CERTIFICATE_ARN", self.defaults["certificate"])
        self.cognito_prefix = self.setting("cognitoPrefix", "AGRIPPA_COGNITO_PREFIX", f"{root_id}-codex-{self.account}")
        self.bedrock_model = self.setting("bedrockModel", "AGRIPPA_BEDROCK_MODEL", self.defaults["bedrock_models"][0]["id"])
        self.runtime_name = root_id.replace("-", "_") + "_coding"
        if not re.fullmatch(HOSTNAME, self.domain) or not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", self.cognito_prefix):
            raise ValueError("Use a fully qualified HTTPS hostname and an available Cognito domain prefix.")
        if self.zone_id and not re.fullmatch(r"Z[A-Z0-9]+", self.zone_id):
            raise ValueError("Use a Route 53 hosted zone ID or pass -c zoneId= to configure DNS separately.")
        if not re.fullmatch(fr"arn:aws:acm:{self.region}:{self.account}:certificate/[a-f0-9-]+", self.certificate_arn):
            raise ValueError("Use an ACM certificate in the selected deployment account and Region.")
        cidrs = self.setting("allowedCidr", "AGRIPPA_INGRESS_CIDR")
        self.allowed_cidrs = cidrs.split(",") if cidrs else [entry["ip"] for entry in self.defaults["allowed_ips"]]
        self.allowed_cidrs = tuple(dict.fromkeys(str(IPv4Network(cidr.strip())) for cidr in self.allowed_cidrs))

    def verify_certificate(self):
        certificate = aws_json("acm", "describe-certificate", "--region", self.region, "--certificate-arn", self.certificate_arn)["Certificate"]
        names = {certificate["DomainName"], *certificate.get("SubjectAlternativeNames", [])}
        wildcard = "*." + self.domain.split(".", 1)[1]
        if certificate["Status"] != "ISSUED" or not names.intersection({self.domain, wildcard}):
            raise ValueError("The selected ACM certificate must be issued and cover the Agrippa hostname.")

    def setting(self, key, variable, default=None):
        context = self.node.try_get_context(key)
        if context is not None:
            return context.strip() if isinstance(context, str) else context
        return os.environ.get(variable, default)

    def secret_arn(self, key, variable):
        value = self.setting(key, variable)
        if value:
            match = re.fullmatch(SECRET_ARN, value)
            if not match or match.groups() != (self.region, self.account):
                raise ValueError(f"Set {variable} to a complete Secrets Manager ARN in the deployment account and Region.")
        return value

    def bedrock_resources(self):
        configured = self.setting("bedrockResources", "AGRIPPA_BEDROCK_RESOURCE_ARNS")
        if configured:
            arns = [arn.strip() for arn in configured.split(",")]
        else:
            profile = aws_json(
                "bedrock", "get-inference-profile", "--region", self.region,
                "--inference-profile-identifier", self.bedrock_model,
            )
            arns = [profile["inferenceProfileArn"], *(model["modelArn"] for model in profile["models"])]
        if not all(re.fullmatch(BEDROCK_ARN, arn) for arn in arns):
            raise ValueError("Provide exact Bedrock inference profile and destination model ARNs.")
        return arns

    def coding_worker(self):
        image = self.setting("workerImageUri", "AGRIPPA_WORKER_IMAGE_URI")
        if not image:
            return None
        registry = f"{self.account}.dkr.ecr.{self.region}.amazonaws.com/"
        image_match = re.fullmatch(
            re.escape(registry) + r"([a-z0-9]+(?:[._/-][a-z0-9]+)*):[A-Za-z0-9_.-]+", image
        )
        name = self.setting("workerRepository", "AGRIPPA_WORKER_REPOSITORY", "")
        revision = self.setting("workerRevision", "AGRIPPA_WORKER_REVISION", "")
        if not image_match or not re.fullmatch(r"[\w.-]+(?:/[\w.-]+)?", name, re.ASCII) or not re.fullmatch(r"[a-f0-9]{40,64}", revision):
            raise ValueError("Use a tagged ECR worker image in this account and Region, an approved repository, and a full commit SHA.")
        return CodingWorker(image, image_match[1], name, revision)

    def corporate_sign_in(self):
        default_account = (self.account, self.region) == (self.defaults["account"], self.defaults["region"])
        default_pool = self.defaults.get("cognito_userpool_arn") if default_account else None
        mode = self.setting("signInMode", "AGRIPPA_SIGN_IN_MODE", "corporate" if default_pool else "cognito")
        if mode == "cognito":
            return None
        if mode != "corporate":
            raise ValueError("Set AGRIPPA_SIGN_IN_MODE to corporate or cognito.")
        pool = self.setting("corporateUserPoolArn", "AGRIPPA_CORPORATE_USER_POOL_ARN", default_pool)
        use_pool_defaults = bool(default_pool and pool == default_pool)
        domain = self.setting("corporateDomainPrefix", "AGRIPPA_CORPORATE_DOMAIN_PREFIX",
                              self.defaults.get("cognito_domain_prefix") if use_pool_defaults else None)
        if (not re.fullmatch(fr"arn:aws:cognito-idp:{self.region}:{self.account}:userpool/{self.region}_[A-Za-z0-9]+", pool or "")
                or not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", domain or "")):
            raise ValueError("Corporate sign-in requires a Cognito user pool and domain prefix in the deployment account and Region.")
        provider = self.setting("corporateIdentityProvider", "AGRIPPA_CORPORATE_IDENTITY_PROVIDER",
                                self.defaults.get("cognito_identity_provider") if use_pool_defaults else None)
        existing_client = self.defaults.get("cognito_ui_client_id") if use_pool_defaults else None
        if not provider and existing_client:
            client = aws_json(
                "cognito-idp", "describe-user-pool-client", "--region", self.region,
                "--user-pool-id", pool.rsplit("/", 1)[1], "--client-id", existing_client,
            )["UserPoolClient"]
            providers = [item for item in client.get("SupportedIdentityProviders", []) if item != "COGNITO"]
            if len(providers) == 1:
                provider, = providers
        if not re.fullmatch(r"[\w.-]{1,32}", provider or "", re.ASCII) or provider == "COGNITO":
            raise ValueError("Set AGRIPPA_CORPORATE_IDENTITY_PROVIDER to the existing provider name in Cognito.")
        return CorporateSignIn(pool, domain, provider)

    def code_sense(self, worker):
        api_url = self.setting("codeSenseApiUrl", "CODESENSE_API_URL")
        stage = self.setting("codeSenseApiStageArn", "CODESENSE_API_STAGE_ARN")
        key = self.setting("codeSenseSecretArn", "CODESENSE_SECRET_ARN")
        function = self.setting("codeSenseLambdaArn", "CODESENSE_LAMBDA_ARN")
        repository = self.setting("codeSenseRepository", "AGRIPPA_CODESENSE_REPOSITORY", "").lower()
        index = self.setting("codeSenseIndex", "CODESENSE_REPO_NAME", "")
        subjects = self.setting("codeSenseSubjects", "AGRIPPA_CODESENSE_ALLOWED_SUBJECTS", "")
        if not any((api_url, stage, key, function, repository, index, subjects)):
            return None
        stage_match = re.fullmatch(r"arn:aws:execute-api:([a-z0-9-]+):[0-9]{12}:[a-z0-9]+/[\w-]+", stage or "")
        key_match = re.fullmatch(SECRET_ARN, key or "")
        api_url = api_url or self.defaults.get("codesense_api_url", "")
        parsed_url = urlsplit(api_url)
        if (parsed_url.scheme != "https" or not parsed_url.hostname or parsed_url.username or parsed_url.password
                or parsed_url.query or parsed_url.fragment or not stage_match or not key_match
                or (function and not re.fullmatch(
                    fr"arn:aws:lambda:{stage_match[1]}:[0-9]{{12}}:function:[\w-]+(?::[\w-]+)?", function, re.ASCII
                ))):
            raise ValueError("Use an HTTPS CodeSense endpoint, its execute-api stage ARN and a complete key secret ARN.")
        subjects = tuple(subject.strip() for subject in subjects.split(","))
        if (not worker or not re.fullmatch(r"[\w.-]+/[\w.-]+", repository, re.ASCII)
                or repository != worker.name.lower() or len(index) > 200
                or not re.fullmatch(r"[\w.-]+(?:/[\w.-]+)?", index, re.ASCII) or len(subjects) > 200
                or not all(re.fullmatch(r"[A-Za-z0-9_-]{1,128}", subject) for subject in subjects)):
            raise ValueError("Map the CodeSense index to the configured AgentCore repository and list its approved Cognito subjects.")
        return CodeSense(api_url, stage, stage_match[1], key, key_match[1], function, repository, index, subjects)

    def stack_options(self):
        worker = self.coding_worker()
        github_secret_arn = self.secret_arn("githubSecretArn", "AGRIPPA_GITHUB_SECRET_ARN")
        github_publish_base = self.setting("githubPublishBase", "AGRIPPA_GITHUB_PUBLISH_BASE")
        secrets = {name: self.secret_arn(*setting) for name, setting in INTEGRATION_SECRETS.items()}
        code_index = self.setting("codeIndexEnabled", "AGRIPPA_CODE_INDEX_ENABLED") in ("1", True)
        semantic_search = self.setting("semanticSearchEnabled", "AGRIPPA_SEMANTIC_SEARCH_ENABLED") in ("1", True)
        story_points = self.setting("jiraStoryPointsField", "AGRIPPA_JIRA_STORY_POINTS_FIELD")
        if story_points and not re.fullmatch(r"customfield_[0-9]{1,9}", story_points):
            raise ValueError("Use the Jira custom field ID for story points, such as customfield_10016.")
        if secrets["GreenfieldSecret"] and (not worker or not github_secret_arn):
            raise ValueError("Project provisioning requires AgentCore, a workspace GitHub token and a provisioning secret.")
        if secrets["WorkspaceRepositoriesSecret"] and (not worker or not github_secret_arn):
            raise ValueError("Additional workspace repositories require AgentCore and a GitHub token secret.")
        if code_index and (not worker or not github_secret_arn or ("/" not in worker.name and not secrets["WorkspaceRepositoriesSecret"])):
            raise ValueError("Code indexing requires AgentCore, a GitHub token secret and an approved GitHub repository.")
        if github_publish_base and (not github_secret_arn or not worker or "/" not in worker.name):
            raise ValueError("Hosted PR publishing requires AgentCore with an owner/repository name, a GitHub token secret and a base branch.")
        if github_secret_arn and not (github_publish_base or code_index or secrets["WorkspaceRepositoriesSecret"] or secrets["GreenfieldSecret"]):
            raise ValueError("Enable a hosted repository workflow to use the GitHub token secret.")
        code_sense = self.code_sense(worker)
        return {
            "domain": self.domain, "certificate_arn": self.certificate_arn, "cognito_prefix": self.cognito_prefix,
            "bedrock_model": self.bedrock_model, "bedrock_resources": self.bedrock_resources(),
            "zone_id": self.zone_id, "allowed_cidrs": self.allowed_cidrs, "runtime_name": self.runtime_name,
            "coding_worker": worker, "integration_secret_arns": secrets, "github_secret_arn": github_secret_arn,
            "github_publish_base": github_publish_base, "code_sense": code_sense, "jira_story_points_field": story_points,
            "code_index_enabled": code_index, "semantic_search_enabled": semantic_search,
            "corporate_sign_in": self.corporate_sign_in(),
        }
