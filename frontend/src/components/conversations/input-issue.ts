const inputs = {
  destination: "目标画布",
  selection: "画布选区",
  references: "引用的画布节点",
  shot: "所选分镜",
  script: "剧本选段",
  project: "项目原文",
  material: "参考素材或引用消息",
  method: "所选方法的项目资料",
} as const;
const problems = {
  invalid: "的版本或范围不完整，请重新选择。",
  changed: "已变更，请重新选择当前版本。",
  denied: "当前不可访问，请核对权限。",
  unavailable: "暂时无法核实，请检查来源或稍后重试。",
  timeout: "读取超时，请稍后重试。",
  missing: "没有匹配结果，请核对来源后重新选择。",
} as const;
export function inputIssue(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("kind" in value) ||
    !("problem" in value)
  )
    return;
  const { kind, problem } = value;
  if (
    typeof kind !== "string" ||
    !Object.hasOwn(inputs, kind) ||
    typeof problem !== "string" ||
    !Object.hasOwn(problems, problem)
  )
    return;
  return {
    description:
      inputs[kind as keyof typeof inputs] +
      problems[problem as keyof typeof problems],
    retry: problem === "timeout" || problem === "unavailable",
  };
}
