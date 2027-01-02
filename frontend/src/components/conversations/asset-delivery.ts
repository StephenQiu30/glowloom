import { isProjectID } from "@/components/projects/project";
import type { AssetKind } from "@/components/projects/project-definitions";
import { RequestError } from "@/lib/request";
import type { ScriptExcerpt } from "./use-conversation";

function check(valid: unknown): asserts valid {
  if (!valid) throw new RequestError("invalid_receipt");
}

export type AssetCandidate = { kind: AssetKind; title: string; node: string };
export function checkedNodes(
  draft: Record<string, unknown> | undefined,
  canvas: string,
  pin: ScriptExcerpt,
  episode?: string,
): AssetCandidate[] {
  const src = draft?.source as ScriptExcerpt | undefined;
  const stage = draft?.status === "staged";
  const rows = stage ? draft?.candidates : draft?.nodes;
  check(
    draft &&
      src &&
      Object.entries(pin).every(
        ([k, v]) => src[k as keyof ScriptExcerpt] === v,
      ) &&
      draft.canvas_id === canvas &&
      (stage
        ? isProjectID(episode) &&
          draft.episode_id === episode &&
          !src.version_span &&
          !src.episode_id &&
          !src.continuity &&
          !("nodes" in draft) &&
          !("commit_seq" in draft) &&
          !("content_revision" in draft)
        : (draft.status === "written" || draft.status === "reused") &&
          !("candidates" in draft)) &&
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.length <= 100,
  );
  const seen = new Set<string>();
  return rows.map((item, i) => {
    check(
      item &&
        typeof item === "object" &&
        (!stage || (item.position === i && !("node_id" in item))),
    );
    const { title, kind } = item;
    const node = stage ? item.candidate_id : item.node_id;
    check(
      isProjectID(node) &&
        !seen.has(node) &&
        typeof title === "string" &&
        title.trim() &&
        (kind === "character" || kind === "scene" || kind === "prop"),
    );
    seen.add(node);
    return { kind: kind === "scene" ? "location" : kind, title, node };
  });
}

// A staged receipt is scoped to a confirmed episode, never a navigation
// target. A missing or inconsistent binding cannot offer a write action.
export function stagedDelivery(
  snapshot: Pick<
    API.RunSnapshot,
    "state" | "manifest" | "events" | "session_id" | "root_run_id"
  >,
) {
  const payload = snapshot.events?.findLast(
    (e) => e.event_type === "run.completed",
  )?.payload;
  const draft = payload?.script_assets;
  const episode = snapshot.manifest?.studio_context?.episode_id;
  const pin = snapshot.manifest?.script_excerpt as ScriptExcerpt | undefined;
  if (
    !draft ||
    draft.status !== "staged" ||
    payload?.canvas_draft ||
    snapshot.state.status !== "completed" ||
    snapshot.manifest?.asset_delivery !== "library" ||
    !isProjectID(snapshot.session_id) ||
    !isProjectID(snapshot.root_run_id) ||
    !isProjectID(draft.canvas_id) ||
    !isProjectID(episode) ||
    !pin ||
    !isProjectID(pin.version_id) ||
    !isProjectID(pin.lineage_id) ||
    !isProjectID(pin.source_id) ||
    !Number.isSafeInteger(pin.start) ||
    !Number.isSafeInteger(pin.end) ||
    pin.start < 0 ||
    pin.end <= pin.start
  )
    return;
  try {
    return {
      canvas: draft.canvas_id,
      cards: checkedNodes(draft, draft.canvas_id, pin, episode),
    };
  } catch {
    return;
  }
}

export const assetRequestNotSent =
  "本次模型请求未发出。可切换解析模型后重试未完成的分集。";

// Old card receipts mention a canvas write. An episode breakdown only stages
// candidates. Keep messages identical in the conversation and the checklist
// without displaying arbitrary upstream text.
export function stagedAssetFailure(reason: unknown) {
  if (typeof reason === "string") {
    if (
      reason === "未返回可写入的卡片，请核对选文。" ||
      reason === "候选缺少有效说明，或与本集原文无法对应。请核对范围后重试。" ||
      reason === "无法核实分集原文。"
    )
      return reason;
    const message = reason.replace("未写入画布。", "本集未入库。");
    if (message === "模型没有返回完整的卡片 JSON，本集未入库。")
      return "模型返回的卡片格式不完整，本集未入库。";
    if (
      message ===
        "整批资产卡都无法与所选剧本中的名称或原句对应，本集未入库。请核对选文后重试。" ||
      /^(?:缺少有效的制作说明|卡片列表缺失或格式不符|返回了多余字段|卡片字段缺失、超长或格式不符|返回的卡片类型不在当前技能范围内|第 (?:[1-9][0-9]?|100) 张卡(?:的(?:标题|说明|类型|字段)格式不符|包含多余字段))，本集未入库。$/u.test(
        message,
      )
    )
      return message;
  }
  return "卡片格式或内容未通过校验，本集未入库。";
}
