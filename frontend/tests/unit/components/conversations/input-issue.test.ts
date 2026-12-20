import { expect, it } from "@jest/globals";
import { inputIssue } from "@/components/conversations/input-issue";
it("已过期的目标要求重选，暂时性读取失败才提示重试", () => {
  expect(
    inputIssue({ kind: "script", problem: "changed", message: "未授权的原文" }),
  ).toEqual({
    description: "剧本选段已变更，请重新选择当前版本。",
    retry: false,
  });
  expect(
    inputIssue({ kind: "project", problem: "missing" })?.description,
  ).toContain("没有匹配");
  expect(inputIssue({ kind: "selection", problem: "timeout" })).toEqual({
    description: "画布选区读取超时，请稍后重试。",
    retry: true,
  });
  expect(inputIssue({ kind: "material", problem: "denied" })?.retry).toBe(
    false,
  );
  expect(inputIssue({ kind: "destination", problem: "denied" })).toEqual({
    description: "目标画布当前不可访问，请核对权限。",
    retry: false,
  });
  for (const value of [
    null,
    {},
    { kind: "__proto__", problem: "changed" },
    { kind: "project", problem: "constructor" },
    { kind: "private", problem: "denied" },
  ])
    expect(inputIssue(value)).toBeUndefined();
});
