// Audit against an existing upstream clone, without checking out either tag.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {access, readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const clone = process.argv[2];
assert.ok(clone, 'Expected a local basketikun/infinite-canvas git clone');
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (ref, path) =>
  execFileSync('git', ['-C', clone, 'cat-file', 'blob', ref + ':' + path]);
const notice = await readFile(join(root, 'infinite-canvas.txt'));
const table = (await readFile(join(root, 'canvas-sources.md'), 'utf8')).split(
  '## Canvas SDK 源码对照',
)[1];
assert.ok(table, 'Missing source table');
const files = new Set();
const commits = new Set();
let ref;
for (const line of table.split('\n')) {
  if (line.startsWith('### ')) {
    ref = line.match(
      /github\.com\/basketikun\/infinite-canvas\/tree\/([a-f0-9]{40})\)/,
    )?.[1];
    assert.ok(ref, line);
    assert.deepEqual(
      read(ref, 'LICENSE'),
      notice,
      'Review upstream license changes at ' + ref,
    );
    commits.add(ref);
  }
  if (!line.startsWith('| `')) continue;
  assert.ok(ref, 'Source without upstream commit');
  const [, source, , target, , hash] = line.split('`');
  assert.match(hash, /^[a-f0-9]{64}$/);
  const id = ref + ':' + source;
  assert.equal(
    createHash('sha256').update(read(ref, source)).digest('hex'),
    hash,
    id,
  );
  await access(join(root, 'src/editor', target));
  files.add(id);
}
assert.ok(files.size > 0, 'No sources checked');
console.log(
  files.size +
    ' upstream files, ' +
    commits.size +
    ' revisions and license notices verified.',
);
