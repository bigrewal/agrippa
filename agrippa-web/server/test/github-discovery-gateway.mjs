import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root=await mkdtemp(join(tmpdir(),'agrippa-github-discovery-'));
const config=join(root,'mcp.toml');
await writeFile(config,'[mcp_servers.github_fixture]\nurl = "https://api.githubcopilot.com/mcp/"\n');
const gateway=spawn(process.execPath,['server/local.mjs'],{env:{...process.env,AGRIPPA_CODEX_BIN:resolve('server/test/interactive-codex.mjs'),AGRIPPA_AGENT_PORT:'0',AGRIPPA_MODEL_PROVIDER:'xai',AGRIPPA_MODEL:'grok-4.7',XAI_API_KEY:'fixture',AGRIPPA_DATA_DIR:root,AGRIPPA_MCP_CONFIG:config,AGRIPPA_GITHUB_TEST:'1'},stdio:['ignore','pipe','inherit']});
try {
  const [start]=await once(gateway.stdout,'data'); const origin=start.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; assert(origin);
  const discover=data=>fetch(`${origin}/api/agent/github/discover`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(10000)});
  const repos=await discover({kind:'repositories'}); assert.equal(repos.status,200); const list=await repos.json();
  assert.deepEqual(list.repositories,[{fullName:'tester/example',private:true,defaultBranch:'develop'}]);
  assert(!JSON.stringify(list).includes('sensitive@example.invalid'));
  const branches=await discover({kind:'branches',repository:'tester/example'}); assert.equal(branches.status,200);
  assert.deepEqual((await branches.json()).branches,[{name:'feature/demo',sha:'a'.repeat(40)}]);
  const invalid=await discover({kind:'branches',repository:'../example'}); assert.notEqual(invalid.status,200);
  const limited=await discover({kind:'branches',repository:'tester/limited'}); assert.equal(limited.status,403); const error=await limited.json(); assert.match(error.error,/repository access/); assert(!error.error.includes('fixture-secret'));
  console.log('Passed: gateway GitHub discovery through the Codex MCP protocol.');
} finally { gateway.kill(); await once(gateway,'close'); await rm(root,{recursive:true,force:true}); }
