import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import { expect, it } from '@jest/globals';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));

const allowedDependencies = new Map<string, readonly string[]>([
  [
    'server.ts',
    [
      'business',
      'config.ts',
      'database',
      'mastra',
      'observability',
      'pi',
      'sessions',
      'skills',
      'temporal',
      'transport',
    ],
  ],
  [
    'main.ts',
    [
      'app.module.ts',
      'business',
      'config.ts',
      'database',
      'generated',
      'mastra',
      'modules',
      'observability',
      'pi',
      'sessions',
      'skills',
      'temporal',
    ],
  ],
  ['app.module.ts', ['infrastructure', 'modules']],
  ['config.ts', []],
  ['generated', []],
  ['common', ['infrastructure', 'sessions', 'transport']],
  ['infrastructure', []],
  [
    'modules',
    [
      'business',
      'common',
      'config.ts',
      'database',
      'generated',
      'infrastructure',
      'pi',
      'sessions',
      'skills',
    ],
  ],
  ['business', ['infrastructure']],
  ['database', []],
  ['mastra', ['business', 'config.ts', 'database', 'observability', 'skills']],
  ['observability', ['config.ts']],
  ['pi', ['business', 'mastra', 'observability', 'skills']],
  [
    'sessions',
    [
      'business',
      'database',
      'mastra',
      'modules',
      'observability',
      'pi',
      'skills',
      'temporal',
    ],
  ],
  ['skills', ['business', 'config.ts']],
  ['temporal', ['modules']],
  ['transport', ['business', 'sessions']],
]);

function moduleOf(file: string): string {
  return file.split(path.sep)[0] ?? '';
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

it('keeps Agent imports within the service, enforces dependency direction, and isolates Temporal workflows from NestJS/IO', () => {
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
    const allowed = allowedDependencies.get(owner);
    if (!allowed) {
      violations.push(`${file}: declare the module's dependency direction`);
      continue;
    }
    const source = readFileSync(path.join(sourceRoot, file), 'utf8');
    const { importedFiles } = ts.preProcessFile(source, true, true);
    const isTemporalWorkflow =
      file === 'temporal/workflows.ts' || file.includes('/temporal/workflows/');
    for (const { fileName } of importedFiles) {
      if (
        isTemporalWorkflow &&
        (fileName.startsWith('@nestjs/') ||
          fileName === 'reflect-metadata' ||
          fileName === 'undici' ||
          fileName === 'pg' ||
          fileName === 'kysely')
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
