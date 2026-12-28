import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBedrockFixture } from './bedrock-fixture.mjs';

assert(process.env.AGRIPPA_CODEX_BIN, 'Set AGRIPPA_CODEX_BIN to the release binary.');
const root = await mkdtemp(join(tmpdir(), 'agrippa-knowledge-'));
const repo = join(root, 'repo');
const markdown = join(root, 'Release spec.md');
const initial = 'The gateway shall retain the most recent build status.';
const final = 'The dashboard shall show the last successful deployment.';
const markdownText = '# Release history\n\n' + initial + '\n\n# Background\n' +
  Array.from({ length: 180 }, (_, i) => `Background note ${i + 1} documents the existing internal dashboard naming convention.`).join('\n') +
  '\n\n# Deployment visibility\n\n' + final + '\n';
await mkdir(repo);
await writeFile(markdown, markdownText);
await writeFile(join(repo, 'README.md'), 'Test repository.\n');
for (const args of [['init', '-q'], ['add', 'README.md'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Fixture']]) {
  execFileSync('git', args, { cwd: repo });
}

const model = createBedrockFixture().listen(0, '127.0.0.1');
await once(model, 'listening');
const received = [];
const declared = [];
model.on('fixtureRequirementBatch', batch => received.push(batch));
model.on('fixtureToolDeclarations', tools => declared.push(tools));
let gateway, origin;
const endpoint = '/api/agent/knowledge';

async function start() {
  gateway = spawn(process.execPath, ['server/local.mjs'], { env: {
    ...process.env,
    AGRIPPA_AGENT_PORT: origin ? new URL(origin).port : '0', AGRIPPA_REPO_DIR: repo, AGRIPPA_DATA_DIR: join(root, 'data'),
    AGRIPPA_MODEL_PROVIDER: 'bedrock', AGRIPPA_MODEL_PROVIDERS: 'bedrock', AGRIPPA_MODEL: 'global.xai.grok-4.7',
    AGRIPPA_BEDROCK_ENDPOINT: `http://127.0.0.1:${model.address().port}/openai/v1`,
    AWS_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: 'fixture-key', AWS_SECRET_ACCESS_KEY: 'fixture-secret',
    AWS_SESSION_TOKEN: '', AWS_PROFILE: '', AWS_BEARER_TOKEN_BEDROCK: '',
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  const [output] = await Promise.race([once(gateway.stdout, 'data'), once(gateway, 'close').then(() => { throw new Error('Gateway failed to start.'); })]);
  origin = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert(origin, String(output));
}
async function stop() {
  const exited = once(gateway, 'exit');
  gateway.kill();
  await exited;
  gateway = null;
}

function browser() {
  let cookie;
  return async function send(path, options = {}, expected = 200) {
    const response = await fetch(origin + endpoint + path, {
      ...options, headers: { ...(cookie && { Cookie: cookie }), ...options.headers }, signal: AbortSignal.timeout(40_000),
    });
    const issued = response.headers.get('set-cookie');
    if (issued) {
      assert.match(issued, /^agrippa-knowledge-.*; Path=\/api\/agent; HttpOnly/);
      cookie = issued.split(';')[0];
    }
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  };
}

function json(method, value) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}
function upload(contents) {
  return { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: contents };
}

async function finished(send, id) {
  for (let count = 0; count < 150; count++) {
    const { extraction } = await send('/extractions/' + id);
    if (extraction.status !== 'running') return extraction;
    await delay(70);
  }
  assert.fail('Extraction did not complete.');
}

function pdf() {
  const text = 'BT /F1 12 Tf 30 200 Td (' + initial + ') Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];
  let file = '%PDF-1.4\n';
  const offsets = [];
  for (const [index, object] of objects.entries()) {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = file.length;
  file += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n ').join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return file;
}

function office(kind) {
  return execFileSync('python3', ['-c', `
import io, sys, zipfile
doc = io.BytesIO()
with zipfile.ZipFile(doc, 'w') as archive:
    word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    slides = 'http://schemas.openxmlformats.org/presentationml/2006/main'
    relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    if sys.argv[1] == 'docx':
        archive.writestr('word/document.xml', f'<w:document xmlns:w="{word}"><w:body><w:p><w:r><w:t>Word requirement.</w:t></w:r></w:p></w:body></w:document>')
    else:
        archive.writestr('ppt/presentation.xml', f'<p:presentation xmlns:p="{slides}" xmlns:r="{relation}"><p:sldIdLst><p:sldId r:id="rId2"/><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>')
        archive.writestr('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>')
        for number in (1, 2):
            archive.writestr(f'ppt/slides/slide{number}.xml', f'<p:sld xmlns:p="{slides}" xmlns:a="{drawing}"><a:p><a:r><a:t>Slide content {number}.</a:t></a:r></a:p></p:sld>')
sys.stdout.buffer.write(doc.getvalue())
`, kind]);
}

try {
  await start();
  if (process.argv.includes('--preview')) {
    const { createServer } = await import('vite');
    const { default: react } = await import('@vitejs/plugin-react');
    const view = await createServer({ configFile: false, plugins: [react()], server: {
      host: '127.0.0.1', port: 8766, strictPort: true, proxy: { '/api/agent': { target: origin, changeOrigin: false } },
    } });
    await view.listen();
    console.log('Knowledge fixture at http://localhost:8766/knowledge. Press Enter to stop.');
    console.log('Upload fixture: ' + markdown);
    await once(process.stdin, 'data');
    process.stdin.pause();
    await view.close();
  } else {
    const send = browser(), other = browser();
    assert.deepEqual((await send('/documents')).documents, []);
    await other('/documents');
    await send('/documents?name=wrong.pdf', upload('not a PDF'), 422);
    await send('/documents?name=wrong.bin', upload('invalid type'), 415);
    await send('/documents?name=binary.txt', upload(new Uint8Array([255, 200])), 422);
    const { document } = await send('/documents?name=Release%20spec.md', upload(markdownText), 201);
    const { document: pdfDoc } = await send('/documents?name=Release%20appendix.pdf', upload(pdf()), 201);
    assert.equal(pdfDoc.kind, 'pdf');
    assert.match((await send(`/documents/${pdfDoc.id}/sections/1`)).text, /retain the most recent build status/);
    assert.equal((await send(`/documents/${pdfDoc.id}/sections/1`)).label, 'Page 1');
    const { document: word } = await send('/documents?name=Requirement.docx', upload(office('docx')), 201);
    assert.equal((await send(`/documents/${word.id}/sections/1`)).text, 'Word requirement.');
    const { document: slides } = await send('/documents?name=Presentation.pptx', upload(office('pptx')), 201);
    assert.equal((await send(`/documents/${slides.id}/sections/1`)).text, 'Slide content 2.');
    assert.equal((await send(`/documents/${slides.id}/sections/2`)).text, 'Slide content 1.');
    assert.equal((await send('/documents')).documents.length, 4);
    assert.equal((await other('/documents')).documents.length, 0);
    await other(`/documents/${document.id}/sections/1`, {}, 404);
    await other('/extractions', json('POST', { title: 'Other', documentIds: [document.id] }), 404);
    const { extraction } = await send('/extractions', json('POST', { title: 'Release requirements', documentIds: [document.id, pdfDoc.id] }), 202);
    const run = await finished(send, extraction.id);
    assert.equal(run.status, 'ready', JSON.stringify(run));
    assert(run.progress.total >= 2);
    assert.equal(run.progress.completed, run.progress.total);
    assert.deepEqual(run.candidates.map(item => item.text), [initial, final]);
    assert.deepEqual(run.candidates[0].citations.map(item => item.document), ['Release spec.md', 'Release appendix.pdf']);
    assert.match(run.candidates[1].citations[0].location, /^Deployment visibility/);
    for (const candidate of run.candidates) for (const citation of candidate.citations) {
      const actual = await send(citation.path.slice(endpoint.length));
      assert(actual.text.includes(citation.quote));
    }
    assert.equal(received.flatMap(batch => batch.sections).filter(item => item.document === document.name).length, document.sectionCount);
    assert(declared.every(tools => !JSON.stringify(tools).match(/exec_command|jira_search|web_search/)));
    await other('/extractions/' + run.id, {}, 404);

    const savedItems = run.candidates.map(({ id, text }, index) => ({ id, selected: index === 0, text: index ? text : text + ' For each release.' }));
    const amended = (await send('/extractions/' + run.id, json('PATCH', { version: run.version, candidates: savedItems }))).extraction;
    assert.equal(amended.candidates[0].originalText, initial);
    assert.equal(amended.candidates[0].text, savedItems[0].text);
    assert.equal(amended.candidates[1].selected, false);
    await send('/extractions/' + run.id, json('PATCH', { version: run.version, candidates: savedItems }), 409);

    const invalid = (await send('/extractions', json('POST', { title: 'Invalid evidence', documentIds: [document.id] }), 202)).extraction;
    const failed = await finished(send, invalid.id);
    assert.equal(failed.status, 'failed');
    assert.deepEqual(failed.candidates, []);
    const retried = (await send('/extractions/' + invalid.id + '/retry', json('POST', {}), 202)).extraction;
    assert.equal(retried.status, 'running');
    await finished(send, invalid.id);
    await stop();
    await start();
    const reopened = (await send('/extractions/' + run.id)).extraction;
    assert.deepEqual(reopened.candidates, amended.candidates);
    console.log('Passed: document ingestion, PDF page evidence, ordered Codex batches, citation validation, browser access, review persistence and retry.');
  }
} finally {
  if (gateway && gateway.exitCode === null) await stop();
  model.closeAllConnections();
  model.close();
  await rm(root, { recursive: true, force: true });
}
