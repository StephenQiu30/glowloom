import type { ConversationStreamingState } from "./conversation-state";

// Keep direction and explanation. Collapse a single chronological recap only
// when multiple delivered titles are represented in it.
export function repeatsShotTitles(
  reply: string,
  shots?: readonly { title: string }[],
) {
  if (!shots?.length) return false;
  const compact = (text: string) => text.replace(/[，,。\s]/gu, "");
  const line = compact(reply);
  const titles = shots.map((shot) => compact(shot.title));
  if (
    shots.length >= 3 &&
    /^先[^。！？\n]{1,90}[，,]再[^。！？\n]{1,90}[，,]最后[^。！？\n]{1,90}。?$/u.test(
      reply.trim(),
    )
  ) {
    const matches = titles.filter(
      (title) =>
        title.length >= 2 &&
        Array.from(title).some(
          (_, i) => i > 0 && line.includes(title.slice(i - 1, i + 1)),
        ),
    );
    if (matches.length >= 3) return true;
  }
  return (
    line === titles.join("") ||
    line === "先" + titles.join("再") ||
    line === "先发生" + titles.join("再发生")
  );
}

// A chosen method isn't evidence of execution. Only resolve public runtime
// events against the exact version available in this workspace.
export function appliedSkills(
  events: readonly { event_type: string; payload: unknown }[] | undefined,
  catalog: readonly API.SkillVersion[],
) {
  const methods = new Map<string, API.SkillVersion & { name: string }>();
  for (const { event_type, payload } of events ?? []) {
    if (event_type !== "skill.applied" && event_type !== "skill.activated")
      continue;
    if (!payload || typeof payload !== "object" || !("skill_digest" in payload))
      continue;
    if (
      event_type === "skill.applied" &&
      (!("phase" in payload) || payload.phase !== "instructions")
    )
      continue;
    const digest = payload.skill_digest;
    if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) continue;
    const matched = catalog.find((s) => s.resource_hash === digest);
    if (matched?.name) methods.set(digest, { ...matched, name: matched.name });
  }
  return [...methods.values()];
}

export function appliedSkillLabels(
  events: Parameters<typeof appliedSkills>[0],
  catalog: readonly API.SkillVersion[],
) {
  return [
    ...new Set(appliedSkills(events, catalog).map((skill) => skill.name)),
  ];
}

const notices: Record<API.InteractionAnswer["action"], string> = {
  provide_input: "已补充信息",
  edit: "已调整计划",
  approve: "已确认继续",
  reject_with_feedback: "已提交反馈",
  cancel: "已取消后续操作",
};
export function interactionNotice(value: unknown) {
  return typeof value === "string" && Object.hasOwn(notices, value)
    ? notices[value as keyof typeof notices]
    : "已回复";
}

export function pendingInteraction(run?: API.RunSnapshot) {
  if (run?.state.status !== "running") return;
  const last = run.events?.findLast(
    (event) =>
      event.event_type === "interaction.requested" ||
      event.event_type === "interaction.resolved",
  );
  if (
    last?.event_type === "interaction.requested" &&
    typeof last.payload.interaction_id === "string"
  )
    return last.payload.interaction_id;
}

// An input window can close before the last reply is committed.
export function latestAttempt(run?: API.RunSnapshot) {
  const attempt = run?.events?.findLast(
    (event) => event.event_type === "run.input.opened",
  )?.payload.attempt;
  return typeof attempt === "string" ? attempt : undefined;
}

// The active attempt comes from the run owner. Never infer it from the status
// alone (workflows, approvals and read-only runs cannot consume plain text).
export function inputWindow(run?: API.RunSnapshot) {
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
    return {
      attempt: edge.payload.attempt,
      canWithdraw: edge.payload.can_withdraw === true,
    };
}

export function inputAttempt(run?: API.RunSnapshot) {
  return inputWindow(run)?.attempt;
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
  ["canvas_create_scene", "同步画布"],
  ["canvas_patch_nodes", "更新画布"],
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

export type ToolOperation = { label: string; failed: boolean };

export type LiveItem =
  | {
      kind: "user";
      id: string;
      mode: API.RunInput["mode"];
      text: string;
      state: "included" | "queued" | "claimed" | "unconfirmed";
    }
  | { kind: "assistant"; id: string; text: string }
  | { kind: "commentary"; id: string; text: string }
  | { kind: "tools"; id: string; operations: ToolOperation[] };

export function toolSummary(item: Extract<LiveItem, { kind: "tools" }>) {
  // Keep the result with its own public label, even for parallel calls.
  const counts = new Map<string, { done: number; failed: number }>();
  for (const { label, failed } of item.operations) {
    const group = counts.get(label) ?? { done: 0, failed: 0 };
    if (failed) group.failed++;
    else group.done++;
    counts.set(label, group);
  }
  return Array.from(counts, ([label, { done, failed }]) => {
    const results = [label];
    if (done) results.push(done === 1 && !failed ? "已完成" : `${done} 次完成`);
    if (failed) results.push(`${failed} 次未完成`);
    return results.join(" · ");
  });
}
// Display model order, not submission order. Only a server acknowledgement
// tying this request to this attempt and message proves inclusion.
export function piTranscript(
  run: API.RunSnapshot,
  streaming?: Pick<ConversationStreamingState, "messages">,
) {
  const rows: LiveItem[] = [];
  function appendTools(id: string, operations: ToolOperation[]) {
    if (!operations.length) return;
    const previous = rows.at(-1);
    if (previous?.kind === "tools") previous.operations.push(...operations);
    else rows.push({ kind: "tools", id, operations: [...operations] });
  }
  const queued = new Map<string, API.RunInput>();
  const claimed = new Set<string>();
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
      (event_type === "run.input.withdrawn" ||
        event_type === "run.input.claimed") &&
      typeof payload.request_id === "string"
    ) {
      const item = queued.get(payload.request_id);
      if (!item || item.attempt !== payload.attempt) continue;
      if (event_type === "run.input.withdrawn") queued.delete(item.request_id);
      else claimed.add(item.request_id);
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
          ? claimed.has(item.request_id)
            ? "claimed"
            : "queued"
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
    const inputBoundaries = new Set(included.values());
    for (const [index, turn] of transcript.items.entries()) {
      if (!turn || typeof turn.messageId !== "string") continue;
      before(turn.messageId);
      // A tool preamble belongs to its tool. A complete answer before a
      // follow-up is still an answer. The last reply comes from PublicMessage.
      if (
        turn !== transcript.items.at(-1) &&
        typeof turn.text === "string" &&
        turn.text.trim()
      )
        rows.push({
          kind:
            turn.stop === "stop" ||
            turn.stop === "length" ||
            (!turn.stop &&
              !turn.tools?.length &&
              inputBoundaries.has(transcript.items[index + 1]?.messageId))
              ? "assistant"
              : "commentary",
          id: turn.messageId,
          text: turn.text,
        });
      if (Array.isArray(turn.tools) && turn.tools.length) {
        const operations: ToolOperation[] = [];
        for (const tool of turn.tools) {
          if (
            !tool ||
            typeof tool !== "object" ||
            typeof tool.isError !== "boolean"
          )
            continue;
          operations.push({
            label: toolActivity(tool.name) ?? "工具调用",
            failed: tool.isError,
          });
        }
        appendTools(turn.messageId, operations);
      }
    }
  } else if (streaming) {
    for (const message of streaming.messages ?? []) {
      before(message.id);
      const text = message.blocks.join("");
      if (text)
        rows.push({
          kind: message.tools ? "commentary" : "assistant",
          id: message.id,
          text,
        });
      if (message.tools?.length) appendTools(message.id, message.tools);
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
