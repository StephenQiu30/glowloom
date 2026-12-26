import type { ConversationStreamingState } from "./conversation-state";

// The active attempt comes from the run owner. Never infer it from the status
// alone (workflows, approvals and read-only runs cannot consume plain text).
export function inputAttempt(run?: API.RunSnapshot) {
  if (!run || run.state.status !== "running" || !run.execution_available)
    return;
  const edge = run.events?.findLast(
    ({ event_type }) =>
      event_type === "run.input.opened" || event_type === "run.input.closed",
  );
  if (
    edge?.event_type === "run.input.opened" &&
    typeof edge.payload.attempt === "string"
  )
    return edge.payload.attempt;
}

// Render only locally authored labels. Do not expose arbitrary MCP names,
// arguments, references or response bodies to the conversation.
const activities = new Map([
  ["studio_status", "核对制作进度"],
  ["web_search", "搜索公开资料"],
  ["web_fetch", "阅读网页摘录"],
  ["canvas_inspect", "核对画布"],
  ["canvas_list", "查看画布列表"],
  ["canvas_get", "读取画布"],
  ["canvas_read_guide", "查阅画布说明"],
  ["canvas_create_scene", "创建画布节点"],
  ["canvas_patch_nodes", "更新原节点"],
  ["canvas_selection_read", "读取选中内容"],
  ["media_reference_inspect", "查看参考素材"],
  ["media_list", "查找素材"],
  ["subject_list", "查找主体"],
  ["subject_get", "查看主体"],
  ["catalog_models", "查询可用模型"],
  ["script_sources", "查阅剧本素材"],
  ["read_project_evidence", "查阅项目原文"],
  ["search_project_evidence", "检索项目资料"],
  ["skill_activate", "使用技能"],
  ["skill_read", "查阅技能说明"],
  ["operation_task", "查询生成进度"],
  ["operation_quote", "核对费用"],
]);
export function toolActivity(name: unknown) {
  if (typeof name !== "string") return;
  const key = name.replace(/^glowloom_/, "");
  if (key === "delegate") return "委派专家";
  return activities.get(key);
}

type LiveItem =
  | {
      kind: "user";
      id: string;
      mode: API.RunInput["mode"];
      text: string;
      state: "included" | "queued" | "unconfirmed";
    }
  | { kind: "assistant"; id: string; text: string }
  | { kind: "tools"; id: string; operations: string[]; failed: number };

export function toolSummary(item: Extract<LiveItem, { kind: "tools" }>) {
  const unique = [...new Set(item.operations)];
  const activity = unique.length <= 3 ? unique.join("、") : "工具调用";
  const count =
    unique.length < item.operations.length
      ? `（${item.operations.length} 次）`
      : "";
  return item.failed
    ? `${activity}${count} · ${item.failed} 次未完成`
    : `${activity}${count} · 已完成`;
}
// Display model order, not submission order. Only a server acknowledgement
// tying this request to this attempt and message proves inclusion.
export function piTranscript(
  run: API.RunSnapshot,
  streaming?: ConversationStreamingState,
) {
  const rows: LiveItem[] = [];
  const queued = new Map<string, API.RunInput>();
  const included = new Map<string, string>();
  const events = run.events ?? [];
  for (const { event_type, payload } of events) {
    if (
      event_type === "run.input.queued" &&
      typeof payload.request_id === "string" &&
      typeof payload.content === "string" &&
      typeof payload.attempt === "string" &&
      (payload.mode === "steer" || payload.mode === "follow_up")
    ) {
      queued.set(payload.request_id, {
        request_id: payload.request_id,
        content: payload.content,
        mode: payload.mode,
        attempt: payload.attempt,
      });
    } else if (
      event_type === "run.input.included" &&
      typeof payload.message_id === "string" &&
      Array.isArray(payload.request_ids)
    ) {
      for (const id of payload.request_ids) {
        const item = queued.get(id);
        if (item && item.attempt === payload.attempt)
          included.set(id, payload.message_id);
      }
    }
  }
  const active = inputAttempt(run);
  const emitInput = (item: API.RunInput) => {
    rows.push({
      kind: "user",
      id: item.request_id,
      mode: item.mode,
      text: item.content,
      state: included.has(item.request_id)
        ? "included"
        : active === item.attempt
          ? "queued"
          : "unconfirmed",
    });
    queued.delete(item.request_id);
  };
  const before = (messageId: string) => {
    for (const [id, owner] of included) {
      const item = queued.get(id);
      if (item && owner === messageId) emitInput(item);
    }
  };
  const transcript = events.findLast((e) => e.event_type === "run.completed")
    ?.payload.pi_turns;
  if (transcript?.version === 1 && Array.isArray(transcript.items)) {
    for (const turn of transcript.items) {
      if (!turn || typeof turn.messageId !== "string") continue;
      before(turn.messageId);
      if (Array.isArray(turn.tools) && turn.tools.length) {
        const previous = rows.at(-1);
        const summary: Extract<LiveItem, { kind: "tools" }> =
          previous?.kind === "tools"
            ? previous
            : { kind: "tools", id: turn.messageId, operations: [], failed: 0 };
        for (const tool of turn.tools) {
          if (
            !tool ||
            typeof tool !== "object" ||
            typeof tool.isError !== "boolean"
          )
            continue;
          summary.operations.push(toolActivity(tool.name) ?? "工具调用");
          if (tool.isError) summary.failed++;
        }
        if (previous !== summary && summary.operations.length)
          rows.push(summary);
      }
      if (
        turn !== transcript.items.at(-1) &&
        typeof turn.text === "string" &&
        turn.text
      )
        rows.push({ kind: "assistant", id: turn.messageId, text: turn.text });
    }
  } else if (streaming) {
    for (const message of streaming.messages ?? []) {
      before(message.id);
      const text = message.blocks.join("");
      if (text) rows.push({ kind: "assistant", id: message.id, text });
    }
  }
  // Tool-only turns may have no streamed text. Put their accepted inputs
  // before any follow-up still waiting, even when it was submitted first.
  for (const id of included.keys()) {
    const item = queued.get(id);
    if (item) emitInput(item);
  }
  for (const item of queued.values()) emitInput(item);
  return rows;
}
