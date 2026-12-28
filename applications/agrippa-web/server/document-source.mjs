import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const worker = fileURLToPath(new URL('../../document_processor/', import.meta.url));
const localPython = join(worker, '.venv', 'bin', 'python');
const kinds = ['txt', 'md', 'pdf', 'docx', 'pptx'];
export const uploadLimit = 10 * 1024 * 1024;
export const textLimit = 120_000;
const chunkSize = 2800;

export class KnowledgeError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function readDocument(request, name, python) {
  if (typeof name !== 'string' || !name.trim() || name !== name.trim() || name.length > 200 || /[\\/\u0000-\u001f\u007f]/.test(name)) {
    throw new KnowledgeError('Choose a file with a valid name.');
  }
  const kind = extname(name).slice(1).toLowerCase();
  if (!kinds.includes(kind)) throw new KnowledgeError('Choose a PDF, DOCX, PPTX, Markdown or text file.', 415);
  if (request.headers['content-type'] !== 'application/octet-stream') throw new KnowledgeError('Expected a document upload.', 415);
  if (Number(request.headers['content-length']) > uploadLimit) {
    request.resume();
    throw new KnowledgeError('Choose a nonempty file under 10 MB.', 413);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.byteLength;
    if (bytes > uploadLimit) break;
    chunks.push(chunk);
  }
  if (bytes > uploadLimit) request.resume();
  if (!bytes || bytes > uploadLimit) throw new KnowledgeError('Choose a nonempty file under 10 MB.', 413);
  const contents = Buffer.concat(chunks);
  const parsed = kind === 'md' || kind === 'txt' ? textDocument(contents) : await binaryDocument(contents, kind, python);
  const parts = parsed.parts.map(part => ({ label: part.label, text: part.text.replaceAll('\0', '').replace(/\r\n?/g, '\n') }));
  const characters = parts.reduce((count, part) => count + part.text.length, 0);
  if (characters > textLimit) throw new KnowledgeError('The document contains more than 120,000 characters of text.', 413);
  const sections = sectionChunks(parts, kind === 'md');
  const figures = (parsed.figures ?? []).map((figure, index) => ({ ...figure, id: String(index + 1) }));
  if (!sections.length && !figures.length) throw new KnowledgeError('No readable text or figures were found in the document.', 422);
  return { name, kind, bytes, characters, skipped: parsed.skipped, sections, ...(figures.length && { figures }) };
}

function textDocument(contents) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(contents); }
  catch { throw new KnowledgeError('Save the text or Markdown document as UTF-8 and try again.', 422); }
  if (text.includes('\0')) throw new KnowledgeError('The file is not a UTF-8 text document.', 422);
  return { parts: [{ label: 'Document', text }], skipped: 0 };
}

async function binaryDocument(contents, kind, python) {
  if (kind === 'pdf' ? !contents.subarray(0, 1024).includes('%PDF-') : contents.subarray(0, 2).toString() !== 'PK') {
    throw new KnowledgeError('The file contents do not match its extension.', 422);
  }
  const directory = await mkdtemp(join(tmpdir(), 'agrippa-document-'));
  try {
    const path = join(directory, 'document.' + kind);
    await writeFile(path, contents, { mode: 0o600 });
    const executable = python || (existsSync(localPython) ? localPython : 'python3');
    const { stdout } = await execute(executable, ['-I', join(worker, 'parse.py'), path, kind], {
      timeout: 25_000, killSignal: 'SIGKILL', maxBuffer: 3_000_000,
      env: { PATH: process.env.PATH || '/usr/bin:/bin', LANG: 'C.UTF-8' },
    });
    const result = JSON.parse(stdout);
    if (result.dependencyMissing) throw new KnowledgeError('Install the document worker dependencies to read PDF and Office files.', 503);
    if (result.error) throw new KnowledgeError(result.error, 422);
    return result;
  } catch (error) {
    if (error instanceof KnowledgeError) throw error;
    if (error.code === 'ENOENT') throw new KnowledgeError('Set up the Python document worker to read PDF and Office files.', 503);
    throw new KnowledgeError('The document parser could not finish. Try a smaller document.', 422);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function sectionChunks(parts, markdown) {
  const chunks = [];
  for (const part of parts) {
    let label = part.label;
    let lines = [], lineStart = 1, lineEnd = 1, size = 0;
    function flush() {
      const text = lines.join('\n').trim();
      if (text) chunks.push({ id: String(chunks.length + 1), label, lineStart, lineEnd, text });
      lines = [];
      size = 0;
    }
    const sourceLines = part.text.split('\n');
    for (let index = 0; index < sourceLines.length; index++) {
      const line = sourceLines[index];
      const heading = markdown && /^#{1,6}\s+(.+)$/.exec(line);
      if (heading) {
        flush();
        label = heading[1].trim().slice(0, 150);
      }
      for (let offset = 0; offset < Math.max(1, line.length); offset += chunkSize) {
        const piece = line.slice(offset, offset + chunkSize);
        if (size + piece.length + 1 > chunkSize && lines.length) flush();
        lineEnd = index + 1;
        if (!lines.length) lineStart = lineEnd;
        lines.push(piece);
        size += piece.length + 1;
      }
    }
    flush();
  }
  if (chunks.length > 200) throw new KnowledgeError('The document has too many sections. Upload a smaller excerpt.', 413);
  return chunks;
}
