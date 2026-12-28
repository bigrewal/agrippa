import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { App, IgnoreMode } from 'aws-cdk-lib';
import { ContainerImage } from 'aws-cdk-lib/aws-ecs';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import { AgrippaDevStack } from './dev-stack.mjs';

const app = new App();
const context = name => app.node.tryGetContext(name);
const required = name => {
  const value = context(name);
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Set CDK context -c ${name}=...`);
  return value.trim();
};
const domain = required('domain').toLowerCase();
const certificateArn = required('certificateArn');
const cognitoPrefix = required('cognitoPrefix');
const bedrockModel = required('bedrockModel');
const bedrockResources = required('bedrockResources').split(',').map(value => value.trim());
const account = process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.CDK_DEFAULT_REGION;
if (!account || !region) throw new Error('Set the AWS account and region with the CDK CLI or AWS profile.');
if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(domain)) throw new Error('Set a fully qualified HTTPS hostname.');
if (!/^arn:aws:acm:[a-z0-9-]+:\d{12}:certificate\/[a-f0-9-]+$/.test(certificateArn) ||
    !certificateArn.startsWith(`arn:aws:acm:${region}:${account}:`)) throw new Error('Use an issued ACM certificate in the deployment account and region.');
if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(cognitoPrefix) || !bedrockResources.every(arn =>
  /^arn:aws:bedrock:[a-z0-9-]+:\d{0,12}:(?:foundation-model|inference-profile|application-inference-profile)\/[A-Za-z0-9._:-]+$/.test(arn))) {
  throw new Error('Use a Cognito domain prefix and exact Bedrock model or inference-profile ARNs.');
}
function secretArn(name) {
  const arn = context(name);
  if (arn === undefined) return undefined;
  if (typeof arn !== 'string' || !arn.startsWith(`arn:aws:secretsmanager:${region}:${account}:secret:`) ||
      !/^[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/.test(arn.split(':').at(-1))) {
    throw new Error(`Set ${name} to a complete Secrets Manager ARN from the deployment account and region.`);
  }
  return arn;
}
const root = fileURLToPath(new URL('../', import.meta.url));
const binary = new URL('./.build/codex', import.meta.url);
if (!existsSync(binary)) throw new Error('Build the Linux ARM64 binary with infrastructure/bin/build-codex.sh first.');
const image = ContainerImage.fromAsset(root, {
  file: 'infrastructure/Dockerfile', platform: Platform.LINUX_ARM64, ignoreMode: IgnoreMode.DOCKER,
  exclude: ['infrastructure/.build/worker-repository.tar.gz', 'infrastructure/.build/worker-repository-revision'],
});
let codingWorker;
if (context('workerImageUri') !== undefined) {
  const imageUri = required('workerImageUri');
  const registry = `${account}.dkr.ecr.${region}.amazonaws.com/`;
  const imageRepository = imageUri.slice(registry.length).match(/^([a-z0-9]+(?:[._/-][a-z0-9]+)*):[A-Za-z0-9_.-]+$/)?.[1];
  const name = required('workerRepository');
  const revision = required('workerRevision');
  if (!imageUri.startsWith(registry) || !imageRepository || !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)?$/.test(name) || !/^[a-f0-9]{40,64}$/.test(revision)) {
    throw new Error('Use a tagged worker image in this account and region, a repository name and a full Git commit SHA.');
  }
  codingWorker = { imageUri, imageRepository, name, revision };
}
const githubSecretArn = secretArn('githubSecretArn');
const githubPublishBase = context('githubPublishBase') === undefined ? undefined : required('githubPublishBase');
const workspaceRepositoriesSecretArn = secretArn('workspaceRepositoriesSecretArn');
const greenfieldSecretArn = secretArn('greenfieldSecretArn');
const semanticSearchEnabled = context('semanticSearchEnabled') === '1';
if (greenfieldSecretArn && (!codingWorker || !githubSecretArn)) throw new Error('Project provisioning requires an AgentCore worker, a standard workspace GitHub token and a separate provisioning secret.');
const codeIndexEnabled = context('codeIndexEnabled') === '1';
if (codeIndexEnabled && (!codingWorker || !githubSecretArn || (!workspaceRepositoriesSecretArn && !codingWorker.name.includes('/')))) {
  throw new Error('Code indexing requires an AgentCore worker, a GitHub token secret, and an approved GitHub repository.');
}
const jiraStoryPointsField = context('jiraStoryPointsField') === undefined ? undefined : required('jiraStoryPointsField');
if (jiraStoryPointsField && !/^customfield_\d{1,9}$/.test(jiraStoryPointsField)) {
  throw new Error('Use the Jira custom field ID for story points, such as customfield_10016.');
}
if ((githubPublishBase && (!githubSecretArn || !codingWorker?.name.includes('/'))) ||
    (githubSecretArn && (!codingWorker || (!githubPublishBase && !workspaceRepositoriesSecretArn && !codeIndexEnabled && !greenfieldSecretArn)))) {
  throw new Error('Hosted PR publishing requires an AgentCore worker with an owner/repository name, a GitHub secret ARN, and a base branch.');
}
if (workspaceRepositoriesSecretArn && (!codingWorker || !githubSecretArn)) {
  throw new Error('Additional workspace repositories require an AgentCore worker and a GitHub token secret ARN.');
}
let codeSense;
if (['codeSenseApiUrl', 'codeSenseApiStageArn', 'codeSenseSecretArn', 'codeSenseLambdaArn', 'codeSenseIndex', 'codeSenseRepository', 'codeSenseSubjects'].some(name => context(name) !== undefined)) {
  const api = new URL(required('codeSenseApiUrl'));
  const apiStageArn = required('codeSenseApiStageArn');
  const apiRegion = apiStageArn.match(/^arn:aws:execute-api:([a-z0-9-]+):\d{12}:[a-z0-9]+\/[\w-]+$/)?.[1];
  const keyArn = required('codeSenseSecretArn');
  const keyRegion = keyArn.match(/^arn:aws:secretsmanager:([a-z0-9-]+):\d{12}:secret:[A-Za-z0-9/_+=.@-]+-[A-Za-z0-9]{6}$/)?.[1];
  const lambdaArn = context('codeSenseLambdaArn') === undefined ? undefined : required('codeSenseLambdaArn');
  const repository = required('codeSenseRepository').toLowerCase();
  const index = required('codeSenseIndex');
  const subjects = required('codeSenseSubjects').split(',').map(value => value.trim());
  if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash || !apiRegion || !keyRegion ||
      (lambdaArn && (!/^arn:aws:lambda:[a-z0-9-]+:\d{12}:function:[\w-]+(?::[\w-]+)?$/.test(lambdaArn) || lambdaArn.split(':')[3] !== apiRegion))) {
    throw new Error('Configure CodeSense with an HTTPS endpoint, its execute-api stage ARN, a complete API-key secret ARN, and an optional Lambda ARN in the API region.');
  }
  if (!codingWorker || !/^[\w.-]+\/[\w.-]+$/.test(repository) || repository !== codingWorker.name.toLowerCase() ||
      !/^[\w.-]+(?:\/[\w.-]+)?$/.test(index) || index.length > 200 ||
      subjects.length > 200 || subjects.some(value => !/^[A-Za-z0-9_-]{1,128}$/.test(value))) {
    throw new Error('Map the CodeSense index to the configured AgentCore repository and list the Cognito subjects allowed to use it.');
  }
  codeSense = { apiUrl: api.href, apiStageArn, apiRegion, keyArn, keyRegion, lambdaArn, repository, index, subjects };
}
new AgrippaDevStack(app, 'AgrippaDev', {
  env: { account, region }, domain, certificateArn, cognitoPrefix, bedrockModel, bedrockResources,
  jamaSecretArn: secretArn('jamaSecretArn'), atlassianSecretArn: secretArn('atlassianSecretArn'),
  hostedMcpSecretArn: secretArn('hostedMcpSecretArn'), workspaceRepositoriesSecretArn, jiraStoryPointsField, codeIndexEnabled, greenfieldSecretArn, semanticSearchEnabled,
  zoneId: context('zoneId'), allowedCidr: context('allowedCidr'), image, codingWorker, githubSecretArn, githubPublishBase, codeSense,
});
