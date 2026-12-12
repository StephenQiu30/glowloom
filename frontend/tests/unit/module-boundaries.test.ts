import { readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { expect, it } from "@jest/globals";
import ts from "typescript";

const root = resolve("src");
function violation(source: string, specifier: string) {
  if (!specifier.startsWith(".") && !specifier.startsWith("@/")) return;
  const target = relative(
    root,
    specifier.startsWith("@/")
      ? resolve(root, specifier.slice(2))
      : resolve(root, dirname(source), specifier),
  )
    .split(sep)
    .join("/");
  if (target.startsWith("../") && !target.startsWith("../public/"))
    return "跨服务依赖须使用公开包或生成的 API";
  if (source.startsWith("lib/") && /^(app|components|hooks)\//.test(target))
    return "共享逻辑不得依赖页面、组件或交互 Hook";
  if (source.startsWith("components/") && target.startsWith("app/"))
    return "组件不得依赖路由私有实现";
}

it("keeps application code inside the frontend and shared logic independent of views", () => {
  const errors: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const source = file.split(sep).join("/");
    if (!/\.tsx?$/.test(source) || source.startsWith("api/")) continue;
    const { importedFiles } = ts.preProcessFile(
      readFileSync(resolve(root, file), "utf8"),
      true,
      true,
    );
    for (const { fileName } of importedFiles) {
      const issue = violation(source, fileName);
      if (issue) errors.push(`${source} -> ${fileName}: ${issue}`);
    }
  }
  expect(errors).toEqual([]);
});

it("allows public Canvas exports but rejects deep relative imports and inverted dependencies", () => {
  expect(violation("lib/model.ts", "@glowloom/canvas/model")).toBeUndefined();
  expect(
    violation("lib/model.ts", "../../../canvas/src/document/model"),
  ).toBeDefined();
  expect(violation("lib/model.ts", "@/components/card")).toBeDefined();
  expect(violation("components/ui/tag.tsx", "../../app/private")).toBeDefined();
});
