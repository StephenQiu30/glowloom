import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { expect, it } from '@jest/globals';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));

const allowedDependencies = new Map<string, readonly string[]>([
  [
    'main.ts',
    [
      'app.module.ts',
      'common',
      'config',
      'generated',
      'infrastructure',
      'modules',
    ],
  ],
  ['app.module.ts', ['infrastructure', 'modules']],
  ['config', []],
  ['generated', []],
  ['infrastructure', ['config', 'generated']],
  ['common', ['infrastructure']],
  ['modules', ['common', 'config', 'generated', 'infrastructure']],
]);

const allowedRoleSuffixes = [
  '.module.ts',
  '.controller.ts',
  '.service.ts',
  '.repository.ts',
  '.provider.ts',
  '.adapter.ts',
  '.middleware.ts',
  '.guard.ts',
  '.pipe.ts',
  '.filter.ts',
  '.interceptor.ts',
  '.store.ts',
  '.client.ts',
  '.types.ts',
  '.errors.ts',
  '.contracts.ts',
  '.workflow.ts',
  '.loader.ts',
  '.parser.ts',
  '.resolver.ts',
  '.helper.ts',
  '.runtime.ts',
  '.bundler.ts',
  '.config.ts',
  '.cli.ts',
];

const kebabFilePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9-]+)?\.ts$/;

function moduleOf(file: string): string {
  return file.split(path.sep)[0] ?? '';
}

function hasValidNestRoleNaming(file: string): boolean {
  if (file === 'main.ts' || file === 'common/tokens.ts') {
    return true;
  }
  const base = path.basename(file);
  if (base === 'index.ts') {
    return false;
  }
  if (!kebabFilePattern.test(base)) {
    return false;
  }
  return allowedRoleSuffixes.some((suffix) => base.endsWith(suffix));
}

function findCycles(importsByFile: ReadonlyMap<string, readonly string[]>) {
  const visited = new Set<string>();
  const active = new Set<string>();
  const cycles: string[] = [];

  function visit(file: string) {
    if (active.has(file)) {
      const trail = [...active];
      cycles.push([...trail.slice(trail.indexOf(file)), file].join(' -> '));
      return;
    }
    if (visited.has(file)) return;
    active.add(file);
    for (const imported of importsByFile.get(file) ?? []) visit(imported);
    active.delete(file);
    visited.add(file);
  }

  for (const file of importsByFile.keys()) visit(file);
  return cycles;
}

it('enforces NestJS 5-layer boundaries, kebab-case role naming, and Temporal sandbox purity', () => {
  const files = readdirSync(sourceRoot, { encoding: 'utf8', recursive: true })
    .filter((file) => file.endsWith('.ts'))
    .sort();
  expect(files.length).toBeGreaterThan(0);
  const importsByFile = new Map<string, string[]>(
    files.map((file) => [file, []]),
  );
  const violations: string[] = [];

  for (const [file, imports] of importsByFile) {
    const owner = moduleOf(file);
    if (owner === 'generated') {
      continue;
    }
    if (!hasValidNestRoleNaming(file)) {
      violations.push(
        `${file}: must use kebab-case with an explicit NestJS/Google TS role suffix (no bare names or index.ts barrels)`,
      );
    }
    const allowed = allowedDependencies.get(owner);
    if (!allowed) {
      violations.push(
        `${file}: unexpected top-level directory "${owner}" (must live under config/, common/, infrastructure/, or modules/)`,
      );
      continue;
    }
    const source = readFileSync(path.join(sourceRoot, file), 'utf8');
    const { importedFiles } = ts.preProcessFile(source, true, true);
    const isTemporalWorkflow = file.includes('/temporal/workflows/');
    for (const { fileName } of importedFiles) {
      if (
        isTemporalWorkflow &&
        (fileName.startsWith('@nestjs/') ||
          fileName === 'reflect-metadata' ||
          fileName === 'undici' ||
          fileName === 'pg' ||
          fileName === 'ioredis' ||
          fileName === '@prisma/client' ||
          fileName === '@prisma/adapter-pg' ||
          fileName.includes('generated/prisma'))
      ) {
        violations.push(
          `${file} -> ${fileName}: Temporal workflow sandbox must stay free of NestJS and I/O`,
        );
      }
      if (!fileName.startsWith('.')) continue;
      const target = path
        .join(path.dirname(file), fileName)
        .replace(/\.js$/, '.ts');
      if (!importsByFile.has(target)) {
        violations.push(
          `${file} -> ${fileName}: local import must resolve inside src`,
        );
        continue;
      }
      imports.push(target);
      const dependency = moduleOf(target);
      if (owner !== dependency && !allowed.includes(dependency)) {
        violations.push(`${file} -> ${target}: disallowed module dependency`);
      }
    }
  }

  expect(violations).toEqual([]);
  expect(findCycles(importsByFile)).toEqual([]);
});
