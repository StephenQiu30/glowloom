import test from 'node:test';
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {loadConfig} from '../dist/config/canvas.config.js';
import {ConfigService} from '../dist/config/config.service.js';
import {classifyRuntimeError} from '../dist/common/errors/runtime.errors.js';
import {ConcurrencyGate} from '../dist/modules/runtime/concurrency.js';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));

async function listSourceFiles(dir) {
  const entries = await readdir(dir, {withFileTypes: true});
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(full)));
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

test('Canvas controllers belong to their feature modules and source uses named exports', async () => {
  const files = await listSourceFiles(sourceRoot);
  const relFiles = new Set(
    files.map(file => relative(sourceRoot, file).replaceAll('\\', '/')),
  );
  assert.ok(relFiles.has('main.ts'));
  assert.ok(relFiles.has('app.module.ts'));
  assert.ok(relFiles.has('config/config.module.ts'));
  assert.ok(relFiles.has('modules/health/health.module.ts'));
  assert.ok(relFiles.has('modules/runtime/runtime.module.ts'));
  assert.ok(!relFiles.has('bootstrap.ts'));
  const violations = [];
  for (const file of files) {
    const rel = relative(sourceRoot, file).replaceAll('\\', '/');
    const segments = rel.split('/');
    const filename = segments.at(-1) ?? '';
    if (segments.length > 1 && filename.endsWith('.controller.ts')) {
      const feature = segments[0] === 'modules' ? segments[1] : segments[0];
      const moduleDir =
        segments[0] === 'modules'
          ? join(sourceRoot, 'modules', feature)
          : join(sourceRoot, feature);
      assert.ok(files.includes(join(moduleDir, feature + '.module.ts')), rel);
    }
    if (/^index\.tsx?$/.test(filename)) {
      violations.push(`${rel}: handwritten barrel index.ts is forbidden`);
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z]+)*\.tsx?$/.test(filename)) {
      violations.push(
        `${rel}: filename must use lowercase kebab-case with optional NestJS suffixes`,
      );
    }
    const body = await readFile(file, 'utf8');
    const {importedFiles} = ts.preProcessFile(body, true, true);
    for (const {fileName} of importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const target = relative(
        sourceRoot,
        resolve(dirname(file), fileName),
      ).replaceAll('\\', '/');
      if (target.startsWith('../') && !target.startsWith('../types/')) {
        violations.push(
          `${rel} -> ${target}: import only Canvas sources or public types`,
        );
      }
      if (
        ['collaboration', 'document', 'protocol', 'editor'].includes(
          segments[0],
        ) &&
        !/^(collaboration|document|protocol|editor|\.\.\/types)\//.test(target)
      ) {
        violations.push(
          `${rel} -> ${target}: keep the browser kernel independent of server code`,
        );
      }
    }
    if (/^\s*export\s+default\b/m.test(body)) {
      violations.push(`${rel}: export default is forbidden by Google TS`);
    }
  }
  assert.deepEqual(violations, []);
});

test('Canvas public exports stay inside the browser-compatible kernel', async () => {
  const packageRoot = fileURLToPath(new URL('../', import.meta.url));
  const manifest = JSON.parse(
    await readFile(join(packageRoot, 'package.json'), 'utf8'),
  );
  for (const file of ['canvas-sources.md', 'infinite-canvas.txt']) {
    assert.ok(manifest.files.includes(file), file);
    await readFile(join(packageRoot, file), 'utf8');
  }
  const sharedPackages = new Set([
    '@tiptap/core',
    '@tiptap/extension-mention',
    '@tiptap/extension-text-align',
    '@tiptap/starter-kit',
    '@tiptap/y-tiptap',
    'fzstd',
    'yjs',
  ]);
  const pending = [];
  for (const [key, entry] of Object.entries(manifest.exports)) {
    if (key === './sync/server') {
      assert.equal(entry.default, './dist/server/hocuspocus.js');
      await readFile(resolve(packageRoot, entry.types), 'utf8');
      continue;
    }
    await readFile(resolve(packageRoot, entry.types), 'utf8');
    pending.push(resolve(packageRoot, entry.default));
  }

  const visited = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    const path = relative(packageRoot, file).split('\\').join('/');
    assert.match(
      path,
      /^dist\/(?:collaboration|document|protocol|editor(?:\/(?:infinite-canvas|react))?)\/[^/]+\.js$/,
    );

    const source = await readFile(file, 'utf8');
    const {importedFiles} = ts.preProcessFile(source, true, true);
    for (const {fileName} of importedFiles) {
      if (fileName.startsWith('./') || fileName.startsWith('../')) {
        pending.push(resolve(dirname(file), fileName));
      } else if (
        path.startsWith('dist/editor/react/') &&
        [
          'react',
          'react/jsx-runtime',
          'react-dom',
          'react-dom/client',
        ].includes(fileName)
      ) {
        continue;
      } else if (
        path === 'dist/editor/hocuspocus.js' &&
        fileName === '@hocuspocus/provider'
      ) {
        continue;
      } else if (path.startsWith('dist/editor/') && fileName === 'zod') {
        continue;
      } else {
        assert.ok(sharedPackages.has(fileName), `${path} imports ${fileName}`);
      }
    }
  }
});

test('canvas config validation and ConcurrencyGate enforce limits', () => {
  assert.throws(() => loadConfig({}), /RUNTIME_TOKEN_REQUIRED/);
  assert.throws(
    () =>
      loadConfig({
        GLOWLOOM_COLLAB_RUNTIME_TOKEN: 'a'.repeat(32),
        PORT: 'not-a-port',
      }),
    /INVALID_PORT/,
  );
  const cfg = loadConfig({
    GLOWLOOM_COLLAB_RUNTIME_TOKEN: 'a'.repeat(32),
    PORT: '4400',
    GLOWLOOM_CANVAS_MAX_CONCURRENT: '6',
  });
  assert.equal(cfg.port, 4400);
  assert.equal(cfg.maxConcurrent, 6);
  const configService = new ConfigService(cfg);
  assert.equal(configService.port, 4400);
  assert.equal(configService.maxConcurrent, 6);

  const gate = new ConcurrencyGate(2);
  const r1 = gate.tryAcquire();
  const r2 = gate.tryAcquire();
  assert.ok(r1);
  assert.ok(r2);
  assert.equal(gate.tryAcquire(), null);
  r1();
  r1(); // idempotent release
  assert.equal(gate.inFlight, 1);
  r2();
  assert.equal(gate.inFlight, 0);

  assert.deepEqual(classifyRuntimeError({code: 'BAD_NODE', definitive: true}), {
    code: 'BAD_NODE',
    definitive: true,
  });
  assert.deepEqual(classifyRuntimeError(new Error('boom')), {
    code: 'RUNTIME_UNAVAILABLE',
    definitive: false,
  });
});
