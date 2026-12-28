import assert from 'node:assert/strict';
import { parseDiff } from '../../src/features/agents/diff.ts';

const files = parseDiff(`diff --git a/file.txt b/file.txt
index 1111111..2222222 100644
--- a/file.txt
+++ b/file.txt
@@ -1,2 +1,2 @@
 same
-old
+new
diff --git "a/caf\\303\\251.txt" "b/caf\\303\\251.txt"
new file mode 100644
--- /dev/null
+++ "b/caf\\303\\251.txt"
@@ -0,0 +1 @@
+hello
diff --git a/image.png b/image.png
new file mode 100644
index 0000000..1111111
GIT binary patch
literal 3
`);
assert.deepEqual(files.map(({path, status, additions, deletions}) => ({path, status, additions, deletions})), [
  {path: 'file.txt', status: 'Modified', additions: 1, deletions: 1},
  {path: 'café.txt', status: 'Created', additions: 1, deletions: 0},
  {path: 'image.png', status: 'Created', additions: 0, deletions: 0},
]);
assert.deepEqual(files[0].lines.filter(line => line.kind !== 'meta').map(({old, current}) => [old, current]), [[1,1], [2,undefined], [undefined,2]]);
assert(files[2].lines.some(line => line.text === 'GIT binary patch'));
console.log('Passed: text and binary diffs, UTF-8 paths and line numbers.');
