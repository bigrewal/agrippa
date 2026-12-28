import { execFile } from 'node:child_process';
import { open, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maxFileBytes = 48_000;

function listFiles(files, args) {
  const prefix = typeof args?.prefix === 'string' ? args.prefix : '';
  const paths = [...files.keys()].filter(path => path.startsWith(prefix));
  return paths.length
    ? paths.slice(0, 300).join('\n') + (paths.length > 300 ? '\nUse a narrower prefix for more results.' : '')
    : 'No tracked files match that prefix.';
}

function decodeFile(contents) {
  if (contents.includes(0)) throw new Error('The repository tool reads text files only.');
  return new TextDecoder('utf-8', { fatal: true }).decode(contents);
}

export const repositoryTools = [
  {
    name: 'list_repository_files',
    description: 'List tracked regular files in the repository snapshot. Use prefix to narrow a long list.',
    inputSchema: {
      type: 'object', additionalProperties: false,
      properties: { prefix: { type: 'string' } },
    },
  },
  {
    name: 'read_repository_file',
    description: 'Read a tracked UTF-8 text file from the repository snapshot using its exact relative path.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['path'],
      properties: { path: { type: 'string' } },
    },
  },
];

export async function openRepository(cwd, pinnedRevision = 'HEAD') {
  const git = async (args, options = {}) => (await exec('git', args, { cwd, ...options })).stdout;
  const revision = (await git(['rev-parse', '--verify', `${pinnedRevision}^{commit}`])).trim();
  const tree = await git(['ls-tree', '-r', '-z', revision], { maxBuffer: 8_000_000 });
  const files = new Map();
  for (const entry of tree.split('\0')) {
    const match = /^(100644|100755) blob ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (match) files.set(match[3], match[2]);
  }

  async function call(tool, args) {
    if (tool === 'list_repository_files') return listFiles(files, args);
    if (tool !== 'read_repository_file') throw new Error('Unknown repository tool.');
    const object = files.get(args?.path);
    if (!object) throw new Error('Path is not a tracked regular file in this snapshot.');
    const size = Number(await git(['cat-file', '-s', object]));
    if (size > maxFileBytes) throw new Error('File exceeds the repository tool’s 48 KB limit.');
    const contents = await git(['cat-file', 'blob', object], { encoding: 'buffer', maxBuffer: maxFileBytes });
    return decodeFile(contents);
  }

  return { revision, call };
}

// AgentCore's seed is a Git archive on the worker image. Use exact paths from
// the archive directory and exclude symlinks, as the Git tree reader does.
export async function openArchivedRepository(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = new Map(entries.filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name);
    return [relative(root, path), path];
  }).sort(([left], [right]) => left.localeCompare(right)));
  return {
    async call(tool, args) {
      if (tool === 'list_repository_files') return listFiles(files, args);
      if (tool !== 'read_repository_file') throw new Error('Unknown repository tool.');
      const path = files.get(args?.path);
      if (!path) throw new Error('Path is not a tracked regular file in this snapshot.');
      const handle = await open(path, 'r');
      try {
        if ((await handle.stat()).size > maxFileBytes) throw new Error('File exceeds the repository tool’s 48 KB limit.');
        return decodeFile(await handle.readFile());
      } finally { await handle.close(); }
    },
  };
}
