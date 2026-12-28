import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { GitHubPat, githubRepo } from '../github-pat.mjs';

const token = 'fixture-pat-never-log';
const requests = [];
const server = createServer((request, response) => {
  requests.push({ path: request.url, authorization: request.headers.authorization });
  response.setHeader('Content-Type', 'application/json');
  if (request.url.startsWith('/user/repos?')) response.end(JSON.stringify([{ full_name:'tester/repo', private:true, default_branch:'develop', secret:'not returned' }]));
  else if (request.url.startsWith('/repos/tester/repo/branches?')) response.end(JSON.stringify([{name:'feature/a',commit:{sha:'a'.repeat(40)}},{name:'bad',commit:{sha:'invalid'}}]));
  else if (request.url === '/repos/tester/repo') response.end(JSON.stringify({full_name:'tester/repo',default_branch:'develop',private:true,permissions:{push:true},extra:'not returned'}));
  else { response.statusCode = 403; response.end(JSON.stringify({message:token})); }
}).listen(0,'127.0.0.1');
await once(server,'listening');
try {
  const github = new GitHubPat(token, `http://127.0.0.1:${server.address().port}`);
  assert.deepEqual((await github.repositories()).repositories,[{fullName:'tester/repo',private:true,defaultBranch:'develop'}]);
  assert.deepEqual((await github.branches('tester/repo')).branches,[{name:'feature/a',sha:'a'.repeat(40)}]);
  assert.deepEqual(await github.repository('tester/repo'),{fullName:'tester/repo',private:true,defaultBranch:'develop',canPush:true});
  assert(requests.every(request => request.authorization === `Bearer ${token}`));
  const before = requests.length;
  await assert.rejects(github.branches('../bad'),/Invalid GitHub repository/);
  await assert.rejects(github.repositories(101),/Invalid page/);
  assert.equal(requests.length,before);
  await assert.rejects(github.repository('other/repo'), error => error.status === 403 && !error.message.includes(token));
  assert.throws(() => githubRepo('evil/example/extra'));
  assert.throws(() => new GitHubPat(token, 'https://example.com'));
  console.log('Passed: PAT GitHub discovery, filtering, validation and safe errors.');
} finally { server.close(); }
