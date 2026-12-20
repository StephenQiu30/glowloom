"use client";

import { useState } from "react";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
import {
  checkFlow,
  flowMethods,
  flowSource,
  type CreationFlow,
  type FlowNode,
} from "./creation-flow";

export function useCreationFlow(
  identity: string,
  canvas: CanvasMentionContext | undefined,
  skills: API.SkillVersion[],
  blocked: boolean,
) {
  const [stored, set] = useState<{ identity: string; flow: CreationFlow }>();
  const flow = stored?.identity === identity ? stored.flow : undefined;
  const methods = flowMethods(skills);
  const source = flowSource(canvas);
  const changed =
    flow &&
    (flow.source.canvas_id !== source?.canvas_id ||
      flow.source.revision !== source?.revision ||
      flow.source.commit_seq !== source?.commit_seq);
  const issue = blocked
    ? "请先移除其他技能或选区任务。"
    : !source
      ? "请等待画布同步。"
      : undefined;
  const error =
    flow &&
    (issue ??
      (changed
        ? "画布已变化，请重新核对流程。"
        : checkFlow(flow.nodes, methods)));
  return {
    methods,
    flow,
    error,
    issue,
    clear: () =>
      set((current) => (current?.identity === identity ? undefined : current)),
    apply: (nodes: FlowNode[]) => {
      if (!source || blocked) return;
      set({ identity, flow: { source, nodes: structuredClone(nodes) } });
    },
  };
}
export type FlowControl = ReturnType<typeof useCreationFlow>;
