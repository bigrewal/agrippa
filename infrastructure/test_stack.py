import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from aws_cdk import App, Environment
from aws_cdk.assertions import Match, Template
from aws_cdk.aws_ecs import ContainerImage

from infrastructure.app_stacks.agrippa_stack import AgrippaStack, SESSION_COOKIE
from infrastructure.config import Deployment, load_local_context

ACCOUNT = "123456789012"
REGION = "us-east-1"
MODEL_ID = "global.xai.grok-4.7"
MODEL = f"arn:aws:bedrock:{REGION}:{ACCOUNT}:inference-profile/{MODEL_ID}"
CERT = f"arn:aws:acm:{REGION}:{ACCOUNT}:certificate/01234567-0123-0123-0123-0123456789ab"
HOST = "agrippa.example.com"
ROOT = Path(__file__).resolve().parents[1]


def deployment(**overrides):
    context = json.loads((ROOT / "cdk.json").read_text())["context"]
    context.update(
        account=ACCOUNT, region=REGION, domain=HOST, certificateArn=CERT, cognitoPrefix="agrippa-fixture",
        bedrockModel=MODEL_ID, bedrockResources=MODEL, zoneId="Z123EXAMPLE", allowedCidr="203.0.113.0/24",
    )
    context.update(overrides)
    app = App(context=context)
    return app, Deployment(app.node)


def synth(**overrides):
    app, config = deployment(**overrides)
    return Template.from_stack(AgrippaStack(
        app, config.stack_id, env=Environment(account=config.account, region=config.region),
        image=ContainerImage.from_registry("example.invalid/agrippa:fixture"), **config.stack_options(),
    ))


def secret(name):
    return f"arn:aws:secretsmanager:{REGION}:{ACCOUNT}:secret:agrippa-dev/{name}-AbCd12"


class StackTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.base = synth()

    def test_local_environment_overrides_the_public_example(self):
        context = json.loads((ROOT / "cdk.json").read_text())["context"]
        self.assertEqual(context["dev"]["account"], "")
        self.assertEqual(context["dev"]["certificate"], "")
        selected = {
            "account": ACCOUNT, "certificate": CERT, "hosted_zone_id": "ZEXAMPLE", "zone_name": "pilot.example.com",
            "bedrock_models": [{"id": MODEL_ID}], "allowed_ips": [{"ip": "198.51.100.0/24"}],
        }
        with TemporaryDirectory() as folder:
            path = Path(folder) / "cdk.local.json"
            self.assertEqual(load_local_context(path), {})
            path.write_text(json.dumps({"context": {name: selected for name in ("dev", "dev-2", "prod")}}))
            local = load_local_context(path)
        for name, stack_id in (("dev", "AgrippaDev"), ("dev-2", "AgrippaDev2"), ("prod", "AgrippaProd")):
            with self.subTest(name=name):
                config = Deployment(App(context={**context, "deployment": name}).node, local)
                self.assertEqual(config.stack_id, stack_id)
                self.assertEqual((config.account, config.region), (ACCOUNT, REGION))
                self.assertEqual(config.certificate_arn, CERT)
                self.assertEqual(config.zone_id, selected["hosted_zone_id"])
                self.assertEqual(config.domain, f'agrippa-{name}.{selected["zone_name"]}')
                self.assertEqual(config.bedrock_model, MODEL_ID)
                self.assertEqual(config.allowed_cidrs, ("198.51.100.0/24",))
                self.assertIsNone(config.corporate_sign_in())

    def test_discovers_corporate_provider_from_local_pool_settings(self):
        context = json.loads((ROOT / "cdk.json").read_text())["context"]
        pool_id = f"{REGION}_ExamplePool"
        pool_arn = f"arn:aws:cognito-idp:{REGION}:{ACCOUNT}:userpool/{pool_id}"
        app = App(context=context)
        config = Deployment(app.node, {"dev": {
            "account": ACCOUNT, "certificate": CERT, "cognito_userpool_arn": pool_arn,
            "cognito_domain_prefix": "example-company", "cognito_ui_client_id": "existingclient",
        }})
        with patch("infrastructure.config.aws_json", return_value={
            "UserPoolClient": {"SupportedIdentityProviders": ["COGNITO", "Microsoft-SSO"]},
        }) as lookup:
            sign_in = config.corporate_sign_in()
        self.assertEqual((sign_in.user_pool_arn, sign_in.domain_prefix, sign_in.provider),
                         (pool_arn, "example-company", "Microsoft-SSO"))
        lookup.assert_called_once_with("cognito-idp", "describe-user-pool-client", "--region", REGION,
                                       "--user-pool-id", pool_id, "--client-id", "existingclient")

    def test_https_authenticates_the_app_and_api(self):
        self.base.has_resource_properties("AWS::Cognito::UserPool", {
            "AdminCreateUserConfig": {"AllowAdminCreateUserOnly": True},
        })
        self.base.has_resource_properties("AWS::Cognito::UserPoolClient", {
            "GenerateSecret": True, "AllowedOAuthFlows": ["code"],
            "CallbackURLs": [f"https://{HOST}/oauth2/idpresponse"], "LogoutURLs": [f"https://{HOST}/signed-out"],
        })
        for resource, property_name, action in (
            ("AWS::ElasticLoadBalancingV2::Listener", "DefaultActions", "allow"),
            ("AWS::ElasticLoadBalancingV2::ListenerRule", "Actions", "deny"),
            ("AWS::ElasticLoadBalancingV2::ListenerRule", "Actions", "authenticate"),
        ):
            self.base.has_resource_properties(resource, {
                property_name: Match.array_with([Match.object_like({
                    "Type": "authenticate-cognito", "AuthenticateCognitoConfig": {
                        "OnUnauthenticatedRequest": action, "SessionCookieName": SESSION_COOKIE,
                    },
                })]),
            })
        self.base.has_resource_properties("AWS::ElasticLoadBalancingV2::ListenerRule", {
            "Conditions": [{"Field": "path-pattern", "PathPatternConfig": {"Values": ["/login", "/signed-out", "/assets/*"]}}],
            "Actions": Match.array_with([Match.object_like({"Type": "forward"})]),
        })
        self.base.has_resource_properties("AWS::ElasticLoadBalancingV2::TargetGroup", {"HealthCheckPath": "/healthz", "TargetType": "ip"})
        self.base.has_resource_properties("AWS::Route53::RecordSet", {"HostedZoneId": "Z123EXAMPLE", "Type": "A"})
        ingress = [item["Properties"] for item in self.base.find_resources("AWS::EC2::SecurityGroupIngress").values()]
        gateway_ingress = [item for item in ingress if item["FromPort"] == 8781]
        self.assertEqual(len(gateway_ingress), 1)
        self.assertIn("SourceSecurityGroupId", gateway_ingress[0])
        self.assertNotIn("CidrIp", gateway_ingress[0])
        self.assertTrue(all(item["CidrIp"] == "203.0.113.0/24" for item in ingress if "CidrIp" in item))

    def test_corporate_login_uses_existing_pool_and_a_dedicated_client(self):
        pool_id = f"{REGION}_ExamplePool"
        enabled = synth(
            signInMode="corporate", corporateUserPoolArn=f"arn:aws:cognito-idp:{REGION}:{ACCOUNT}:userpool/{pool_id}",
            corporateDomainPrefix="example-company", corporateIdentityProvider="Microsoft-SSO",
        )
        enabled.resource_count_is("AWS::Cognito::UserPool", 0)
        enabled.resource_count_is("AWS::Cognito::UserPoolDomain", 0)
        enabled.has_resource_properties("AWS::Cognito::UserPoolClient", {
            "UserPoolId": pool_id, "GenerateSecret": True, "AllowedOAuthFlows": ["code"],
            "SupportedIdentityProviders": ["Microsoft-SSO"],
        })
        enabled.has_resource_properties("AWS::ElasticLoadBalancingV2::ListenerRule", {
            "Conditions": [{"Field": "path-pattern", "PathPatternConfig": {"Values": ["/auth/sign-in", "/oauth2/idpresponse"]}}],
            "Actions": Match.array_with([Match.object_like({
                "Type": "authenticate-cognito", "AuthenticateCognitoConfig": {
                    "OnUnauthenticatedRequest": "authenticate", "UserPoolDomain": "example-company",
                    "AuthenticationRequestExtraParams": {"identity_provider": "Microsoft-SSO"},
                },
            })]),
        })

    def test_single_gateway_and_restricted_state_and_bedrock_access(self):
        self.base.has_resource_properties("AWS::ECS::Service", {
            "DesiredCount": 1, "LaunchType": "FARGATE", "DeploymentConfiguration": {
                "MinimumHealthyPercent": 0, "MaximumPercent": 100, "DeploymentCircuitBreaker": {"Enable": True, "Rollback": True},
            },
        })
        self.base.has_resource_properties("AWS::ECS::TaskDefinition", {
            "RuntimePlatform": {"CpuArchitecture": "ARM64", "OperatingSystemFamily": "LINUX"},
            "ContainerDefinitions": Match.array_with([Match.object_like({
                "User": "1000:1000", "MountPoints": [{"ContainerPath": "/data", "ReadOnly": False, "SourceVolume": "state"}],
                "Environment": Match.array_with([
                    {"Name": "AGRIPPA_RUNTIME", "Value": "aws-dev"}, {"Name": "AGRIPPA_MODEL_PROVIDER", "Value": "bedrock"},
                    {"Name": "AGRIPPA_MODEL", "Value": MODEL_ID},
                ]),
            })]),
            "Volumes": [{"Name": "state", "EFSVolumeConfiguration": {
                "FilesystemId": Match.any_value(), "AuthorizationConfig": {"AccessPointId": Match.any_value(), "IAM": "ENABLED"},
                "TransitEncryption": "ENABLED",
            }}],
        })
        filesystem, = self.base.find_resources("AWS::EFS::FileSystem").values()
        self.assertEqual(filesystem["DeletionPolicy"], "Retain")
        self.assertTrue(filesystem["Properties"]["Encrypted"])
        deny_rules = filesystem["Properties"]["FileSystemPolicy"]["Statement"]
        self.assertTrue(all(rule["Effect"] == "Deny" for rule in deny_rules))
        self.assertTrue(any(rule["Condition"].get("Bool", {}).get("aws:SecureTransport") == "false" for rule in deny_rules))
        self.assertTrue(any("aws:PrincipalArn" in rule["Condition"].get("ArnNotEquals", {}) for rule in deny_rules))
        policies = (resource["Properties"]["PolicyDocument"]["Statement"] for resource in self.base.find_resources("AWS::IAM::Policy").values())
        statements = next(rules for rules in policies if any("bedrock:InvokeModel" in rule["Action"] for rule in rules))
        bedrock, efs = statements
        self.assertEqual(bedrock["Action"], ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"])
        self.assertIn(MODEL, bedrock["Resource"])
        self.assertNotIn("*", bedrock["Resource"])
        self.assertIn("elasticfilesystem:AccessPointArn", efs["Condition"]["StringEquals"])

    def test_worker_and_gateway_integrations(self):
        worker_image = f"{ACCOUNT}.dkr.ecr.{REGION}.amazonaws.com/agrippa-codex-worker:fixture"
        stage = "arn:aws:execute-api:eu-west-2:112233445566:codesense/pilot"
        enabled = synth(
            workerImageUri=worker_image, workerRepository="team/pilot", workerRevision="a" * 40,
            githubSecretArn=secret("github"), githubPublishBase="main", jiraStoryPointsField="customfield_10016",
            codeIndexEnabled="1", semanticSearchEnabled="1", atlassianSecretArn=secret("atlassian"),
            jamaSecretArn=secret("jama"), hostedMcpSecretArn=secret("mcp"),
            workspaceRepositoriesSecretArn=secret("grants"), greenfieldSecretArn=secret("greenfield"),
            codeSenseApiUrl="https://codesense.example.com/pilot", codeSenseApiStageArn=stage,
            codeSenseSecretArn=secret("codesense"), codeSenseRepository="team/pilot",
            codeSenseIndex="pilot-index", codeSenseSubjects="fixture-user",
        )
        enabled.has_resource_properties("AWS::BedrockAgentCore::Runtime", {
            "PlatformVersion": "V2", "ProtocolConfiguration": "HTTP",
            "AgentRuntimeArtifact": {"ContainerConfiguration": {"ContainerUri": worker_image}},
            "FilesystemConfigurations": [{"SessionStorage": {"MountPath": "/mnt/agrippa"}}],
        })
        task, = enabled.find_resources("AWS::ECS::TaskDefinition").values()
        gateway, = task["Properties"]["ContainerDefinitions"]
        self.assertEqual({item["Name"]: item["ValueFrom"] for item in gateway["Secrets"]}, {
            "ATLASSIAN_OAUTH_SECRET_JSON": secret("atlassian"), "AGRIPPA_JAMA_SECRET_JSON": secret("jama"),
            "AGRIPPA_HOSTED_MCP_SECRET_JSON": secret("mcp"), "AGRIPPA_WORKSPACE_REPOSITORIES_JSON": secret("grants"),
            "AGRIPPA_GREENFIELD_SECRET_JSON": secret("greenfield"), "AGRIPPA_GITHUB_TOKEN": secret("github") + ":token::",
        })
        env = {item["Name"]: item["Value"] for item in gateway["Environment"]}
        self.assertEqual(env["AGRIPPA_AGENTCORE_REPOSITORY"], "team/pilot")
        self.assertEqual(env["CODESENSE_SECRET_NAME"], secret("codesense"))
        self.assertIn("AGRIPPA_AGENTCORE_RUNTIME_ARN", env)
        worker, = enabled.find_resources("AWS::BedrockAgentCore::Runtime").values()
        self.assertNotIn("EnvironmentVariables", worker["Properties"])
        gateway_role = next(key for key in enabled.find_resources("AWS::IAM::Role") if key.startswith("GatewayRole"))
        enabled.has_resource_properties("AWS::IAM::Policy", {
            "Roles": [{"Ref": gateway_role}],
            "PolicyDocument": {"Statement": Match.array_with([
                {"Action": "bedrock:InvokeModel", "Effect": "Allow", "Resource": {
                    "Fn::Join": ["", ["arn:", {"Ref": "AWS::Partition"}, f":bedrock:{REGION}::foundation-model/amazon.titan-embed-text-v2:0"]],
                }},
                {"Action": "execute-api:Invoke", "Effect": "Allow", "Resource": [stage + "/GET/svc/repos", stage + "/POST/svc/stateless/chat"]},
                {"Action": "secretsmanager:GetSecretValue", "Effect": "Allow", "Resource": secret("codesense")},
            ])},
        })
