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
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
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
    if (filename === 'index.ts') {
      violations.push(`${rel}: handwritten barrel index.ts is forbidden`);
    }
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z]+)*\.ts$/.test(filename)) {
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
        ['collaboration', 'document', 'protocol'].includes(segments[0]) &&
        !/^(collaboration|document|protocol|\.\.\/types)\//.test(target)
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
  const sharedPackages = new Set([
    '@tiptap/core',
    '@tiptap/extension-mention',
    '@tiptap/extension-text-align',
    '@tiptap/starter-kit',
    '@tiptap/y-tiptap',
    'yjs',
  ]);
  const pending = [];
  for (const entry of Object.values(manifest.exports)) {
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
      /^dist\/(?:collaboration|document|protocol)\/[^/]+\.js$/,
    );

    const source = await readFile(file, 'utf8');
    const {importedFiles} = ts.preProcessFile(source, true, true);
    for (const {fileName} of importedFiles) {
      if (fileName.startsWith('./') || fileName.startsWith('../')) {
        pending.push(resolve(dirname(file), fileName));
      } else {
        assert.ok(sharedPackages.has(fileName), `${path} imports ${fileName}`);
      }
    }
  }
});

test('the wire boundary uses unknown types without asserting untrusted input', () => {
  const file = join(sourceRoot, 'protocol', 'wire.ts');
  const program = ts.createProgram([file], {
    strict: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
  });
  const source = program.getSourceFile(file);
  assert.ok(source);
  const checker = program.getTypeChecker();
  const assembler = source.statements.find(
    node => ts.isClassDeclaration(node) && node.name?.text === 'WireAssembler',
  );
  const accept = assembler?.members.find(
    node => ts.isMethodDeclaration(node) && node.name.getText() === 'accept',
  );
  assert.ok(accept);
  const signature = checker.getSignatureFromDeclaration(accept);
  assert.ok(signature);
  const [frame] = signature.parameters;
  assert.ok(frame);
  assert.equal(
    checker.getTypeOfSymbolAtLocation(frame, accept).flags,
    ts.TypeFlags.Unknown,
  );
  assert.equal(
    checker.getAwaitedType(checker.getReturnTypeOfSignature(signature))?.flags,
    ts.TypeFlags.Unknown,
  );

  function checkAssertions(node) {
    if (ts.isTypeAssertionExpression(node) || ts.isAsExpression(node)) {
      assert.equal(node.type.getText(source), 'const', node.getText(source));
    }
    ts.forEachChild(node, checkAssertions);
  }
  checkAssertions(source);
});

test('canvas config validation and shared HTTP/gRPC ConcurrencyGate enforce limits', () => {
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
