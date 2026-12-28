import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

import {expect, it} from '@jest/globals';

const sourceRoot = fileURLToPath(new URL('../src/', import.meta.url));

const allowedDependencies = new Map<string, readonly string[]>([
  [
    'main.ts',
    [
      'app.module.ts',
      'gateway-app.module.ts',
      'common',
      'config',
      'generated',
      'infrastructure',
      'modules',
    ],
  ],
  ['app.module.ts', ['infrastructure', 'modules']],
  ['gateway-app.module.ts', ['infrastructure', 'modules']],
  ['config', []],
  ['generated', []],
  ['infrastructure', ['config', 'generated']],
  ['common', ['infrastructure']],
  ['modules', ['common', 'config', 'generated', 'infrastructure']],
]);

const driverOwners = new Map([
  ['pg', 'postgres'],
  ['ioredis', 'redis'],
  ['undici', 'http'],
  ['@prisma/adapter-pg', 'prisma'],
  ['@prisma/client', 'prisma'],
  ['@modelcontextprotocol/sdk', 'go-business'],
  ['langfuse', 'observability'],
]);

const allowedRoleSuffixes = [
  '.policy.ts',
  '.factory.ts',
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
  '.tokens.ts',
];

const kebabFilePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9-]+)?\.ts$/;

function moduleOf(file: string): string {
  return file.split(path.sep)[0] ?? '';
}

function hasValidNestRoleNaming(file: string): boolean {
  if (file === 'main.ts') {
    return true;
  }
  const base = path.basename(file);
  if (base === 'index.ts') {
    return false;
  }
  if (!kebabFilePattern.test(base)) {
    return false;
  }
  return allowedRoleSuffixes.some(suffix => base.endsWith(suffix));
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

it('enforces NestJS 5-layer boundaries, kebab-case role naming, and banned legacy SDKs', () => {
  const files = readdirSync(sourceRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.endsWith('.ts'))
    .sort();
  expect(files.length).toBeGreaterThan(0);
  const importsByFile = new Map<string, string[]>(
    files.map(file => [file, []]),
  );
  const violations: string[] = [];
  const featureImports = new Map<string, Set<string>>();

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
    const {importedFiles} = ts.preProcessFile(source, true, true);
    for (const {fileName} of importedFiles) {
      if (
        fileName === 'ai' ||
        fileName.startsWith('@ai-sdk/') ||
        fileName.startsWith('@temporalio/') ||
        fileName === '@earendil-works/pi-agent-core' ||
        fileName.startsWith('@earendil-works/pi-agent-core/') ||
        fileName === '@grpc/grpc-js' ||
        fileName === '@grpc/proto-loader' ||
        fileName === '@nestjs/microservices'
      ) {
        violations.push(
          `${file} -> ${fileName}: Vercel AI SDK, Temporal, gRPC, and bare pi-agent-core have been removed; use Fastify HTTP+SSE, @earendil-works/pi-ai, and @earendil-works/pi-durable Harness`,
        );
      }
      if (
        file.endsWith('.policy.ts') &&
        !fileName.startsWith('@/') &&
        !fileName.startsWith('.') &&
        fileName !== 'zod'
      ) {
        violations.push(
          `${file} -> ${fileName}: keep policy decisions independent of runtime clients`,
        );
      }
      for (const [driver, directory] of driverOwners) {
        if (
          (fileName === driver || fileName.startsWith(driver + '/')) &&
          !file.startsWith(`infrastructure/${directory}/`)
        ) {
          violations.push(
            `${file}: import ${driver} only in infrastructure/${directory}/`,
          );
        }
      }
      if (fileName.startsWith('.')) {
        violations.push(
          `${file} -> ${fileName}: use @/ root path alias instead of relative import`,
        );
        continue;
      }
      if (!fileName.startsWith('@/')) continue;
      const target = fileName
        .slice(2)
        .replace(/\.js$/, '.ts')
        .split('/')
        .join(path.sep);
      if (!importsByFile.has(target)) {
        violations.push(
          `${file} -> ${fileName}: @/ import must resolve inside src`,
        );
        continue;
      }
      if (
        (file === 'gateway-app.module.ts' ||
          file === 'modules/transport/gateway-transport.module.ts') &&
        (target.startsWith('modules/session/') ||
          target.startsWith('modules/skill/') ||
          target.startsWith('modules/governance/') ||
          target.startsWith('modules/harness/') ||
          target.startsWith('modules/orchestration/') ||
          target.startsWith('modules/context/') ||
          target.startsWith('modules/pi/') ||
          target.endsWith('agent-runtime.controller.ts'))
      ) {
        violations.push(
          `${file} -> ${target}: standalone AI Gateway must not depend on conversational Agent modules`,
        );
      }
      if (
        owner === 'modules' &&
        (file.startsWith('modules/harness/') ||
          file.startsWith('modules/gateway/')) &&
        (target.startsWith('modules/agent/') ||
          target.startsWith('modules/delivery/') ||
          target.startsWith('modules/orchestration/') ||
          target.startsWith('modules/session/') ||
          target.startsWith('modules/evals/') ||
          target.startsWith('modules/governance/') ||
          /(?:canvas|storyboard|episode)/i.test(path.basename(target)))
      ) {
        violations.push(
          `${file} -> ${target}: modules/harness and modules/gateway must stay domain-free general-purpose platform layers`,
        );
      }
      if (
        owner === 'modules' &&
        (target.startsWith('generated/prisma/') ||
          target.startsWith('infrastructure/prisma/')) &&
        !file.endsWith('.repository.ts') &&
        !file.endsWith('.module.ts')
      ) {
        violations.push(
          `${file} -> ${target}: access Prisma through a repository; only modules may wire the client`,
        );
      }
      if (
        file.endsWith('.policy.ts') &&
        (target.startsWith('infrastructure/') ||
          target.startsWith('generated/') ||
          /\.(service|client|repository|module|controller)\.ts$/.test(target))
      ) {
        violations.push(
          `${file} -> ${target}: pass facts into policies through the application service`,
        );
      }
      imports.push(target);
      // Separate files can still create a feature cycle, including through type-only imports.
      if (owner === 'modules' && moduleOf(target) === 'modules') {
        const from = file.split(path.sep)[1]!;
        const to = target.split(path.sep)[1]!;
        if (from !== to) {
          const edges = featureImports.get(from) ?? new Set<string>();
          edges.add(to);
          featureImports.set(from, edges);
        }
      }
      const dependency = moduleOf(target);
      if (owner !== dependency && !allowed.includes(dependency)) {
        violations.push(`${file} -> ${target}: disallowed module dependency`);
      }
    }
  }

  expect(violations).toEqual([]);
  expect(findCycles(importsByFile)).toEqual([]);
  const features = new Map(
    [...featureImports].map(([key, edges]) => [key, [...edges]]),
  );
  expect(findCycles(features)).toEqual([]);
});

it('forbids hardcoded business Skill names across all runtime source files', () => {
  const skillsRoot = fileURLToPath(
    new URL('../resources/skills/', import.meta.url),
  );
  const forbiddenSkillNames = new Set([
    ...readdirSync(skillsRoot, {withFileTypes: true})
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name),
    // Deleted legacy skill names that must never reappear in runtime code.
    'episode-script-analysis',
    'chapter-asset-extraction',
  ]);
  const files = readdirSync(sourceRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.endsWith('.ts') && !file.startsWith('generated/'))
    .sort();
  const violations: string[] = [];

  for (const file of files) {
    const source = readFileSync(path.join(sourceRoot, file), 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        forbiddenSkillNames.has(node.text)
      ) {
        const {line} = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(
          `${file}:${line + 1}: hardcoded business skill name "${node.text}" — read metadata from SKILL.md runtime instead`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  expect(violations).toEqual([]);
});

it('forbids hardcoded model-family window guesses in context modules', () => {
  const forbiddenModelLiterals = new Set([
    'gemini',
    'claude',
    'gpt-5',
    'gpt-6',
    'doubao',
    'deepseek',
    'qwen',
  ]);
  const files = readdirSync(sourceRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.startsWith('modules/context/') && file.endsWith('.ts'))
    .sort();
  const violations: string[] = [];

  for (const file of files) {
    const source = readFileSync(path.join(sourceRoot, file), 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        forbiddenModelLiterals.has(node.text.toLowerCase())
      ) {
        const {line} = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(
          `${file}:${line + 1}: hardcoded model family "${node.text}" — resolve from @earendil-works/pi-ai catalog or Go release config`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  expect(violations).toEqual([]);
});

it('enforces unique, semantic filenames without doc numbers or temporal prefixes', () => {
  const testsRoot = fileURLToPath(new URL('./', import.meta.url));
  const srcFiles = readdirSync(sourceRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.endsWith('.ts') && !file.startsWith('generated/'))
    .sort();
  const testFiles = readdirSync(testsRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.endsWith('.ts'))
    .sort();

  const violations: string[] = [];
  const forbiddenPattern =
    /(?:^|-)(?:design\d+|legacy|old|new|temp|tmp|v\d+)(?=[-._])/i;

  const byBasename = new Map<string, string[]>();
  for (const file of srcFiles) {
    const base = path.basename(file);
    if (forbiddenPattern.test(base)) {
      violations.push(
        `src/${file}: use a domain-semantic filename without doc numbers or temporal markers`,
      );
    }
    if (file.startsWith('modules/')) {
      const list = byBasename.get(base) ?? [];
      list.push(file);
      byBasename.set(base, list);
    }
  }
  for (const [base, paths] of byBasename) {
    if (paths.length > 1) {
      violations.push(
        `duplicate module filename "${base}": ${paths.join(', ')}`,
      );
    }
  }
  for (const file of testFiles) {
    const base = path.basename(file);
    if (forbiddenPattern.test(base)) {
      violations.push(
        `tests/${file}: use a domain-semantic test filename without doc numbers or temporal markers`,
      );
    }
  }

  expect(violations).toEqual([]);
});

it('forbids relative imports across src/ and tests/ TypeScript files', () => {
  const testsRoot = fileURLToPath(new URL('./', import.meta.url));
  const srcSet = new Set(
    readdirSync(sourceRoot, {encoding: 'utf8', recursive: true})
      .filter(file => file.endsWith('.ts'))
      .map(file => file.split(path.sep).join('/')),
  );
  const testFiles = readdirSync(testsRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.endsWith('.ts'))
    .sort();
  const testSet = new Set(
    testFiles.map(file => file.split(path.sep).join('/')),
  );
  const violations: string[] = [];

  for (const file of testFiles) {
    const source = readFileSync(path.join(testsRoot, file), 'utf8');
    const {importedFiles} = ts.preProcessFile(source, true, true);
    for (const {fileName} of importedFiles) {
      if (fileName.startsWith('.')) {
        violations.push(
          `tests/${file} -> ${fileName}: use @/ or @tests/ root path alias instead of relative import`,
        );
      } else if (fileName.startsWith('@/')) {
        const target = fileName.slice(2).replace(/\.js$/, '.ts');
        if (!srcSet.has(target)) {
          violations.push(
            `tests/${file} -> ${fileName}: @/ import must resolve inside src`,
          );
        }
      } else if (fileName.startsWith('@tests/')) {
        const target = fileName.slice('@tests/'.length).replace(/\.js$/, '.ts');
        if (!testSet.has(target)) {
          violations.push(
            `tests/${file} -> ${fileName}: @tests/ import must resolve inside tests`,
          );
        }
      }
    }
  }

  expect(violations).toEqual([]);
});

it('centralizes glowloom_ tool prefix handling and forbids hardcoded vendor default models in config', () => {
  const files = readdirSync(sourceRoot, {encoding: 'utf8', recursive: true})
    .filter(file => file.endsWith('.ts') && !file.startsWith('generated/'))
    .sort();
  const violations: string[] = [];
  const prefixOwner = 'modules/tool-calling/tool-capability.policy.ts';
  const vendorModelPattern =
    /^(?:gpt-|claude-|gemini-|doubao-|deepseek-|qwen)/i;

  for (const file of files) {
    const normalized = file.split(path.sep).join('/');
    const source = readFileSync(path.join(sourceRoot, file), 'utf8');
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (normalized !== prefixOwner) {
        if (
          (ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node)) &&
          node.text.includes('glowloom_')
        ) {
          const {line} = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(
            `${normalized}:${line + 1}: hardcoded glowloom_ tool prefix "${node.text}" — use canonicalToolName / findToolByCanonicalName / prefixedToolName from tool-capability.policy.ts`,
          );
        } else if (
          ts.isRegularExpressionLiteral(node) &&
          node.text.includes('glowloom_')
        ) {
          const {line} = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(
            `${normalized}:${line + 1}: hardcoded glowloom_ regex ${node.text} — use canonicalToolName from tool-capability.policy.ts`,
          );
        }
      }
      if (
        normalized.startsWith('config/') &&
        (ts.isStringLiteral(node) ||
          ts.isNoSubstitutionTemplateLiteral(node)) &&
        vendorModelPattern.test(node.text)
      ) {
        const {line} = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(
          `${normalized}:${line + 1}: hardcoded vendor model "${node.text}" in config — resolve model_key from release catalog or explicit env`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  expect(violations).toEqual([]);
});
