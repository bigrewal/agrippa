import assert from 'node:assert/strict';

const original = globalThis.fetch;
const reviewedChanges = process.env.ATLASSIAN_FIXTURE_REVIEWED === '1';
const requirements = {
  101: { id: 101, project: 7, documentKey: 'REQ-101', fields: { name: 'Retry requirements', description: 'JAMA_FIXTURE_RETRY' } },
  102: { id: 102, project: 7, documentKey: 'REQ-102', fields: { name: 'Deployment trace', description: 'JAMA_FIXTURE_TRACE' } },
  103: { id: 103, project: 99, fields: { name: 'Restricted requirement', description: 'JAMA_OTHER_PROJECT_PRIVATE' } },
};

globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.origin !== 'https://jama.fixture.test') return original(input, options);
  assert.equal(options.redirect, 'error');
  if (url.pathname === '/rest/oauth/token') {
    assert.equal(options.method, 'POST');
    if (reviewedChanges && options.headers.Authorization === 'Basic ' + Buffer.from('fixture-writer:fixture-jama-write-key').toString('base64')) {
      return Response.json({ access_token: 'fixture-jama-write-token', expires_in: 3600 });
    }
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('fixture-reader:fixture-jama-key').toString('base64'));
    return Response.json({ access_token: 'fixture-jama-read-token', expires_in: 3600 });
  }
  if (reviewedChanges && url.pathname === '/rest/v1/items/101' && options.method === 'PATCH') {
    assert.equal(options.headers.Authorization, 'Bearer fixture-jama-write-token');
    assert.deepEqual(JSON.parse(options.body), [{ op: 'replace', path: '/fields/name', value: 'Reviewed Jama name' }]);
    requirements[101].fields.name = 'Reviewed Jama name';
    return new Response(null, { status: 204 });
  }
  assert.equal(options.method, 'GET');
  assert.equal(options.headers.Authorization, 'Bearer fixture-jama-read-token');
  if (url.pathname === '/rest/v1/abstractitems') {
    assert.equal(url.searchParams.get('project'), '7');
    assert.equal(url.searchParams.get('contains'), 'retry');
    return Response.json({ data: [requirements[101], requirements[103]] });
  }
  const item = url.pathname.match(/^\/rest\/v1\/abstractitems\/(\d+)$/);
  if (item) return Response.json({ data: requirements[item[1]] });
  if (url.pathname === '/rest/v1/items/101/downstreamrelationships') return Response.json({
    data: [{ id: 4, relationshipType: 1, toItem: 102 }, { id: 5, relationshipType: 1, toItem: 103 }],
  });
  if (url.pathname === '/rest/v1/relationshiptypes') return Response.json({ data: [{ id: 1, name: 'Verifies' }] });
  assert.fail('Unexpected Jama fixture operation');
};
