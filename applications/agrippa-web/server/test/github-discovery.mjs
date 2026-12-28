import assert from 'node:assert/strict';
import { githubBranches, githubRepositories, githubServerName } from '../github-discovery.mjs';

const text = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const calls = [];
const call = async (tool, args) => {
  calls.push({ tool, args });
  if (tool === 'get_me') return text({ login: 'tester', email: 'private@example.invalid' });
  if (tool === 'search_repositories') return { structuredContent: { items: [{ full_name: 'tester/sample', private: true, default_branch: 'develop', extra: 'private-data' }] } };
  if (tool === 'list_branches') return text([{ name: 'feature/one', commit: { sha: 'a'.repeat(40) } }]);
  throw new Error('Unexpected tool');
};
assert.equal(githubServerName({ github: { url: 'https://api.githubcopilot.com/mcp/' } }), 'github');
assert.throws(() => githubServerName({ bad: { url: 'https://api.githubcopilot.com.evil.test/mcp/' } }));
assert.throws(() => githubServerName({ a: { url: 'https://api.githubcopilot.com/mcp/' }, b: { url: 'https://api.githubcopilot.com/mcp/' } }));
assert.deepEqual(await githubRepositories(call), { account: 'tester', repositories: [{ fullName: 'tester/sample', private: true, defaultBranch: 'develop' }], nextPage: null });
assert.deepEqual(calls[1].args, { query: 'user:tester', page: 1, perPage: 100, minimal_output: false });
assert.deepEqual(await githubBranches(call, 'tester/sample'), { branches: [{ name: 'feature/one', sha: 'a'.repeat(40) }], nextPage: null });
await assert.rejects(githubBranches(call, '../sample'), /Invalid repository/);
await assert.rejects(githubBranches(call, 'tester/sample', 0), /Invalid branch page/);
await assert.rejects(githubRepositories(async () => ({ isError: true, content: [{ type: 'text', text: 'sensitive upstream error' }] })), error => !error.message.includes('sensitive'));
console.log('Passed: GitHub MCP discovery, response filtering, validation and safe errors.');
