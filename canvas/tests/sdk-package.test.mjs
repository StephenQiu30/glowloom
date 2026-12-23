import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

test('standalone SDK isolates optional Hocuspocus entrypoints and excludes the product runtime', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const output = await mkdtemp(join(tmpdir(), 'canvas-sdk-test-'));
  t.after(() => rm(output, {recursive: true, force: true}));
  const archive = execFileSync(
    process.execPath,
    [join(root, 'scripts/pack-sdk.mjs'), output],
    {encoding: 'utf8'},
  ).trim();
  execFileSync('tar', ['-xzf', archive, '-C', output]);
  const dir = join(output, 'package');
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.exports), [
    './editor',
    './react',
    './sync',
    './sync/react',
    './sync/hocuspocus',
    './sync/server',
  ]);
  for (const name of [
    '@hocuspocus/provider',
    '@hocuspocus/server',
    '@hocuspocus/extension-database',
  ]) {
    assert.equal(pkg.peerDependenciesMeta[name].optional, true);
    assert.equal(pkg.dependencies[name], undefined);
  }
  const host = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  for (const id of Object.keys(pkg.exports)) {
    assert.deepEqual(pkg.exports[id], host.exports[id]);
    await readFile(join(dir, pkg.exports[id].types));
  }
  for (const file of ['canvas-sources.md', 'infinite-canvas.txt']) {
    assert.deepEqual(
      await readFile(join(dir, file)),
      await readFile(join(root, file)),
    );
  }
  assert.match(await readFile(join(dir, 'README.md'), 'utf8'), /useSync/);
  assert.doesNotMatch(JSON.stringify(pkg), /nestjs|grpc|fastify|start-service/);
  assert.equal(pkg.private, true);
  const pending = Object.values(pkg.exports).map(entry =>
    join(dir, entry.default),
  );
  const checked = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (checked.has(file)) continue;
    checked.add(file);
    const source = await readFile(file, 'utf8');
    for (const {fileName} of ts.preProcessFile(source, true, true)
      .importedFiles) {
      if (fileName.startsWith('@hocuspocus/')) {
        const entry =
          fileName === '@hocuspocus/provider'
            ? './sync/hocuspocus'
            : './sync/server';
        assert.equal(file, join(dir, pkg.exports[entry].default));
      }
      if (fileName.startsWith('.')) pending.push(join(file, '..', fileName));
      else if (fileName.startsWith(pkg.name + '/'))
        assert.ok(pkg.exports['.' + fileName.slice(pkg.name.length)]);
      else {
        const parts = fileName.split('/');
        const id = parts.slice(0, fileName.startsWith('@') ? 2 : 1).join('/');
        assert.ok(pkg.dependencies[id] || pkg.peerDependencies[id], fileName);
      }
    }
  }
});
