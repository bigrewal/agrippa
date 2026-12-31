from aws_cdk import CfnOutput, Duration, RemovalPolicy, Stack
from aws_cdk import aws_bedrockagentcore as agentcore
from aws_cdk import aws_cognito as cognito
from aws_cdk import aws_ec2 as ec2
from aws_cdk import aws_ecs as ecs
from aws_cdk import aws_efs as efs
from aws_cdk import aws_elasticloadbalancingv2 as elbv2
from aws_cdk import aws_elasticloadbalancingv2_actions as listener_actions
from aws_cdk import aws_iam as iam
from aws_cdk import aws_logs as logs
from aws_cdk import aws_route53 as route53
from aws_cdk import aws_secretsmanager as secretsmanager

SESSION_COOKIE = "AgrippaDevSession"
EMBEDDING_MODEL = "amazon.titan-embed-text-v2:0"


class AgrippaStack(Stack):
    def __init__(
        self, scope, construct_id, *, domain, certificate_arn, cognito_prefix,
        bedrock_model, bedrock_resources, image, zone_id=None,
        allowed_cidrs=("0.0.0.0/0",), coding_worker=None,
        integration_secret_arns=None, github_secret_arn=None,
        github_publish_base=None, code_sense=None, jira_story_points_field=None,
        code_index_enabled=False, semantic_search_enabled=False,
        runtime_name="agrippa_dev_coding", corporate_sign_in=None, **kwargs,
    ):
        super().__init__(scope, construct_id, **kwargs)
        origin = "https://" + domain
        port = 8781
        public_subnets = ec2.SubnetSelection(subnet_type=ec2.SubnetType.PUBLIC)
        vpc = ec2.Vpc(
            self, "Vpc", max_azs=2, nat_gateways=0,
            subnet_configuration=[
                ec2.SubnetConfiguration(name="Edge", subnet_type=ec2.SubnetType.PUBLIC, cidr_mask=24)
            ],
        )
        cluster = ecs.Cluster(self, "Cluster", vpc=vpc)
        edge_security = ec2.SecurityGroup(self, "EdgeSecurity", vpc=vpc)
        for cidr in allowed_cidrs:
            edge_security.add_ingress_rule(ec2.Peer.ipv4(cidr), ec2.Port.tcp(443), "HTTPS for pilot users")
            edge_security.add_ingress_rule(ec2.Peer.ipv4(cidr), ec2.Port.tcp(80), "Redirect to HTTPS")
        task_security = ec2.SecurityGroup(self, "TaskSecurity", vpc=vpc)
        task_security.add_ingress_rule(edge_security, ec2.Port.tcp(port), "Gateway traffic from the ALB")
        storage_security = ec2.SecurityGroup(self, "StorageSecurity", vpc=vpc)
        storage_security.add_ingress_rule(task_security, ec2.Port.tcp(2049), "NFS from the gateway only")

        task_role = iam.Role(
            self, "GatewayRole",
            assumed_by=iam.ServicePrincipal(
                "ecs-tasks.amazonaws.com", conditions={"StringEquals": {"aws:SourceAccount": self.account}}
            ),
        )
        efs_actions = ["elasticfilesystem:ClientMount", "elasticfilesystem:ClientWrite"]
        filesystem = efs.FileSystem(
            self, "State", vpc=vpc, vpc_subnets=public_subnets, security_group=storage_security,
            encrypted=True, enable_automatic_backups=True, removal_policy=RemovalPolicy.RETAIN,
            file_system_policy=iam.PolicyDocument(statements=[
                iam.PolicyStatement(
                    effect=iam.Effect.DENY, principals=[iam.AnyPrincipal()],
                    actions=[*efs_actions, "elasticfilesystem:ClientRootAccess"], resources=["*"],
                    conditions={"ArnNotEquals": {"aws:PrincipalArn": task_role.role_arn}},
                ),
                iam.PolicyStatement(
                    effect=iam.Effect.DENY, principals=[iam.AnyPrincipal()],
                    actions=[*efs_actions, "elasticfilesystem:ClientRootAccess"], resources=["*"],
                    conditions={"Bool": {"aws:SecureTransport": "false"}},
                ),
            ]),
        )
        access_point = filesystem.add_access_point(
            "GatewayAccess", path="/agrippa-dev",
            create_acl=efs.Acl(owner_gid="1000", owner_uid="1000", permissions="700"),
            posix_user=efs.PosixUser(gid="1000", uid="1000"),
        )

        client_options = dict(
            generate_secret=True, prevent_user_existence_errors=True,
            o_auth=cognito.OAuthSettings(
                flows=cognito.OAuthFlows(authorization_code_grant=True),
                scopes=[cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL],
                callback_urls=[origin + "/oauth2/idpresponse"], logout_urls=[origin + "/signed-out"],
            ),
        )
        if corporate_sign_in:
            pool = cognito.UserPool.from_user_pool_arn(self, "CorporateUsers", corporate_sign_in.user_pool_arn)
            user_pool_domain = cognito.UserPoolDomain.from_domain_name(self, "CorporateDomain", corporate_sign_in.domain_prefix)
            cognito_url = f"https://{corporate_sign_in.domain_prefix}.auth.{self.region}.{self.url_suffix}"
            client = cognito.UserPoolClient(
                self, "LoadBalancerClient", user_pool=pool, **client_options,
                supported_identity_providers=[cognito.UserPoolClientIdentityProvider.custom(corporate_sign_in.provider)],
            )
        else:
            pool = cognito.UserPool(
                self, "Users", self_sign_up_enabled=False, sign_in_aliases=cognito.SignInAliases(email=True),
                deletion_protection=True, removal_policy=RemovalPolicy.RETAIN,
            )
            client = pool.add_client("LoadBalancerClient", **client_options)
            user_pool_domain = pool.add_domain(
                "SignInDomain", cognito_domain=cognito.CognitoDomainOptions(domain_prefix=cognito_prefix)
            )
            cognito_url = user_pool_domain.base_url()

        load_balancer = elbv2.ApplicationLoadBalancer(
            self, "LoadBalancer", vpc=vpc, vpc_subnets=public_subnets, internet_facing=True,
            security_group=edge_security, idle_timeout=Duration.seconds(180), drop_invalid_header_fields=True,
        )
        if zone_id:
            route53.CfnRecordSet(
                self, "Hostname", hosted_zone_id=zone_id, name=domain, type="A",
                alias_target=route53.CfnRecordSet.AliasTargetProperty(
                    dns_name=load_balancer.load_balancer_dns_name,
                    hosted_zone_id=load_balancer.load_balancer_canonical_hosted_zone_id,
                ),
            )

        bedrock_access = iam.PolicyStatement(
            actions=["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
            resources=list(dict.fromkeys([
                *bedrock_resources, f"arn:{self.partition}:bedrock:{self.region}:{self.account}:project/default",
            ])),
        )
        task_role.add_to_policy(bedrock_access)
        if semantic_search_enabled:
            task_role.add_to_policy(iam.PolicyStatement(
                actions=["bedrock:InvokeModel"],
                resources=[f"arn:{self.partition}:bedrock:{self.region}::foundation-model/{EMBEDDING_MODEL}"],
            ))
        worker = self._add_coding_worker(coding_worker, runtime_name, bedrock_access, task_role) if coding_worker else None
        if code_sense:
            code_sense.add_permissions(task_role)
        task_role.add_to_policy(iam.PolicyStatement(
            actions=efs_actions, resources=[filesystem.file_system_arn],
            conditions={
                "StringEquals": {"elasticfilesystem:AccessPointArn": access_point.access_point_arn},
                "Bool": {"elasticfilesystem:AccessedViaMountTarget": "true"},
            },
        ))
        task = ecs.FargateTaskDefinition(
            self, "GatewayTask", cpu=1024, memory_limit_mib=4096, task_role=task_role,
            runtime_platform=ecs.RuntimePlatform(
                cpu_architecture=ecs.CpuArchitecture.ARM64, operating_system_family=ecs.OperatingSystemFamily.LINUX,
            ),
        )
        task.add_volume(
            name="state", efs_volume_configuration=ecs.EfsVolumeConfiguration(
                file_system_id=filesystem.file_system_id, transit_encryption="ENABLED",
                authorization_config=ecs.AuthorizationConfig(access_point_id=access_point.access_point_id, iam="ENABLED"),
            ),
        )
        log_group = logs.LogGroup(
            self, "GatewayLogs", retention=logs.RetentionDays.ONE_WEEK, removal_policy=RemovalPolicy.RETAIN
        )
        integration_secrets = self._integration_secrets(integration_secret_arns or {}, github_secret_arn)
        environment = {
            "AGRIPPA_RUNTIME": "aws-dev", "AGRIPPA_AGENT_PORT": str(port), "AGRIPPA_DATA_DIR": "/data",
        }
        if jira_story_points_field:
            environment["AGRIPPA_JIRA_STORY_POINTS_FIELD"] = jira_story_points_field
        if code_index_enabled:
            environment["AGRIPPA_CODE_INDEX_ENABLED"] = "1"
        if semantic_search_enabled:
            environment["AGRIPPA_SEMANTIC_SEARCH_ENABLED"] = "1"
        environment.update(
            AGRIPPA_MODEL_PROVIDER="bedrock", AGRIPPA_MODEL=bedrock_model, AWS_REGION=self.region,
            AGRIPPA_PUBLIC_ORIGIN=origin, AGRIPPA_ALB_ARN=load_balancer.load_balancer_arn,
            AGRIPPA_COGNITO_ISSUER=f"https://cognito-idp.{self.region}.{self.url_suffix}/{pool.user_pool_id}",
            AGRIPPA_COGNITO_CLIENT_ID=client.user_pool_client_id, AGRIPPA_COGNITO_DOMAIN=cognito_url,
        )
        if worker:
            environment.update(
                AGRIPPA_AGENTCORE_RUNTIME_ARN=worker.attr_agent_runtime_arn,
                AGRIPPA_AGENTCORE_REPOSITORY=coding_worker.name,
                AGRIPPA_AGENTCORE_REVISION=coding_worker.revision,
            )
        if worker and github_publish_base:
            environment["AGRIPPA_GITHUB_PUBLISH_BASE"] = github_publish_base
        if code_sense:
            environment.update(code_sense.environment())
        container = task.add_container(
            "Gateway", image=image, user="1000:1000", secrets=integration_secrets, environment=environment,
            logging=ecs.LogDrivers.aws_logs(log_group=log_group, stream_prefix="gateway"),
        )
        container.add_port_mappings(ecs.PortMapping(container_port=port))
        container.add_mount_points(ecs.MountPoint(source_volume="state", container_path="/data", read_only=False))

        service = ecs.FargateService(
            self, "GatewayService", cluster=cluster, task_definition=task, desired_count=1, assign_public_ip=True,
            vpc_subnets=public_subnets, security_groups=[task_security],
            # Only one gateway writer may mount the state during a replacement.
            min_healthy_percent=0, max_healthy_percent=100,
            circuit_breaker=ecs.DeploymentCircuitBreaker(rollback=True), health_check_grace_period=Duration.seconds(90),
        )
        service.node.add_dependency(filesystem.mount_targets_available)

        targets = elbv2.ApplicationTargetGroup(
            self, "GatewayTargets", vpc=vpc, port=port, target_type=elbv2.TargetType.IP,
            protocol=elbv2.ApplicationProtocol.HTTP,
            targets=[service.load_balancer_target(container_name=container.container_name, container_port=port)],
            health_check=elbv2.HealthCheck(path="/healthz", healthy_http_codes="200"),
            deregistration_delay=Duration.seconds(30),
        )

        def authenticated(on_unauthenticated_request, *, sign_in=False):
            return listener_actions.AuthenticateCognitoAction(
                user_pool=pool, user_pool_client=client, user_pool_domain=user_pool_domain, scope="openid email",
                session_cookie_name=SESSION_COOKIE, session_timeout=Duration.hours(1),
                on_unauthenticated_request=on_unauthenticated_request, next=elbv2.ListenerAction.forward([targets]),
                authentication_request_extra_params={"identity_provider": corporate_sign_in.provider} if sign_in and corporate_sign_in else None,
            )

        https = load_balancer.add_listener(
            "HTTPS", open=False, port=443, protocol=elbv2.ApplicationProtocol.HTTPS,
            certificates=[elbv2.ListenerCertificate.from_arn(certificate_arn)], ssl_policy=elbv2.SslPolicy.RECOMMENDED_TLS,
            default_action=authenticated(elbv2.UnauthenticatedAction.ALLOW),
        )
        https.add_action(
            "AuthenticatedApi", priority=10, conditions=[elbv2.ListenerCondition.path_patterns(["/api/*"])],
            action=authenticated(elbv2.UnauthenticatedAction.DENY),
        )
        https.add_action(
            "PublicLogin", priority=5, conditions=[elbv2.ListenerCondition.path_patterns(["/login", "/signed-out", "/assets/*"])],
            action=elbv2.ListenerAction.forward([targets]),
        )
        https.add_action(
            "SignIn", priority=6, conditions=[elbv2.ListenerCondition.path_patterns(["/auth/sign-in", "/oauth2/idpresponse"])],
            action=authenticated(elbv2.UnauthenticatedAction.AUTHENTICATE, sign_in=True),
        )
        load_balancer.add_listener(
            "RedirectHTTPS", port=80, protocol=elbv2.ApplicationProtocol.HTTP, open=False,
            default_action=elbv2.ListenerAction.redirect(protocol="HTTPS", port="443", permanent=True),
        )

        outputs = {
            "Url": origin, "LoadBalancerDns": load_balancer.load_balancer_dns_name, "UserPoolId": pool.user_pool_id,
            "ClusterName": cluster.cluster_name, "ServiceName": service.service_name, "LogGroupName": log_group.log_group_name,
            "FileSystemId": filesystem.file_system_id,
        }
        if worker:
            outputs["CodingRuntimeArn"] = worker.attr_agent_runtime_arn
        for name, value in outputs.items():
            CfnOutput(self, name, value=value)

    def _integration_secrets(self, secret_arns, github_secret_arn):
        secrets = {}
        for construct_id, env_name in (
            ("JamaSecret", "AGRIPPA_JAMA_SECRET_JSON"),
            ("AtlassianSecret", "ATLASSIAN_OAUTH_SECRET_JSON"),
            ("HostedMcpSecret", "AGRIPPA_HOSTED_MCP_SECRET_JSON"),
            ("WorkspaceRepositoriesSecret", "AGRIPPA_WORKSPACE_REPOSITORIES_JSON"),
            ("GreenfieldSecret", "AGRIPPA_GREENFIELD_SECRET_JSON"),
        ):
            arn = secret_arns.get(construct_id)
            if arn:
                secret = secretsmanager.Secret.from_secret_complete_arn(self, construct_id, arn)
                secrets[env_name] = ecs.Secret.from_secrets_manager(secret)
        if github_secret_arn:
            secret = secretsmanager.Secret.from_secret_complete_arn(self, "GitHubPublishingSecret", github_secret_arn)
            secrets["AGRIPPA_GITHUB_TOKEN"] = ecs.Secret.from_secrets_manager(secret, "token")
        return secrets

    def _add_coding_worker(self, worker, runtime_name, bedrock_access, gateway_role):
        def arns(service):
            return f"arn:{self.partition}:{service}:{self.region}:{self.account}:"

        log_group = arns("logs") + "log-group:/aws/bedrock-agentcore/runtimes/" + runtime_name + "-*"
        role = iam.Role(
            self, "CodingWorkerRole",
            assumed_by=iam.ServicePrincipal("bedrock-agentcore.amazonaws.com", conditions={
                "StringEquals": {"aws:SourceAccount": self.account},
                "ArnLike": {"aws:SourceArn": arns("bedrock-agentcore") + "*"},
            }),
            inline_policies={"Runtime": iam.PolicyDocument(statements=[
                bedrock_access.copy(),
                iam.PolicyStatement(actions=["ecr:GetAuthorizationToken"], resources=["*"]),
                iam.PolicyStatement(
                    actions=["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"],
                    resources=[arns("ecr") + "repository/" + worker.image_repository],
                ),
                iam.PolicyStatement(
                    actions=["logs:CreateLogGroup", "logs:DescribeLogStreams", "logs:PutResourcePolicy"],
                    resources=[log_group],
                ),
                iam.PolicyStatement(actions=["logs:DescribeLogGroups"], resources=[arns("logs") + "log-group:*"]),
                iam.PolicyStatement(actions=["logs:CreateLogStream", "logs:PutLogEvents"], resources=[log_group + ":log-stream:*"]),
                iam.PolicyStatement(
                    actions=["bedrock-agentcore:GetWorkloadAccessToken", "bedrock-agentcore:GetWorkloadAccessTokenForUserId"],
                    resources=[
                        arns("bedrock-agentcore") + "workload-identity-directory/default",
                        arns("bedrock-agentcore") + "workload-identity-directory/default/workload-identity/" + runtime_name + "-*",
                    ],
                ),
            ])},
        )
        runtime = agentcore.CfnRuntime(
            self, "CodingWorker", agent_runtime_name=runtime_name, platform_version="V2", role_arn=role.role_arn,
            agent_runtime_artifact=agentcore.CfnRuntime.AgentRuntimeArtifactProperty(
                container_configuration=agentcore.CfnRuntime.ContainerConfigurationProperty(container_uri=worker.image_uri)
            ),
            protocol_configuration="HTTP",
            network_configuration=agentcore.CfnRuntime.NetworkConfigurationProperty(network_mode="PUBLIC"),
            filesystem_configurations=[agentcore.CfnRuntime.FilesystemConfigurationProperty(
                session_storage=agentcore.CfnRuntime.SessionStorageConfigurationProperty(mount_path="/mnt/agrippa")
            )],
            lifecycle_configuration=agentcore.CfnRuntime.LifecycleConfigurationProperty(
                idle_runtime_session_timeout=120, max_lifetime=3600
            ),
        )
        gateway_role.add_to_policy(iam.PolicyStatement(
            actions=["bedrock-agentcore:InvokeAgentRuntime", "bedrock-agentcore:InvokeAgentRuntimeForUser", "bedrock-agentcore:StopRuntimeSession"],
            resources=[runtime.attr_agent_runtime_arn, runtime.attr_agent_runtime_arn + "/runtime-endpoint/DEFAULT"],
        ))
        return runtime
