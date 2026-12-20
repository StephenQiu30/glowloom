import type { CanvasMentionContext } from "@/components/generation/reference-source";

export type FlowNode = {
  id: string;
  title: string;
  task: string;
  skill: string;
  digest: string;
  after: string[];
};
export type CreationFlow = {
  source: { canvas_id: string; revision: string; commit_seq: string };
  nodes: FlowNode[];
};

export function flowSource(canvas?: CanvasMentionContext) {
  if (
    !canvas?.synced ||
    !/^(0|[1-9]\d*)$/.test(canvas.revision) ||
    !/^(0|[1-9]\d*)$/.test(canvas.commitSeq)
  )
    return;
  return {
    canvas_id: canvas.canvasID,
    revision: canvas.revision,
    commit_seq: canvas.commitSeq,
  };
}

export function flowMethods(skills: API.SkillVersion[]) {
  return skills.filter(
    (s) =>
      s.enabled &&
      s.flow_eligible &&
      s.builtin_name &&
      s.resource_hash &&
      s.entries?.includes("canvas"),
  );
}

export function readFlowNodes(value: unknown): FlowNode[] | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    !("nodes" in value) ||
    !Array.isArray(value.nodes) ||
    !value.nodes.length ||
    value.nodes.length > 6
  )
    return;
  const nodes: FlowNode[] = [];
  for (const row of value.nodes as unknown[]) {
    if (!row || typeof row !== "object") return;
    const { id, title, task, skill, digest, after } = row as Record<
      string,
      unknown
    >;
    if (
      typeof id !== "string" ||
      !/^[a-z][a-z0-9_-]{0,39}$/.test(id) ||
      typeof title !== "string" ||
      typeof task !== "string" ||
      typeof skill !== "string" ||
      typeof digest !== "string" ||
      !Array.isArray(after) ||
      after.length > 5 ||
      !after.every((v: unknown) => typeof v === "string")
    )
      return;
    nodes.push({
      id,
      title,
      task,
      skill,
      digest,
      after: [...after] as string[],
    });
  }
  return nodes;
}

export function checkFlow(nodes: FlowNode[], methods: API.SkillVersion[]) {
  if (!nodes.length || nodes.length > 6) return "请设置 1 至 6 个步骤。";
  const steps = new Map(nodes.map((s) => [s.id, s]));
  if (steps.size !== nodes.length) return "有重复步骤。";
  const order = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string): boolean {
    if (order.has(id)) return true;
    const node = steps.get(id);
    if (!node || visiting.has(id)) return false;
    visiting.add(id);
    if (!node.after.every(visit)) return false;
    visiting.delete(id);
    order.add(id);
    return true;
  }
  let delivery: string | undefined;
  for (const [i, node] of nodes.entries()) {
    const method = methods.find(
      (s) => s.builtin_name === node.skill && s.resource_hash === node.digest,
    );
    if (!method) return `请为第 ${i + 1} 步重新选择可用方法。`;
    if (
      !node.title.trim() ||
      !node.task.trim() ||
      node.title.length > 80 ||
      node.task.length > 2000
    )
      return `请补全第 ${i + 1} 步的名称和任务。`;
    if (!visit(node.id) || new Set(node.after).size !== node.after.length)
      return "请检查重复、缺失或循环的前置步骤。";
    if (
      method.required_input === "single_image_flow" ||
      method.delivery_kind === "canvas-cards" ||
      method.delivery_kind === "canvas-scene"
    ) {
      if (delivery) return "流程只允许一个最终交付步骤。";
      delivery = node.id;
    }
  }
  if (delivery) {
    const connected = new Set(nodes.flatMap((n) => n.after));
    if (nodes.some((n) => connected.has(n.id) === (n.id === delivery)))
      return "请把所有分支连接到最后的交付步骤。";
  }
}
