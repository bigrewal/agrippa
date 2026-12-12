interface DiffLine { kind: 'add' | 'remove' | 'context' | 'meta'; text: string; old?: number; current?: number }
export interface ChangedFile { path: string; status: string; additions: number; deletions: number; lines: DiffLine[] }

// Git quotes unusual path bytes using C escapes and octal UTF-8 bytes.
function decodePath(value: string): string {
  if (!value.startsWith('"')) return value;
  const bytes: number[] = [];
  const input = value.slice(1, -1);
  for (let i = 0; i < input.length; i++) {
    if (input[i] === '\\') {
      const next = input[++i];
      if (/[0-7]/.test(next)) { let octal = next; while (octal.length < 3 && /[0-7]/.test(input[i + 1] ?? '')) octal += input[++i]; bytes.push(parseInt(octal, 8)); }
      else bytes.push(({ n: 10, t: 9, r: 13, '"': 34, '\\': 92 } as Record<string, number>)[next] ?? next.charCodeAt(0));
    } else bytes.push(...new TextEncoder().encode(input[i]));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

export function parseDiff(diff: string): ChangedFile[] {
  return diff.split(/^diff --git /m).slice(1).map(section => {
    const lines = section.split('\n');
    const pathLine = lines.find(line => line.startsWith('+++ ') && line !== '+++ /dev/null') ?? lines.find(line => line.startsWith('--- ')) ?? '';
    const header = /^("(?:\\.|[^"])*"|\S+) ("(?:\\.|[^"])*"|\S+)/.exec(lines[0]);
    const path = decodePath(pathLine ? pathLine.slice(4) : header?.[2] ?? '').replace(/^[ab]\//, '');
    const status = lines.some(line => line.startsWith('new file mode ')) ? 'Created' : lines.some(line => line.startsWith('deleted file mode ')) ? 'Deleted' : lines.some(line => line.startsWith('rename from ')) ? 'Renamed' : 'Modified';
    let old = 0, current = 0, inHunk = false, additions = 0, deletions = 0;
    const result: DiffLine[] = [];
    for (const line of lines.slice(1)) {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (hunk) { old = Number(hunk[1]); current = Number(hunk[2]); inHunk = true; result.push({kind:'meta', text:line}); continue; }
      if (!inHunk) { if (line.startsWith('Binary files ') || line === 'GIT binary patch' || line.startsWith('old mode ') || line.startsWith('new mode ') || line.startsWith('rename from ') || line.startsWith('rename to ')) result.push({kind:'meta', text:line}); continue; }
      if (line.startsWith('+')) { result.push({kind:'add', text:line.slice(1), current:current++}); additions++; }
      else if (line.startsWith('-')) { result.push({kind:'remove', text:line.slice(1), old:old++}); deletions++; }
      else if (line.startsWith(' ')) result.push({kind:'context', text:line.slice(1), old:old++, current:current++});
      else if (line.startsWith('\\')) result.push({kind:'meta', text:line});
    }
    return {path, status, additions, deletions, lines:result};
  });
}

