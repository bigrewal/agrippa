import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ExternalChanges } from '../external-changes.mjs';
import { jamaChangeAdapter, jiraChangeAdapter } from '../change-adapters.mjs';
import { greenfieldAdapter } from '../greenfield.mjs';
import { ownerId } from '../hosted.mjs';

test('reviewed Jira and Jama writes enforce owner, version and target state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agrippa-reviewed-'));
  try {
    const jira = { id: '41', fields: { summary: 'Current', description: null, status: { id: '1', name: 'Open' } } };
    const comments = [];
    let writes = 0, loseReply = true;
    const atlassian = { config: {}, async jiraConnection(owner, { write, siteId }) {
      assert.equal(owner, 'alice');
      assert(write);
      assert(siteId === undefined || siteId === 'fixture');
      return { base: 'https://fixture.invalid', siteId: 'fixture', async request(url, options) {
        if (!options.method) {
          if (url.includes('/comment?')) return Response.json({ comments });
          if (url.endsWith('/transitions')) return Response.json({ transitions: [{ id: '12', to: { id: '2', name: 'In Progress' } }] });
          return Response.json(jira);
        }
        writes++;
        const payload = JSON.parse(options.body);
        if (url.endsWith('/transitions')) {
          assert.equal(payload.transition.id, '12');
          jira.fields.status = { id: '2', name: 'In Progress' };
        } else if (url.endsWith('/comment')) {
          comments.push(payload);
          if (loseReply) { loseReply = false; throw new Error('Connection lost'); }
        } else Object.assign(jira.fields, payload.fields);
        return new Response(null, { status: 204 });
      } };
    } };
    const item = { id: 101, project: 7, fields: { name: 'Existing', description: 'Before' } };
    const relations = [];
    const jama = { config: { base: 'https://jama.fixture.invalid', reviewRelationshipTypes: [{ id: '1', name: 'Verifies' }] },
      item: async id => String(id) === '101' ? item : { id: 102, project: 7, fields: { name: 'Related' } },
      view: row => ({ id: String(row.id), projectId: String(row.project), key: 'REQ-' + row.id, ...row.fields, url: 'https://jama.fixture.invalid/' + row.id }),
      url: id => 'https://jama.fixture.invalid/' + id,
      async request(path, options) {
        if (path.endsWith('downstreamrelationships')) return { data: relations };
        if (path === '/relationships') { relations.push(options.payload); return {}; }
        assert.equal(options.method, 'PATCH');
        for (const entry of options.payload) item.fields[entry.path.split('/').at(-1)] = entry.value;
        return {};
      },
    };
    const changes = new ExternalChanges(directory, { jira: jiraChangeAdapter(atlassian), jama: jamaChangeAdapter(jama, owner => owner === 'alice') });
    const propose = (system, input) => changes.propose('alice', system, input);
    const approve = item => changes.decide('alice', item.id, { version: item.version, action: 'approve' });
    const draft = await propose('jira', { key: 'ENG-41', action: 'edit', summary: 'Requested' });
    assert.equal(draft.changes[0].before, 'Current');
    assert.equal(writes, 0);
    await assert.rejects(changes.decide('bob', draft.id, { version: draft.version, action: 'approve' }), { status: 404 });
    jira.fields.summary = 'Edited elsewhere';
    assert.equal((await approve(draft)).status, 'conflict');
    assert.equal(writes, 0);
    const declined = await propose('jira', { key: 'ENG-41', action: 'edit', summary: 'Rejected' });
    assert.equal((await changes.decide('alice', declined.id, { version: declined.version, action: 'reject' })).status, 'rejected');
    await assert.rejects(approve(declined), { status: 409 });
    const moved = await propose('jira', { key: 'ENG-41', action: 'transition', status: 'In Progress' });
    const attempts = await Promise.allSettled([approve(moved), approve(moved)]);
    assert.equal(attempts.filter(result => result.status === 'fulfilled' && result.value.status === 'applied').length, 1);
    assert.equal(writes, 1);
    const comment = await propose('jira', { key: 'ENG-41', action: 'comment', comment: 'Fixture note' });
    const uncertain = await approve(comment);
    assert.equal(uncertain.status, 'uncertain');
    assert.equal((await approve(uncertain)).status, 'applied');
    assert.equal(comments.length, 1);
    await assert.rejects(changes.propose('bob', 'jama', { itemId: '101', action: 'edit', name: 'No' }), { status: 403 });
    const update = await propose('jama', { itemId: '101', action: 'edit', name: 'Verified', description: '<b>Safe text</b>' });
    assert.equal((await approve(update)).status, 'applied');
    assert.equal(item.fields.name, 'Verified');
    assert.equal(item.fields.description, '<p>&lt;b&gt;Safe text&lt;/b&gt;</p>');
    const link = await propose('jama', { itemId: '101', action: 'link', toItemId: '102', relationshipTypeId: '1' });
    assert.equal((await approve(link)).status, 'applied');
    assert.deepEqual(relations, [{ fromItem: 101, toItem: 102, relationshipType: 1 }]);
    assert.equal(new ExternalChanges(directory, {}).get('alice', link.id).status, 'applied');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('greenfield creates a private approved repo once and reconciles failed team assignment', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agrippa-greenfield-'));
  let repo, generates = 0, grants = 0;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.headers.authorization, 'Bearer fixture-provisioning');
      const parts = [];
      for await (const part of request) parts.push(part);
      const body = parts.length ? JSON.parse(Buffer.concat(parts)) : null;
      function respond(status, data) {
        response.writeHead(status, { 'Content-Type': 'application/json' }).end(data ? JSON.stringify(data) : undefined);
      }
      if (request.method === 'GET') {
        if (request.url === '/repos/org/template') return respond(200, { is_template: true });
        assert.equal(request.url, '/repos/org/new-service');
        return respond(repo ? 200 : 404, repo);
      }
      if (request.method === 'POST') {
        assert.equal(request.url, '/repos/org/template/generate');
        assert.equal(body.owner, 'org');
        assert.equal(body.private, true);
        assert.equal(body.include_all_branches, false);
        generates++;
        repo = { id: 42, full_name: 'org/new-service', private: true, description: body.description };
        return respond(201, repo);
      }
      assert.equal(request.url, '/orgs/org/teams/platform/repos/org/new-service');
      assert.equal(request.method, 'PUT');
      assert.deepEqual(body, { permission: 'push' });
      respond(++grants === 1 ? 503 : 204);
    } catch { response.writeHead(500).end(); }
  }).listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const issuer = 'https://fixture.invalid';
    const owner = ownerId(issuer, 'creator');
    const registrations = [];
    const github = greenfieldAdapter(JSON.stringify({ organization: 'org', token: 'fixture-provisioning', subjects: ['creator'],
      templates: [{ id: 'service', label: 'Service', repository: 'org/template', team: 'platform' }] }), issuer,
    (name, owner) => registrations.push([name, owner]), 'http://127.0.0.1:' + server.address().port);
    const changes = new ExternalChanges(directory, { github });
    const input = { templateId: 'service', name: 'new-service', description: 'Fixture project' };
    await assert.rejects(changes.propose(ownerId(issuer, 'other'), 'github', input), { status: 403 });
    const draft = await changes.propose(owner, 'github', input);
    assert.equal(generates, 0);
    assert(!('internal' in draft));
    const attempt = await changes.decide(owner, draft.id, { version: draft.version, action: 'approve' });
    assert.equal(attempt.status, 'uncertain');
    assert.deepEqual(registrations, []);
    const applied = await changes.decide(owner, attempt.id, { version: attempt.version, action: 'approve' });
    assert.equal(applied.status, 'applied');
    assert.deepEqual(registrations, [['org/new-service', owner]]);
    assert.equal(generates, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});
