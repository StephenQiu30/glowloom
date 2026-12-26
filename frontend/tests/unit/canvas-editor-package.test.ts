/** @jest-environment node */

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import ts from "typescript";

import { describe, expect, it } from "@jest/globals";

const require = createRequire(import.meta.url);
const root = resolve(import.meta.dirname, "../../..");

const frontendRoot = resolve(root, "frontend");
const editorRoot = resolve(frontendRoot, "src/components/canvas-editor");
const editorEntry = resolve(editorRoot, "editor/canvas-editor.tsx");

describe("Canvas 编辑器归属与运行时边界", () => {
  it.each(["frontend", "canvas"])(
    "%s 的锁文件不允许引入 tldraw SDK",
    (service) => {
      const lock = readFileSync(
        resolve(root, service, "pnpm-lock.yaml"),
        "utf8",
      );
      expect(lock).not.toMatch(
        /(?:^|[\s'"/(])(?:@tldraw\/[^\s'":@]+|tldraw)(?=[@'":])/m,
      );
    },
  );

  it("安装包和前端公开目录保留相同的画布许可和源码对照", () => {
    const pkg = resolve(dirname(require.resolve("@glowloom/canvas")), "../..");
    for (const file of ["canvas-sources.md", "infinite-canvas.txt"]) {
      const source = readFileSync(resolve(root, "canvas", file), "utf8");
      expect(readFileSync(resolve(pkg, file), "utf8")).toBe(source);
      expect(
        readFileSync(resolve(frontendRoot, "public/licenses", file), "utf8"),
      ).toBe(source);
    }
  });

  it.each([
    ["three", "Three.js", "three-MIT.txt"],
    ["mediabunny", "mediabunny", "mediabunny-MPL-2.0.txt"],
    [
      "@plussub/srt-vtt-parser",
      "@plussub/srt-vtt-parser",
      "plussub-srt-vtt-parser-MIT.txt",
    ],
  ])("导演台和剪辑器分发的 %s 许可与安装版本一致", (dependency, name, file) => {
    const installed = resolve(frontendRoot, "node_modules", dependency);
    const { version } = JSON.parse(
      readFileSync(resolve(installed, "package.json"), "utf8"),
    );
    const notice = readFileSync(
      resolve(frontendRoot, "public/THIRD_PARTY_NOTICES.md"),
      "utf8",
    )
      .split("\n\n")
      .find((entry) => entry.includes("/licenses/" + file));
    expect(notice).toContain(name + " " + version);
    expect(
      readFileSync(resolve(frontendRoot, "public/licenses", file)),
    ).toEqual(readFileSync(resolve(installed, "LICENSE")));
  });

  it("协作服务与浏览器编辑器使用分开的编译入口", () => {
    const config = JSON.parse(
      readFileSync(resolve(root, "canvas/tsconfig.json"), "utf8"),
    );
    expect(config.include).toEqual(["src"]);
    expect(require.resolve("@glowloom/canvas")).toMatch(/editor\/sdk\.js$/);
  });

  it("编辑器与宿主复用 React、Tiptap、ProseMirror 和 Yjs 实例", () => {
    const sdkRequire = createRequire(require.resolve("@glowloom/canvas"));
    for (const dep of ["react", "react-dom", "yjs"]) {
      expect(sdkRequire.resolve(dep)).toBe(require.resolve(dep));
    }
    const editorRequire = createRequire(editorEntry);
    for (const dependency of [
      "react",
      "react-dom",
      "@tiptap/core",
      "@tiptap/pm/state",
      "yjs",
    ]) {
      expect(editorRequire.resolve(dependency)).toBe(
        require.resolve(dependency),
      );
    }
  });

  it("浏览器源码只通过宿主边界接入应用，不能导入页面或服务端入口", () => {
    const manifest = JSON.parse(
      readFileSync(resolve(frontendRoot, "package.json"), "utf8"),
    );
    const dependencies = {
      ...manifest.dependencies,
      ...manifest.peerDependencies,
    };
    const files = readdirSync(editorRoot, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
      .map((entry) => resolve(entry.parentPath, entry.name));
    expect(files.length).toBeGreaterThan(200);
    for (const file of files) {
      const source = ts.createSourceFile(
        file,
        readFileSync(file, "utf8"),
        ts.ScriptTarget.Latest,
        true,
      );
      const visit = (node: ts.Node) => {
        const moduleSpecifier =
          ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
            ? node.moduleSpecifier
            : ts.isCallExpression(node) &&
                node.expression.kind === ts.SyntaxKind.ImportKeyword
              ? node.arguments[0]
              : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
                ? node.argument.literal
                : undefined;
        if (moduleSpecifier && ts.isStringLiteral(moduleSpecifier)) {
          const specifier = moduleSpecifier.text;
          if (specifier.startsWith("@public/")) {
            const assetRoot = resolve(frontendRoot, "public");
            const asset = resolve(
              assetRoot,
              specifier.slice("@public/".length),
            );
            expect(relative(assetRoot, asset).startsWith("..")).toBe(false);
            expect(existsSync(asset)).toBe(true);
          } else if (
            !specifier.startsWith(".") &&
            !specifier.startsWith("@/")
          ) {
            const dependency = specifier.startsWith("@")
              ? specifier.split("/").slice(0, 2).join("/")
              : specifier.split("/")[0];
            expect(dependencies[dependency]).toBeTruthy();
          }
          expect(specifier).not.toMatch(
            /^(?:@\/(?:app|server)\/|node:|@nestjs\/|fastify|reflect-metadata|server-only)/,
          );
          if (specifier.startsWith(".")) {
            const path = relative(
              resolve(frontendRoot, "src"),
              resolve(dirname(file), specifier),
            );
            expect(path.startsWith("..") || isAbsolute(path)).toBe(false);
            expect(path).not.toMatch(/^(?:app|server)\//);
          }
          expect(specifier.startsWith("@glowloom/canvas/")).toBe(false);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  });
});
