/** @jest-environment node */

import { readFileSync, readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";

import { expect, it } from "@jest/globals";

const frontendRoot = resolve(import.meta.dirname, "../..");
const sourceRoot = resolve(frontendRoot, "src");

function runtimeImport(statement: ts.Statement): string | undefined {
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause?.isTypeOnly) return;
    const bindings = clause?.namedBindings;
    if (
      !clause?.name &&
      bindings &&
      ts.isNamedImports(bindings) &&
      bindings.elements.length > 0 &&
      bindings.elements.every((element) => element.isTypeOnly)
    )
      return;
    if (ts.isStringLiteral(statement.moduleSpecifier)) {
      return statement.moduleSpecifier.text;
    }
  }
  if (ts.isExportDeclaration(statement)) {
    const clause = statement.exportClause;
    if (
      statement.isTypeOnly ||
      (clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((element) => element.isTypeOnly))
    )
      return;
    if (
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return statement.moduleSpecifier.text;
    }
  }
}

function findCycles(graph: ReadonlyMap<string, readonly string[]>) {
  const seen = new Set<string>();
  const active = new Set<string>();
  const cycles: string[] = [];

  function visit(file: string) {
    if (active.has(file)) {
      const stack = [...active];
      cycles.push(
        [...stack.slice(stack.indexOf(file)), file]
          .map((member) => relative(sourceRoot, member))
          .join(" -> "),
      );
      return;
    }
    if (seen.has(file)) return;
    active.add(file);
    for (const dependency of graph.get(file) ?? []) visit(dependency);
    active.delete(file);
    seen.add(file);
  }

  for (const file of graph.keys()) visit(file);
  return cycles;
}

it("前端静态运行时导入保持无环", () => {
  const config = ts.readConfigFile(
    resolve(frontendRoot, "tsconfig.json"),
    ts.sys.readFile,
  );
  expect(config.error).toBeUndefined();
  const { options, errors } = ts.convertCompilerOptionsFromJson(
    config.config.compilerOptions,
    frontendRoot,
  );
  expect(errors).toEqual([]);
  const cache = ts.createModuleResolutionCache(
    frontendRoot,
    (name) => name,
    options,
  );
  const files = readdirSync(sourceRoot, {
    recursive: true,
    withFileTypes: true,
  })
    .filter(
      (file) =>
        file.isFile() &&
        /\.(?:[mc]?[jt]s|[jt]sx)$/.test(file.name) &&
        !/\.d\.[mc]?ts$/.test(file.name),
    )
    .map((file) => resolve(file.parentPath, file.name))
    .sort();
  expect(files.length).toBeGreaterThan(0);
  const graph = new Map<string, string[]>(files.map((file) => [file, []]));

  for (const [file, dependencies] of graph) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
    );
    for (const statement of source.statements) {
      const specifier = runtimeImport(statement);
      if (
        !specifier ||
        (!specifier.startsWith(".") && !specifier.startsWith("@/"))
      )
        continue;
      const resolved = ts.resolveModuleName(
        specifier,
        file,
        options,
        ts.sys,
        cache,
      ).resolvedModule;
      if (resolved && graph.has(resolved.resolvedFileName)) {
        dependencies.push(resolved.resolvedFileName);
      }
    }
  }

  expect(findCycles(graph)).toEqual([]);
});
