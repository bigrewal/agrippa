import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { ContainerImage } from 'aws-cdk-lib/aws-ecs';
import { AgrippaDevStack, sessionCookie } from './dev-stack.mjs';

const account = '123456789012';
const region = 'us-east-1';
const configuredModel = 'global.xai.grok-4.7';
const model = `arn:aws:bedrock:${region}:${account}:inference-profile/${configuredModel}`;
const certificateArn = `arn:aws:acm:${region}:${account}:certificate/01234567-0123-0123-0123-0123456789ab`;
const app = new App();
const stack = new AgrippaDevStack(app, 'DevFixture', {
  env: { account, region }, domain: 'agrippa.example.com', certificateArn,
  cognitoPrefix: 'agrippa-fixture', bedrockModel: configuredModel, bedrockResources: [model],
  image: ContainerImage.fromRegistry('example.invalid/agrippa:fixture'), zoneId: 'Z123EXAMPLE',
});
const template = Template.fromStack(stack);
const resources = type => Object.values(template.findResources(type));

test('enables AgentCore session storage and grants the gateway access to the coding runtime', () => {
  const imageUri = `${account}.dkr.ecr.${region}.amazonaws.com/agrippa-codex-worker:fixture`;
  const githubSecretArn = `arn:aws:secretsmanager:${region}:${account}:secret:agrippa-dev/github-AbCd12`;
  const hostedMcpSecretArn = `arn:aws:secretsmanager:${region}:${account}:secret:agrippa-dev/mcp-AbCd12`;
  const workspaceRepositoriesSecretArn = `arn:aws:secretsmanager:${region}:${account}:secret:agrippa-dev/repository-grants-AbCd12`;
  const greenfieldSecretArn = `arn:aws:secretsmanager:${region}:${account}:secret:agrippa-dev/greenfield-AbCd12`;
  const codeSense = {
    apiUrl: 'https://codesense.example.com/pilot', apiStageArn: 'arn:aws:execute-api:eu-west-2:112233445566:codesense/pilot',
    apiRegion: 'eu-west-2', keyArn: `arn:aws:secretsmanager:${region}:${account}:secret:agrippa-dev/codesense-AbCd12`, keyRegion: region,
    repository: 'team/pilot', index: 'pilot-index', subjects: ['fixture-user'],
  };
  const enabled = Template.fromStack(new AgrippaDevStack(new App(), 'WorkerFixture', {
    env: { account, region }, domain: 'agrippa.example.com', certificateArn,
    cognitoPrefix: 'agrippa-fixture', bedrockModel: configuredModel, bedrockResources: [model],
    image: ContainerImage.fromRegistry('example.invalid/agrippa:fixture'),
    codingWorker: { imageUri, imageRepository: 'agrippa-codex-worker', name: 'team/pilot', revision: 'a'.repeat(40) },
    githubSecretArn, githubPublishBase: 'main', codeSense, hostedMcpSecretArn, workspaceRepositoriesSecretArn, greenfieldSecretArn,
    jiraStoryPointsField: 'customfield_10016', codeIndexEnabled: true, semanticSearchEnabled: true,
  }));
  enabled.hasResourceProperties('AWS::BedrockAgentCore::Runtime', {
    PlatformVersion: 'V2', ProtocolConfiguration: 'HTTP',
    AgentRuntimeArtifact: { ContainerConfiguration: { ContainerUri: imageUri } },
    FilesystemConfigurations: [{ SessionStorage: { MountPath: '/mnt/agrippa' } }],
  });
  enabled.hasResourceProperties('AWS::ECS::TaskDefinition', { ContainerDefinitions: Match.arrayWith([Match.objectLike({
    Environment: Match.arrayWith([
      { Name: 'AGRIPPA_JIRA_STORY_POINTS_FIELD', Value: 'customfield_10016' },
      { Name: 'AGRIPPA_CODE_INDEX_ENABLED', Value: '1' },
      { Name: 'AGRIPPA_SEMANTIC_SEARCH_ENABLED', Value: '1' },
      { Name: 'AGRIPPA_AGENTCORE_RUNTIME_ARN', Value: Match.anyValue() },
      { Name: 'AGRIPPA_AGENTCORE_REPOSITORY', Value: 'team/pilot' },
      { Name: 'AGRIPPA_GITHUB_PUBLISH_BASE', Value: 'main' },
      { Name: 'CODESENSE_ENABLED', Value: 'true' },
      { Name: 'CODESENSE_SECRET_NAME', Value: codeSense.keyArn },
      { Name: 'CODESENSE_REPO_NAME', Value: codeSense.index },
      { Name: 'AGRIPPA_CODESENSE_REPOSITORY', Value: codeSense.repository },
      { Name: 'AGRIPPA_CODESENSE_ALLOWED_SUBJECTS', Value: 'fixture-user' },
    ]),
    Secrets: Match.arrayWith([
      { Name: 'AGRIPPA_HOSTED_MCP_SECRET_JSON', ValueFrom: hostedMcpSecretArn },
      { Name: 'AGRIPPA_WORKSPACE_REPOSITORIES_JSON', ValueFrom: workspaceRepositoriesSecretArn },
      { Name: 'AGRIPPA_GREENFIELD_SECRET_JSON', ValueFrom: greenfieldSecretArn },
      { Name: 'AGRIPPA_GITHUB_TOKEN', ValueFrom: githubSecretArn + ':token::' },
    ]),
  })]) });
  for (const worker of Object.values(enabled.findResources('AWS::BedrockAgentCore::Runtime'))) {
    assert(!JSON.stringify(worker).includes('GITHUB'));
    assert(!JSON.stringify(worker).includes('CODESENSE'));
    assert(!JSON.stringify(worker).includes('AGRIPPA_HOSTED_MCP'));
    assert(!JSON.stringify(worker).includes('AGRIPPA_WORKSPACE_REPOSITORIES_JSON'));
    assert(!JSON.stringify(worker).includes('AGRIPPA_GREENFIELD'));
  }
  const roles = Object.keys(enabled.findResources('AWS::IAM::Role'));
  const gatewayRole = roles.find(key => key.startsWith('GatewayRole'));
  enabled.hasResourceProperties('AWS::IAM::Policy', {
    Roles: [{ Ref: gatewayRole }],
    PolicyDocument: { Statement: Match.arrayWith([
      { Action: 'bedrock:InvokeModel', Effect: 'Allow', Resource: {
        'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:bedrock:${region}::foundation-model/amazon.titan-embed-text-v2:0`]],
      } },
      { Action: 'execute-api:Invoke', Effect: 'Allow', Resource: [codeSense.apiStageArn + '/GET/svc/repos', codeSense.apiStageArn + '/POST/svc/stateless/chat'] },
      { Action: 'secretsmanager:GetSecretValue', Effect: 'Allow', Resource: codeSense.keyArn },
    ]) },
  });
  enabled.resourceCountIs('AWS::ECS::TaskDefinition', 1);
});

test('HTTPS authenticates the app and API with invite-only Cognito', () => {
  template.hasResourceProperties('AWS::Cognito::UserPool', { AdminCreateUserConfig: { AllowAdminCreateUserOnly: true } });
  template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
    GenerateSecret: true, AllowedOAuthFlows: ['code'],
    CallbackURLs: ['https://agrippa.example.com/oauth2/idpresponse'], LogoutURLs: ['https://agrippa.example.com/signed-out'],
  });
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
    Port: 443, Certificates: [{ CertificateArn: certificateArn }],
    DefaultActions: Match.arrayWith([Match.objectLike({
      Type: 'authenticate-cognito', AuthenticateCognitoConfig: { OnUnauthenticatedRequest: 'authenticate', SessionCookieName: sessionCookie },
    })]),
  });
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::ListenerRule', {
    Conditions: [{ Field: 'path-pattern', PathPatternConfig: { Values: ['/api/*'] } }],
    Actions: Match.arrayWith([Match.objectLike({
      Type: 'authenticate-cognito', AuthenticateCognitoConfig: { OnUnauthenticatedRequest: 'deny', SessionCookieName: sessionCookie },
    })]),
  });
  template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', { HealthCheckPath: '/healthz', TargetType: 'ip' });
  template.hasResourceProperties('AWS::Route53::RecordSet', { HostedZoneId: 'Z123EXAMPLE', Type: 'A' });
  const gatewayIngress = resources('AWS::EC2::SecurityGroupIngress').filter(item => item.Properties.FromPort === 8781);
  assert.equal(gatewayIngress.length, 1);
  assert(gatewayIngress[0].Properties.SourceSecurityGroupId);
  assert.equal(gatewayIngress[0].Properties.CidrIp, undefined);
});

test('uses one non-root gateway task with encrypted, retained persistent state', () => {
  template.hasResourceProperties('AWS::ECS::Service', {
    DesiredCount: 1, LaunchType: 'FARGATE', DeploymentConfiguration: {
      MinimumHealthyPercent: 0, MaximumPercent: 100, DeploymentCircuitBreaker: { Enable: true, Rollback: true },
    },
  });
  template.hasResourceProperties('AWS::ECS::TaskDefinition', {
    RuntimePlatform: { CpuArchitecture: 'ARM64', OperatingSystemFamily: 'LINUX' },
    ContainerDefinitions: Match.arrayWith([Match.objectLike({
      User: '1000:1000', MountPoints: [{ ContainerPath: '/data', ReadOnly: false, SourceVolume: 'state' }],
      Environment: Match.arrayWith([
        { Name: 'AGRIPPA_RUNTIME', Value: 'aws-dev' }, { Name: 'AGRIPPA_MODEL_PROVIDER', Value: 'bedrock' },
        { Name: 'AGRIPPA_MODEL', Value: configuredModel },
      ]),
    })]),
    Volumes: [{ Name: 'state', EFSVolumeConfiguration: {
      FilesystemId: Match.anyValue(), AuthorizationConfig: { AccessPointId: Match.anyValue(), IAM: 'ENABLED' }, TransitEncryption: 'ENABLED',
    } }],
  });
  const [filesystem] = resources('AWS::EFS::FileSystem');
  assert.equal(filesystem.Properties.Encrypted, true);
  assert.equal(filesystem.DeletionPolicy, 'Retain');
  const fsStatements = filesystem.Properties.FileSystemPolicy.Statement;
  assert(fsStatements.every(statement => statement.Effect === 'Deny'));
  assert(fsStatements.some(statement => statement.Condition.Bool?.['aws:SecureTransport'] === 'false'));
  assert(fsStatements.some(statement => statement.Condition.ArnNotEquals?.['aws:PrincipalArn']));
});

test('task role is restricted to model invocation and the EFS access point', () => {
  const policy = resources('AWS::IAM::Policy').find(resource => resource.Properties.PolicyDocument.Statement.some(
    statement => statement.Action.includes('bedrock:InvokeModel'),
  ));
  const statements = policy.Properties.PolicyDocument.Statement;
  assert.equal(statements.length, 2);
  assert.deepEqual(statements[0].Action, ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream']);
  assert(statements[0].Resource.includes(model));
  assert(!statements[0].Resource.includes('*'));
  assert.deepEqual(statements[1].Action, ['elasticfilesystem:ClientMount', 'elasticfilesystem:ClientWrite']);
  assert(statements[1].Condition.StringEquals['elasticfilesystem:AccessPointArn']);
});
