import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { CodeIndex } from '../code-index.mjs';
import { SemanticSearch } from '../semantic-search.mjs';

async function gitFixture(root, name, initial) {
  const directory = join(root, name);
  await mkdir(directory);
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '--quiet', '-b', 'main');
  async function commit(files) {
    for (const [path, contents] of Object.entries(files)) {
      const file = join(directory, path);
      if (contents === null) await rm(file);
      else {
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, contents);
      }
    }
    git('add', '--all');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Fixture change');
    return git('rev-parse', 'HEAD');
  }
  const revision = await commit(initial);
  return { directory, commit, revision, head: () => git('rev-parse', 'HEAD') };
}

test('incrementally indexes Git commits and fails closed for repositories outside the user grant', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agrippa-index-test-'));
  const publicName = 'test/workspace';
  const privateName = 'test/payments';
  let index;
  try {
    const workspace = await gitFixture(root, 'workspace', { 'src/start.py': 'def launch_gateway():\n    pass\n' });
    const payments = await gitFixture(root, 'payments', {
      'src/retry.ts': '// function fakeDefinition() {}\nexport function retrySettlement() {}\n',
      'src/legacy.php': 'fixture\n', 'src/legacy_report.py': 'class ObsoleteReport:\n    pass\n',
      'src/keep.ts': 'export type PaymentToken = string;\n', 'docs/On Call.md': '# Payments\n',
    });
    await symlink('src/retry.ts', join(payments.directory, 'pointer.ts'));
    const withSymlink = await payments.commit({});
    const targets = new Map([[publicName, workspace], [privateName, payments]]);
    let failedFetch = false;
    let removedAccess = false;
    const github = {
      repository(name) {
        if (name === privateName && removedAccess) throw Object.assign(new Error('Denied by GitHub fixture'), { status: 403 });
        return { fullName: name, defaultBranch: 'main' };
      },
      branch(name) {
        return { name: 'main', sha: failedFetch && name === privateName ? 'f'.repeat(40) : targets.get(name).head() };
      },
    };
    const config = {
      directory: join(root, 'index'), gitDirectory: join(root, 'git'), repositories: [
        { repository: publicName, revision: workspace.revision }, { repository: privateName },
      ],
      github, testRemote: name => targets.get(name).directory,
      onError: (repo, error) => { if (!failedFetch && !removedAccess) assert.fail(`${repo}: ${error.stack}`); },
    };
    index = new CodeIndex(config);
    const all = () => true;
    const workspaceOnly = name => name === publicName;
    const search = (query, allowed = all, repository) => index.search({ query, repository }, allowed, new AbortController().signal);
    assert.deepEqual((await search('retry')).coverage, { ready: 0, pending: 2, stale: 0, unavailable: 0 });
    const refresh = index.refresh();
    assert.equal(index.refresh(), refresh);
    assert.equal((await refresh).get(privateName).parsed, 3);
    const [hit] = (await search('retry settlement')).matches;
    assert.deepEqual(hit, { path: 'src/retry.ts', symbol: 'retrySettlement', line: 2, repository: privateName, branch: 'main',
      revision: withSymlink, url: `https://github.com/${privateName}/blob/${withSymlink}/src/retry.ts#L2` });
    assert.match((await search('docs/On Call.md')).matches[0].url, /On%20Call\.md$/);
    assert.equal((await search('pointer.ts')).matches.length, 0);
    assert.equal((await search('fakeDefinition')).matches.length, 0);
    assert.deepEqual((await search('retrySettlement', workspaceOnly, privateName)), { matches: [], coverage: { ready: 0, pending: 0, stale: 0, unavailable: 0 } });
    assert.equal((await search('retrySettlement', workspaceOnly)).matches.length, 0);

    await workspace.commit({ 'src/start.py': 'def unbundled_revision():\n    pass\n' });
    const second = await payments.commit({
      'src/retry.ts': '\n\nexport function settlePayment() {}\n', 'src/legacy_report.py': null,
      'src/new.py': 'class PaymentRecovery:\n    pass\n',
    });
    assert.deepEqual((await index.refresh()).get(privateName), { reused: 3, parsed: 2, deleted: 1 });
    assert.equal((await search('retrySettlement')).matches.length, 0);
    assert.equal((await search('obsoleteReport')).matches.length, 0);
    assert.equal((await search('legacy_report.py')).matches.length, 0);
    assert.equal((await search('PaymentRecovery')).matches[0].revision, second);
    assert.equal((await search('settlePayment')).matches[0].line, 3);
    assert.equal((await search('PaymentToken')).matches[0].revision, second);
    assert.equal((await search('launch_gateway')).matches[0].revision, workspace.revision);
    assert.equal((await search('unbundled_revision')).matches.length, 0);
    assert.equal((await index.refresh()).get(privateName).parsed, 0);

    failedFetch = true;
    await index.refresh();
    assert.equal((await search('settlePayment')).matches[0].stale, true);
    assert.equal((await search('settlePayment')).matches[0].revision, second);
    removedAccess = true;
    await index.refresh();
    assert.equal((await search('settlePayment')).matches.length, 0);
    assert.equal((await search('settlePayment')).coverage.unavailable, 1);

    await index.stop();
    failedFetch = removedAccess = false;
    index = new CodeIndex({ ...config, gitDirectory: join(root, 'empty-git') });
    assert.equal((await search('settlePayment')).matches.length, 0);
    assert.equal((await index.refresh()).get(privateName).parsed, 0);
    assert.equal((await search('settlePayment')).matches[0].revision, second);
  } finally {
    await index?.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('semantic repository search respects grants and only uses vectors at the indexed revision', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agrippa-code-semantics-'));
  let index, semantic;
  try {
    const remote = await gitFixture(root, 'repo', {
      'src/recovery.ts': 'export function retrySettlement() { /* switchover unit */ return true; }\n',
    });
    const client = { async send(command) {
      const { inputText, dimensions } = JSON.parse(Buffer.from(command.input.body).toString());
      const related = /backup equipment|switchover unit/.test(inputText);
      return { body: Buffer.from(JSON.stringify({ embedding: Array.from({ length: dimensions }, (_, i) => i === (related ? 0 : 1) ? 1 : 0) })) };
    } };
    semantic = new SemanticSearch(join(root, 'vectors'), { client });
    index = new CodeIndex({ directory: join(root, 'index'), gitDirectory: join(root, 'git'), semantic,
      repositories: [{ repository: 'test/recovery' }], testRemote: () => remote.directory,
      github: { repository: name => ({ fullName: name, defaultBranch: 'main' }), branch: () => ({ name: 'main', sha: remote.head() }) },
      onError: (repo, error) => assert.fail(`${repo}: ${error.stack}`),
    });
    const query = allowed => index.search({ query: 'backup equipment' }, allowed, AbortSignal.timeout(4000));
    await index.refresh();
    await semantic.running;
    assert.equal((await query(() => true)).matches[0]?.path, 'src/recovery.ts');
    assert.deepEqual((await query(() => false)).matches, []);
    await remote.commit({ 'src/recovery.ts': 'export function retrySettlement() { return false; }\n' });
    await index.refresh();
    assert.deepEqual((await query(() => true)).matches, []);
    await semantic.running;
    assert.deepEqual((await query(() => true)).matches, []);
  } finally {
    await index?.stop();
    await semantic?.stop();
    await rm(root, { recursive: true, force: true });
  }
});
