import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-mcp-test-'));
const repository = join(root, 'repo');
await mkdir(join(repository, '.agents', 'skills', 'fixture-skill'), { recursive: true });
await writeFile(join(repository, '.agents', 'skills', 'fixture-skill', 'SKILL.md'), '---\nname: fixture-skill\ndescription: A fixture skill for testing.\n---\n\nUse this skill for the fixture.\n');
const git = (...args) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
git('init', '-q'); git('add', '.');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture');
const config = join(root, 'mcp.toml');
await writeFile(config, `[mcp_servers.fixture]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(resolve('server/test/fixture-mcp.mjs'))}]\n`);
const fixture = createBedrockFixture().listen(0, '127.0.0.1');
await once(fixture, 'listening');
let declarations;
fixture.on('fixtureToolDeclarations', tools => { declarations ??= tools; });
const gateway = spawn(process.execPath, ['server/local.mjs'], { env: { ...process.env,
  AGRIPPA_REPO_DIR: repository, AGRIPPA_DATA_DIR: join(root, 'data'), AGRIPPA_AGENT_PORT: '0', AGRIPPA_MCP_CONFIG: config,
  AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
  AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${fixture.address().port}/openai/v1`,
  AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture', AWS_SECRET_ACCESS_KEY: 'fixture', AWS_SESSION_TOKEN: '', AWS_BEARER_TOKEN_BEDROCK: '',
}, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
gateway.stderr.on('data', chunk => { logs += chunk; });
try {
  const [startup] = await once(gateway.stdout, 'data');
  const origin = startup.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, startup.toString());
  const sessionId = randomUUID();
  const response = await fetch(`${origin}/api/agent/sessions/${sessionId}/turns`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ requestId: randomUUID(), prompt: 'Use the MCP fixture', modelId: 'amazon-bedrock-runtime:global.xai.grok-4.7', mode: 'code', repositoryPath: repository }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  const events = (await response.text()).trim().split('\n').map(JSON.parse);
  assert.equal(events.at(-1).status, 'completed', JSON.stringify(events));
  assert(events.some(event => event.type === 'tool' && event.tool === 'MCP' && event.detail.includes('lookup') && event.status === 'completed'), JSON.stringify({ events, declarations }));
  const status = await fetch(`${origin}/api/agent/sessions/${sessionId}/capabilities`, { signal: AbortSignal.timeout(15000) });
  assert.equal(status.status, 200, await status.clone().text());
  const capabilities = await status.json();
  assert(capabilities.mcpServers.some(server => server.name === 'fixture' && server.tools.some(tool => tool.includes('lookup'))), JSON.stringify(capabilities));
  assert(capabilities.skills.some(skill => skill.name === 'fixture-skill'), JSON.stringify(capabilities));
  console.log('Passed: native MCP call and activity, MCP discovery and repository skill discovery.');
} catch (error) {
  console.error(logs.slice(-12000));
  throw error;
} finally {
  gateway.kill(); await once(gateway, 'close');
  fixture.closeAllConnections(); fixture.close();
  await rm(root, { recursive: true, force: true });
}
