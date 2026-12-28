import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import { AuthenticateCognitoAction } from 'aws-cdk-lib/aws-elasticloadbalancingv2-actions';
import { CfnRecordSet } from 'aws-cdk-lib/aws-route53';
import { CfnOutput } from 'aws-cdk-lib';
import { CfnRuntime } from 'aws-cdk-lib/aws-bedrockagentcore';

export const sessionCookie = 'AgrippaDevSession';

export class AgrippaDevStack extends Stack {
  constructor(scope, id, props) {
    super(scope, id, props);
    const { domain, certificateArn, cognitoPrefix, bedrockModel, bedrockResources, image, zoneId, allowedCidr = '0.0.0.0/0' } = props;
    const origin = 'https://' + domain;
    const port = 8781;
    const publicSubnets = { subnetType: ec2.SubnetType.PUBLIC };
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2, natGateways: 0,
      subnetConfiguration: [{ name: 'Edge', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 }],
    });
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });
    const edgeSecurity = new ec2.SecurityGroup(this, 'EdgeSecurity', { vpc });
    edgeSecurity.addIngressRule(ec2.Peer.ipv4(allowedCidr), ec2.Port.tcp(443), 'HTTPS for pilot users');
    edgeSecurity.addIngressRule(ec2.Peer.ipv4(allowedCidr), ec2.Port.tcp(80), 'Redirect to HTTPS');
    const taskSecurity = new ec2.SecurityGroup(this, 'TaskSecurity', { vpc });
    taskSecurity.addIngressRule(edgeSecurity, ec2.Port.tcp(port), 'Gateway traffic from the ALB');
    const storageSecurity = new ec2.SecurityGroup(this, 'StorageSecurity', { vpc });
    storageSecurity.addIngressRule(taskSecurity, ec2.Port.tcp(2049), 'NFS from the gateway only');

    const taskRole = new iam.Role(this, 'GatewayRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
      }),
    });
    const filesystem = new efs.FileSystem(this, 'State', {
      vpc, vpcSubnets: publicSubnets, securityGroup: storageSecurity, encrypted: true,
      enableAutomaticBackups: true, removalPolicy: RemovalPolicy.RETAIN,
      fileSystemPolicy: new iam.PolicyDocument({ statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
          actions: ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite', 'elasticfilesystem:ClientRootAccess'], resources: ['*'],
          conditions: { ArnNotEquals: { 'aws:PrincipalArn': taskRole.roleArn } },
        }),
        new iam.PolicyStatement({
          effect: iam.Effect.DENY, principals: [new iam.AnyPrincipal()],
          actions: ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite', 'elasticfilesystem:ClientRootAccess'], resources: ['*'],
          conditions: { Bool: { 'aws:SecureTransport': 'false' } },
        }),
      ] }),
    });
    const accessPoint = filesystem.addAccessPoint('GatewayAccess', {
      path: '/agrippa-dev',
      createAcl: { ownerGid: '1000', ownerUid: '1000', permissions: '700' },
      posixUser: { gid: '1000', uid: '1000' },
    });

    const pool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: false, signInAliases: { email: true },
      deletionProtection: true, removalPolicy: RemovalPolicy.RETAIN,
    });
    const client = pool.addClient('LoadBalancerClient', {
      generateSecret: true, preventUserExistenceErrors: true,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL],
        callbackUrls: [origin + '/oauth2/idpresponse'], logoutUrls: [origin + '/signed-out'],
      },
    });
    const userPoolDomain = pool.addDomain('SignInDomain', { cognitoDomain: { domainPrefix: cognitoPrefix } });

    const loadBalancer = new elbv2.ApplicationLoadBalancer(this, 'LoadBalancer', {
      vpc, vpcSubnets: publicSubnets, internetFacing: true, securityGroup: edgeSecurity,
      idleTimeout: Duration.seconds(180), dropInvalidHeaderFields: true,
    });
    if (zoneId) {
      new CfnRecordSet(this, 'Hostname', { hostedZoneId: zoneId, name: domain, type: 'A', aliasTarget: {
        dnsName: loadBalancer.loadBalancerDnsName, hostedZoneId: loadBalancer.loadBalancerCanonicalHostedZoneId,
      } });
    }

    const bedrockAccess = new iam.PolicyStatement({
      actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
      resources: [...new Set([...bedrockResources, `arn:${this.partition}:bedrock:${this.region}:${this.account}:project/default`])],
    });
    taskRole.addToPolicy(bedrockAccess);
    if (props.semanticSearchEnabled) taskRole.addToPolicy(new iam.PolicyStatement({
      actions: ['bedrock:InvokeModel'],
      resources: [`arn:${this.partition}:bedrock:${this.region}::foundation-model/amazon.titan-embed-text-v2:0`],
    }));
    const worker = props.codingWorker && this.addCodingWorker(props.codingWorker, bedrockAccess, taskRole);
    const codeSense = props.codeSense;
    if (codeSense) {
      taskRole.addToPolicy(new iam.PolicyStatement({
        actions: ['execute-api:Invoke'],
        resources: [codeSense.apiStageArn + '/GET/svc/repos',
          ...(!codeSense.lambdaArn ? [codeSense.apiStageArn + '/POST/svc/stateless/chat'] : [])],
      }));
      taskRole.addToPolicy(new iam.PolicyStatement({ actions: ['secretsmanager:GetSecretValue'], resources: [codeSense.keyArn] }));
      if (codeSense.lambdaArn) {
        taskRole.addToPolicy(new iam.PolicyStatement({ actions: ['lambda:InvokeFunction'], resources: [codeSense.lambdaArn] }));
      }
    }
    taskRole.addToPolicy(new iam.PolicyStatement({
      actions: ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite'],
      resources: [filesystem.fileSystemArn],
      conditions: { StringEquals: { 'elasticfilesystem:AccessPointArn': accessPoint.accessPointArn }, Bool: { 'elasticfilesystem:AccessedViaMountTarget': 'true' } },
    }));
    const task = new ecs.FargateTaskDefinition(this, 'GatewayTask', {
      cpu: 1024, memoryLimitMiB: 4096, taskRole,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
    });
    task.addVolume({
      name: 'state', efsVolumeConfiguration: {
        fileSystemId: filesystem.fileSystemId, transitEncryption: 'ENABLED',
        authorizationConfig: { accessPointId: accessPoint.accessPointId, iam: 'ENABLED' },
      },
    });
    const logGroup = new logs.LogGroup(this, 'GatewayLogs', { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: RemovalPolicy.RETAIN });
    const integrationSecrets = {};
    for (const [id, name, arn] of [
      ['JamaSecret', 'AGRIPPA_JAMA_SECRET_JSON', props.jamaSecretArn],
      ['AtlassianSecret', 'ATLASSIAN_OAUTH_SECRET_JSON', props.atlassianSecretArn],
      ['HostedMcpSecret', 'AGRIPPA_HOSTED_MCP_SECRET_JSON', props.hostedMcpSecretArn],
      ['WorkspaceRepositoriesSecret', 'AGRIPPA_WORKSPACE_REPOSITORIES_JSON', props.workspaceRepositoriesSecretArn],
      ['GreenfieldSecret', 'AGRIPPA_GREENFIELD_SECRET_JSON', props.greenfieldSecretArn],
    ]) {
      if (arn) integrationSecrets[name] = ecs.Secret.fromSecretsManager(
        secretsmanager.Secret.fromSecretCompleteArn(this, id, arn),
      );
    }
    if (worker && props.githubSecretArn) {
      const secret = secretsmanager.Secret.fromSecretCompleteArn(this, 'GitHubPublishingSecret', props.githubSecretArn);
      integrationSecrets.AGRIPPA_GITHUB_TOKEN = ecs.Secret.fromSecretsManager(secret, 'token');
    }
    const container = task.addContainer('Gateway', {
      image, user: '1000:1000', secrets: integrationSecrets,
      logging: ecs.LogDrivers.awsLogs({ logGroup, streamPrefix: 'gateway' }),
      environment: {
        AGRIPPA_RUNTIME: 'aws-dev', AGRIPPA_AGENT_PORT: String(port), AGRIPPA_DATA_DIR: '/data',
        ...(props.jiraStoryPointsField && { AGRIPPA_JIRA_STORY_POINTS_FIELD: props.jiraStoryPointsField }),
        ...(props.codeIndexEnabled && { AGRIPPA_CODE_INDEX_ENABLED: '1' }),
        ...(props.semanticSearchEnabled && { AGRIPPA_SEMANTIC_SEARCH_ENABLED: '1' }),
        AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL: bedrockModel, AWS_REGION: this.region,
        AGRIPPA_PUBLIC_ORIGIN: origin, AGRIPPA_ALB_ARN: loadBalancer.loadBalancerArn,
        AGRIPPA_COGNITO_ISSUER: pool.userPoolProviderUrl,
        AGRIPPA_COGNITO_CLIENT_ID: client.userPoolClientId, AGRIPPA_COGNITO_DOMAIN: userPoolDomain.baseUrl(),
        ...(worker && {
          AGRIPPA_AGENTCORE_RUNTIME_ARN: worker.attrAgentRuntimeArn,
          AGRIPPA_AGENTCORE_REPOSITORY: props.codingWorker.name,
          AGRIPPA_AGENTCORE_REVISION: props.codingWorker.revision,
        }),
        ...(worker && props.githubPublishBase && { AGRIPPA_GITHUB_PUBLISH_BASE: props.githubPublishBase }),
        ...(codeSense && {
          CODESENSE_ENABLED: 'true', CODESENSE_API_URL: codeSense.apiUrl, CODESENSE_REGION: codeSense.apiRegion,
          CODESENSE_SECRET_NAME: codeSense.keyArn, CODESENSE_SECRET_REGION: codeSense.keyRegion,
          CODESENSE_REPO_NAME: codeSense.index,
          AGRIPPA_CODESENSE_REPOSITORY: codeSense.repository,
          AGRIPPA_CODESENSE_ALLOWED_SUBJECTS: codeSense.subjects.join(','),
          ...(codeSense.lambdaArn && { CODESENSE_LAMBDA_NAME: codeSense.lambdaArn }),
        }),
      },
    });
    container.addPortMappings({ containerPort: port });
    container.addMountPoints({ sourceVolume: 'state', containerPath: '/data', readOnly: false });

    const service = new ecs.FargateService(this, 'GatewayService', {
      cluster, taskDefinition: task, desiredCount: 1, assignPublicIp: true,
      vpcSubnets: publicSubnets, securityGroups: [taskSecurity],
      // Only one gateway writer may mount the state during a replacement.
      minHealthyPercent: 0, maxHealthyPercent: 100,
      circuitBreaker: { rollback: true }, healthCheckGracePeriod: Duration.seconds(90),
    });
    service.node.addDependency(filesystem.mountTargetsAvailable);

    const targets = new elbv2.ApplicationTargetGroup(this, 'GatewayTargets', {
      vpc, port, targetType: elbv2.TargetType.IP,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [service.loadBalancerTarget({ containerName: container.containerName, containerPort: port })],
      healthCheck: { path: '/healthz', healthyHttpCodes: '200' }, deregistrationDelay: Duration.seconds(30),
    });
    const authenticated = onUnauthenticatedRequest => new AuthenticateCognitoAction({
      userPool: pool, userPoolClient: client, userPoolDomain, scope: 'openid email',
      sessionCookieName: sessionCookie, sessionTimeout: Duration.hours(1), onUnauthenticatedRequest,
      next: elbv2.ListenerAction.forward([targets]),
    });
    const https = loadBalancer.addListener('HTTPS', {
      open: false, port: 443, protocol: elbv2.ApplicationProtocol.HTTPS,
      certificates: [elbv2.ListenerCertificate.fromArn(certificateArn)], sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
      defaultAction: authenticated(elbv2.UnauthenticatedAction.AUTHENTICATE),
    });
    https.addAction('AuthenticatedApi', {
      priority: 10, conditions: [elbv2.ListenerCondition.pathPatterns(['/api/*'])],
      action: authenticated(elbv2.UnauthenticatedAction.DENY),
    });
    https.addAction('SignedOut', {
      priority: 5, conditions: [elbv2.ListenerCondition.pathPatterns(['/signed-out'])],
      action: elbv2.ListenerAction.fixedResponse(200, {
        contentType: 'text/html', messageBody: '<!doctype html><meta charset="utf-8"><title>Agrippa</title><p>Signed out of Agrippa.</p><p><a href="/">Sign in</a></p>',
      }),
    });
    loadBalancer.addListener('RedirectHTTPS', {
      port: 80, protocol: elbv2.ApplicationProtocol.HTTP, open: false,
      defaultAction: elbv2.ListenerAction.redirect({ protocol: 'HTTPS', port: '443', permanent: true }),
    });

    const outputs = {
      Url: origin, LoadBalancerDns: loadBalancer.loadBalancerDnsName, UserPoolId: pool.userPoolId,
      ClusterName: cluster.clusterName, ServiceName: service.serviceName, LogGroupName: logGroup.logGroupName,
      FileSystemId: filesystem.fileSystemId,
      ...(worker && { CodingRuntimeArn: worker.attrAgentRuntimeArn }),
    };
    for (const [key, value] of Object.entries(outputs)) new CfnOutput(this, key, { value });
  }

  addCodingWorker({ imageUri, imageRepository }, bedrockAccess, gatewayRole) {
    const arns = service => `arn:${this.partition}:${service}:${this.region}:${this.account}:`;
    const runtimeName = 'agrippa_dev_coding';
    const logGroup = arns('logs') + 'log-group:/aws/bedrock-agentcore/runtimes/' + runtimeName + '-*';
    const role = new iam.Role(this, 'CodingWorkerRole', {
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': this.account }, ArnLike: { 'aws:SourceArn': arns('bedrock-agentcore') + '*' } },
      }),
      inlinePolicies: { Runtime: new iam.PolicyDocument({ statements: [
        bedrockAccess.copy(),
        new iam.PolicyStatement({ actions: ['ecr:GetAuthorizationToken'], resources: ['*'] }),
        new iam.PolicyStatement({ actions: ['ecr:BatchGetImage', 'ecr:GetDownloadUrlForLayer'], resources: [arns('ecr') + 'repository/' + imageRepository] }),
        new iam.PolicyStatement({ actions: ['logs:CreateLogGroup', 'logs:DescribeLogStreams', 'logs:PutResourcePolicy'], resources: [logGroup] }),
        new iam.PolicyStatement({ actions: ['logs:DescribeLogGroups'], resources: [arns('logs') + 'log-group:*'] }),
        new iam.PolicyStatement({ actions: ['logs:CreateLogStream', 'logs:PutLogEvents'], resources: [logGroup + ':log-stream:*'] }),
        new iam.PolicyStatement({
          actions: ['bedrock-agentcore:GetWorkloadAccessToken', 'bedrock-agentcore:GetWorkloadAccessTokenForUserId'],
          resources: ['workload-identity-directory/default', 'workload-identity-directory/default/workload-identity/' + runtimeName + '-*'].map(path => arns('bedrock-agentcore') + path),
        }),
      ] }) },
    });
    const runtime = new CfnRuntime(this, 'CodingWorker', {
      agentRuntimeName: runtimeName, platformVersion: 'V2', roleArn: role.roleArn,
      agentRuntimeArtifact: { containerConfiguration: { containerUri: imageUri } },
      protocolConfiguration: 'HTTP', networkConfiguration: { networkMode: 'PUBLIC' },
      filesystemConfigurations: [{ sessionStorage: { mountPath: '/mnt/agrippa' } }],
      lifecycleConfiguration: { idleRuntimeSessionTimeout: 120, maxLifetime: 3600 },
    });
    gatewayRole.addToPolicy(new iam.PolicyStatement({
      actions: ['bedrock-agentcore:InvokeAgentRuntime', 'bedrock-agentcore:InvokeAgentRuntimeForUser', 'bedrock-agentcore:StopRuntimeSession'],
      resources: [runtime.attrAgentRuntimeArn, runtime.attrAgentRuntimeArn + '/runtime-endpoint/DEFAULT'],
    }));
    return runtime;
  }
}
