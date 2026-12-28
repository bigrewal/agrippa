import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';

const original = globalThis.fetch;
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  if (url.origin !== 'https://codesense.fixture.test') return original(input, options);
  const headers = new Headers(options.headers);
  const hosted = process.env.AGRIPPA_RUNTIME === 'aws-dev';
  const expectedKey = hosted ? 'fixture-task-access-key' : 'fixture-key';
  assert.match(headers.get('authorization'), new RegExp(`Credential=${expectedKey}/\\d{8}/eu-west-2/execute-api/aws4_request`));
  assert.equal(headers.get('x-amz-security-token'), hosted ? 'fixture-task-session-token' : 'fixture-session');
  assert.equal(headers.get('host'), 'codesense.fixture.test');
  assert.equal(headers.get('x-api-key'), 'fixture-usage-plan-key');
  assert.equal(options.redirect, 'error');
  const payload = options.body && JSON.parse(options.body);
  appendFileSync(process.env.CODESENSE_FIXTURE_LOG, JSON.stringify({ method: options.method, path: url.pathname, payload }) + '\n');
  if (url.pathname === '/stage/svc/repos') {
    assert.equal(options.method, 'GET');
    if (process.env.CODESENSE_FIXTURE_CATALOG === 'limited') return Response.json(['restricted']);
    return Response.json({ repos: ['indexed-fixture', 'restricted'] });
  }
  assert.equal(url.pathname, '/stage/svc/stateless/chat');
  assert.equal(options.method, 'POST');
  assert.equal(payload.repo_name, 'indexed-fixture');
  assert.equal(Object.keys(payload).length, 2);
  if (payload.message.includes('unauthorized')) return Response.json({ message: 'fixture-private-error-and-key' }, { status: 403 });
  if (payload.message.includes('wait for cancel')) {
    await new Promise((_, reject) => {
      const abort = () => {
        appendFileSync(process.env.CODESENSE_FIXTURE_LOG, JSON.stringify({ cancelled: true }) + '\n');
        reject(options.signal.reason);
      };
      if (options.signal.aborted) abort();
      else options.signal.addEventListener('abort', abort, { once: true });
    });
  }
  return Response.json({
    response: 'CODESENSE_FIXTURE_ENTRY starts the fixture gateway.',
    citations: [{ path: 'src/entry.js', line: 7 }, { path: '../private' }],
  });
};
