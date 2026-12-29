import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { planningMediaAdvice } from "@/components/generation/planning-references";
import { conversationTurn } from "@/components/conversations/conversation-turn";
import {
  applyStreamingEvent,
  automaticPlanningModel,
  canSubmitConversation,
  mergeMessages,
  mergeRun,
  selectSkillVersion,
  skillManifest,
} from "@/components/conversations/conversation-state";

import { expect, it } from "@jest/globals";

it("切入画布或短暂断线后仅用同一公开文本块的完整前缀恢复，拒绝错位、回退与委派草稿", () => {
  const event = "assistant.text.delta";
  const first = { message_id: "a", content_index: 0, offset: 0, delta: "🌠" };
  const recovered = { ...first, offset: 3, prefix: "🌠雾", delta: "起" };
  const missing = applyStreamingEvent(undefined, event, recovered);
  expect(missing?.messages[0]?.blocks[0]).toBe("🌠雾起");
  const partial = applyStreamingEvent(undefined, event, first);
  const state = applyStreamingEvent(partial, event, recovered);
  expect(state?.messages).toEqual(missing?.messages);
  for (const invalid of [
    recovered,
    first,
    { ...recovered, offset: 5, prefix: "🌠雾" },
    { ...recovered, offset: 5, prefix: "🌠雾落了" },
    { ...recovered, offset: 5, prefix: "🌠雾起了", delegation_id: "worker" },
    { ...recovered, offset: 1025, prefix: "🌠雾起" + "云".repeat(1021) },
  ])
    expect(applyStreamingEvent(state, event, invalid)).toBe(state);
  const next = applyStreamingEvent(state, event, {
    ...first,
    offset: 4,
    delta: "。",
  });
  expect(next?.messages[0]?.blocks[0]).toBe("🌠雾起。");
});

it("重连只补齐同一正文块，重复、倒退、越界或错位的回放无效", () => {
  const event = "assistant.text.delta";
  const first = { message_id: "a", content_index: 0, offset: 0, delta: "🌠" };
  const replay = { ...first, replay: true, delta: "🌠" + "云".repeat(4096) };
  const partial = applyStreamingEvent(undefined, event, first);
  const state = applyStreamingEvent(partial, event, replay);
  expect(state?.messages[0]?.blocks).toEqual([replay.delta]);
  expect(applyStreamingEvent(undefined, event, replay)).toEqual(state);
  for (const invalid of [
    replay,
    { ...first, replay: true },
    { ...replay, offset: replay.delta.length },
    { ...replay, delta: "替换" + replay.delta },
    { ...replay, delta: replay.delta + "云".repeat(65536) },
  ])
    expect(applyStreamingEvent(state, event, invalid)).toBe(state);
  expect(
    applyStreamingEvent(undefined, event, {
      ...replay,
      delta: "云".repeat(65537),
    })?.messages,
  ).toHaveLength(0);
  expect(
    applyStreamingEvent(state, event, {
      ...first,
      offset: replay.delta.length,
      delta: "。",
    })?.messages[0]?.blocks,
  ).toEqual([replay.delta + "。"]);
});

it("新文字早于重连回放到达时，仍将上一步文字和工具放在最新回答之前", () => {
  const event = "assistant.text.delta";
  const delta = { content_index: 0, offset: 0, attempt: "a" };
  const current = applyStreamingEvent(undefined, event, {
    ...delta,
    message_id: "new",
    message_order: 2,
    delta: "结论",
  });
  const withTool = applyStreamingEvent(current, "tool.completed", {
    ...delta,
    message_id: "tool",
    message_order: 1,
    replay: true,
    tool_name: "studio_status",
    tool_call_id: "check",
    is_error: false,
  });
  const recovered = applyStreamingEvent(withTool, event, {
    ...delta,
    message_id: "old",
    message_order: 0,
    replay: true,
    delta: "开始核查",
  });
  expect(recovered?.messages.map((m) => m.id)).toEqual(["old", "tool", "new"]);
  const next = applyStreamingEvent(recovered, event, {
    ...delta,
    message_id: "new",
    message_order: 2,
    offset: 2,
    delta: "如下。",
  });
  expect(next?.messages.at(-1)?.blocks).toEqual(["结论如下。"]);
});

it("仅主动停止时保留本页可见的未完成正文，回收权限、换批次或收到已交付正文后清除", () => {
  const opened = { event_type: "run.input.opened", payload: { attempt: "a" } };
  const running = {
    root_run_id: "r",
    execution_available: true,
    state: { status: "running", execution_revision: 1 },
    snapshot_cursor: "1:0",
    messages_page: { items: [], through: "1:0" },
    events: [opened],
  } as unknown as API.RunSnapshot;
  const streaming = applyStreamingEvent(undefined, "assistant.text.delta", {
    message_id: "m",
    content_index: 0,
    offset: 0,
    delta: "风吹过山顶，",
  });
  const stop = { event_type: "run.cancelled", payload: { action: "stop" } };
  const cancelled = {
    ...running,
    state: { status: "cancelled", execution_revision: 2 },
    snapshot_cursor: "2:0",
    events: [opened, stop],
  } as API.RunSnapshot;
  const current = { snapshot: running, messages: [], streaming };
  const result = mergeRun(current, cancelled);
  expect(result.streaming).toBeUndefined();
  expect(result.messages).toEqual([]);
  expect(conversationTurn(mergeRun(result, cancelled)).rows).toContainEqual({
    kind: "assistant",
    id: "m",
    text: "风吹过山顶，",
  });
  for (const change of [
    { execution_available: false },
    { history_incomplete: true },
    { events: [opened, { ...stop, payload: { action: "reject" } }] },
    { events: [{ ...opened, payload: { attempt: "other" } }, stop] },
    {
      messages_page: {
        items: [
          {
            kind: "assistant",
            message_id: "s",
            content: "已交付",
            part_index: 0,
            sequence: "2:0",
          },
        ],
        through: "2:0",
      },
    },
  ]) {
    const next = mergeRun(result, {
      ...cancelled,
      ...change,
    } as API.RunSnapshot);
    expect(JSON.stringify(next)).not.toContain("风吹过山顶");
  }
});

it("选择领域专家时固定目录摘要，切换回普通技能时保留其组合能力", () => {
  const a = { skill_id: "a", version: "1", resource_hash: "aa" };
  const b = { skill_id: "b", version: "1", resource_hash: "bb" };
  const expert = {
    skill_id: "c",
    version: "1.0.0",
    resource_hash: "cc",
    builtin_name: "material-check",
    role: "continuity_reviewer",
  };
  const selected = selectSkillVersion([a, b], expert);
  expect(selected).toEqual([expert]);
  expect(skillManifest(selected)).toEqual({
    skills: [],
    builtin_skills: [{ name: "material-check", digest: "cc" }],
  });
  expect(selectSkillVersion(selectSkillVersion(selected, a), b)).toEqual([
    a,
    b,
  ]);
});

const model = {
  key: "planner",
  status: "active",
  provider_status: "active",
  credential_present: true,
  available: true,
  mode_availability: [{ mode: "text_to_text", available: true }],
  capability: "text.generate",
  input_roles: ["prompt", "reference_image"],
  current_version: {
    id: "version",
    limits: { roles: { reference_image: { types: ["image"], max_count: 2 } } },
  },
  current_price: { id: "price" },
} as API.ModelResponse;
function ready(draft = emptyPromptDraft()) {
  return {
    draft,
    planningModel: model,
    authorized: true,
    busy: false,
    active: false,
  };
}
it("仅图片不提示视频，缺少图像能力和画面超限有不同原因", () => {
  const draft = emptyPromptDraft();
  const image = {
    id: "lighthouse",
    bindingGeneration: 1,
    mediaKind: "image" as const,
    role: "reference_image",
    order: 0,
    source: { kind: "media" as const, sourceId: "asset", sourceVersion: "2" },
  };
  draft.references = [image];
  const textOnly = { ...model, input_roles: ["prompt"] };
  const { reason } = canSubmitConversation({
    ...ready(draft),
    planningModel: textOnly,
  });
  expect(reason).toContain("无法读取图片");
  expect(reason).not.toContain("视频");
  const unavailable = canSubmitConversation({
    ...ready(draft),
    planningModel: textOnly,
    models: [textOnly],
  });
  expect(unavailable.reason).toMatch(/当前.*没有.*图片/);
  expect(unavailable.referenceProblem?.referenceID).toBe("lighthouse");
  expect(unavailable.referenceProblem?.alternative).toBeUndefined();
  const candidate = { assetID: "asset", kind: "image" as const, revision: 2 };
  const advise = planningMediaAdvice(draft.references, textOnly, [
    textOnly,
    model,
  ]);
  expect(advise(candidate)).toBe("已添加");
  expect(advise({ ...candidate, revision: 3 })).toBe("需切换模型");
  expect(advise({ ...candidate, kind: "video", revision: 3 })).toBe(
    "暂无兼容模型",
  );
  expect(planningMediaAdvice([], textOnly, [textOnly])(candidate)).toBe(
    "暂无兼容模型",
  );
  expect(planningMediaAdvice([], model, [model])(candidate)).toBeUndefined();
  const switchable = canSubmitConversation({
    ...ready(draft),
    planningModel: textOnly,
    models: [textOnly, model],
  });
  expect(switchable.referenceProblem?.alternative).toBe(model);
  draft.references.push({
    ...image,
    id: "actor",
    source: {
      kind: "subject",
      sourceId: "person",
      sourceVersion: "1",
      description: "主角",
      media: [{ mediaKind: "video", sourceId: "video", sourceVersion: "1" }],
    },
  });
  expect(canSubmitConversation(ready(draft)).reason).toMatch(
    /4 个画面.*视频.*3.*上限.*2/,
  );
  const over = canSubmitConversation({
    ...ready(draft),
    models: [model, textOnly],
  });
  expect(over.reason).toMatch(/4 个画面.*上限.*2.*移除视频/);
  expect(over.reason).not.toContain("更换");
  expect(over.referenceProblem?.referenceID).toBe("actor");
  draft.references[0] = {
    ...image,
    mediaKind: "audio",
    role: "reference_audio",
  };
  expect(canSubmitConversation(ready(draft)).reason).toContain("音频");
});
it("同来源、版本与角色的参考只占用一次画面，不同版本分别计数", () => {
  const draft = emptyPromptDraft();
  draft.references = ["1", "1", "2"].map((sourceVersion, order) => ({
    id: String(order),
    order,
    bindingGeneration: 1,
    mediaKind: "image",
    role: "reference_image",
    source: { kind: "media", sourceId: "asset", sourceVersion },
  }));
  expect(canSubmitConversation(ready(draft)).allowed).toBe(true);
  draft.references[0]!.source = {
    kind: "media",
    sourceId: "asset",
    sourceVersion: "3",
  };
  expect(canSubmitConversation(ready(draft)).allowed).toBe(false);
});
it("选择模型时计入待上传的参考，但上传前不允许提交", () => {
  const draft = emptyPromptDraft();
  draft.references = [
    {
      id: "pending",
      bindingGeneration: 1,
      mediaKind: "image",
      role: "reference_image",
      order: 0,
      source: {
        kind: "pending_upload",
        clientUploadId: "client",
        uploadAttemptId: "try",
      },
    },
  ];
  expect(
    automaticPlanningModel(
      [{ ...model, input_roles: ["prompt"] }, model],
      draft,
    ).model,
  ).toBe(model);
  expect(canSubmitConversation(ready(draft)).reason).toContain("上传");
});
it("以视频实际抽帧数量校验视觉模型，小说文档不伪装成图片", () => {
  const draft = emptyPromptDraft();
  draft.references = [
    {
      id: "video",
      bindingGeneration: 1,
      mediaKind: "video",
      role: "reference_video",
      order: 0,
      source: { kind: "media", sourceId: "asset", sourceVersion: "1" },
    },
  ];
  const enough = structuredClone(model);
  (
    enough.current_version!.limits!.roles as Record<
      string,
      { max_count: number }
    >
  ).reference_image!.max_count = 3;
  const text = { ...model, input_roles: ["prompt"] };
  const unavailable = { ...enough, current_price: undefined };
  const candidates = [unavailable, text, model, enough];
  expect(automaticPlanningModel(candidates, emptyPromptDraft())).toEqual({
    model: text,
    referenceModel: enough,
  });
  expect(automaticPlanningModel(candidates, draft).model).toBe(enough);
  expect(automaticPlanningModel([unavailable], draft).model).toBeUndefined();
  const tooSmall = automaticPlanningModel([text, model], draft);
  expect(
    canSubmitConversation({ ...ready(draft), planningModel: tooSmall.model })
      .allowed,
  ).toBe(false);
  expect(
    canSubmitConversation({ ...ready(draft), planningModel: enough }).allowed,
  ).toBe(true);
  expect(canSubmitConversation(ready(draft)).allowed).toBe(false);
  draft.references[0]!.mediaKind = "document";
  draft.references[0]!.role = "reference_document";
  const textOnly = {
    ...model,
    input_roles: ["prompt"],
    current_version: { ...model.current_version, limits: {} },
  } as API.ModelResponse;
  expect(
    canSubmitConversation({ ...ready(draft), planningModel: textOnly }).allowed,
  ).toBe(true);
});
it("distinguishes empty, image-only and new text from quoted context", () => {
  const draft = emptyPromptDraft();
  expect(canSubmitConversation(ready(draft)).allowed).toBe(false);
  draft.references.push({
    id: "image",
    bindingGeneration: 1,
    mediaKind: "image",
    role: "reference_image",
    order: 0,
    source: { kind: "media", sourceId: "asset", sourceVersion: "2" },
  });
  expect(canSubmitConversation(ready(draft)).allowed).toBe(true);
  draft.references = [];
  draft.document.content[0]!.content = [{ type: "text", text: "新的要求" }];
  expect(canSubmitConversation(ready(draft)).allowed).toBe(true);
  expect(canSubmitConversation({ ...ready(draft), active: true }).allowed).toBe(
    false,
  );
});
it("does not silently omit pending or unsupported references", () => {
  const draft = emptyPromptDraft();
  draft.document.content[0]!.content = [{ type: "text", text: "创作" }];
  draft.references.push({
    id: "pending",
    bindingGeneration: 1,
    order: 0,
    mediaKind: "image",
    role: "reference_image",
    source: {
      kind: "pending_upload",
      clientUploadId: "file",
      uploadAttemptId: "attempt",
    },
  });
  expect(canSubmitConversation(ready(draft)).allowed).toBe(false);
  draft.references[0]!.source = {
    kind: "media",
    sourceId: "asset",
    sourceVersion: "2",
  };
  draft.references[0]!.mediaKind = "video";
  expect(canSubmitConversation(ready(draft)).allowed).toBe(false);
});
it("merges committed message parts by identity without collapsing repeated text", () => {
  const part = {
    run_id: "run",
    conversation_id: 1,
    sequence: "2:1",
    message_id: "one",
    part_index: 0,
    kind: "assistant",
    content: "相同文字",
  };
  expect(
    mergeMessages(
      [part],
      [part, { ...part, message_id: "two", sequence: "3:1" }],
    ),
  ).toHaveLength(2);
  expect(
    mergeMessages([{ ...part, part_index: 1, content: "后" }], [part]).map(
      (p) => p.part_index,
    ),
  ).toEqual([0, 1]);
});
it("exposes a recovery gap while retaining progress for overlapping snapshots", () => {
  const part = (n: number) => ({
    message_id: `m${n}`,
    run_id: "run",
    conversation_id: 1,
    sequence: `${n}:1`,
    part_index: 0,
    kind: "assistant",
    content: String(n),
  });
  const snapshot = (items: API.PublicMessage[], next_cursor?: string) =>
    ({
      root_run_id: "run",
      session_id: "sid",
      submission_id: "sub",
      goal: "",
      manifest: {},
      execution_available: true,
      events: [],
      snapshot_cursor: `${items.at(-1)?.sequence ?? "0:0"}`,
      messages_page: {
        items,
        through: items.at(-1)?.sequence ?? "0:0",
        ...(next_cursor ? { next_cursor } : {}),
      },
      state: {
        status: "running",
        execution_revision: 1,
        pending_proposal: null,
      },
    }) satisfies API.RunSnapshot;
  const first = mergeRun(undefined, snapshot([part(1)]));
  const recovered = mergeRun(
    first,
    snapshot(
      Array.from({ length: 50 }, (_, i) => part(i + 52)),
      "gap-cursor",
    ),
  );
  const redacted = {
    ...snapshot([]),
    history_incomplete: true,
    state: {
      ...first.snapshot.state,
      failure: { code: "project_evidence_changed" },
    },
  };
  const hidden = mergeRun(recovered, redacted);
  expect(hidden.messages).toEqual([]);
  expect(hidden.older).toBeUndefined();
  expect(mergeRun(hidden, first.snapshot)).toEqual(hidden);
  expect(recovered.older).toEqual({ before: "gap-cursor", through: "101:1" });
  const loaded = {
    ...recovered,
    older: { before: "progress-cursor", through: "101:1" },
    messages: [part(20), ...recovered.messages],
  };
  expect(
    mergeRun(
      loaded,
      snapshot(
        Array.from({ length: 50 }, (_, i) => part(i + 53)),
        "latest",
      ),
    ).older?.before,
  ).toBe("progress-cursor");
});

it("keeps only the root thinking phase, public text, tools and delegation before the terminal snapshot", () => {
  let streaming = applyStreamingEvent(undefined, "assistant.reasoning.start", {
    role: "producer",
  });
  streaming = applyStreamingEvent(streaming, "assistant.reasoning.delta", {
    delta: "先检索角色设定",
  });
  expect(streaming?.reasoningActive).toBe(true);
  expect(JSON.stringify(streaming)).not.toContain("先检索角色设定");
  streaming = applyStreamingEvent(streaming, "tool.started", {
    tool_call_id: "tc-1",
    tool_name: "search_project_evidence",
  });
  streaming = applyStreamingEvent(streaming, "delegation.started", {
    delegation_id: "del-1",
    expert_id: "script-expert",
    role: "script",
  });
  expect(streaming).toEqual({
    reasoningActive: false,
    messages: [],
    activeTools: [
      {
        id: JSON.stringify([null, null, null, "tc-1"]),
        name: "search_project_evidence",
      },
    ],
    activeDelegations: [
      {
        id: "del-1",
        expertId: "script-expert",
        role: "script",
      },
    ],
  });
  streaming = applyStreamingEvent(streaming, "tool.completed", {
    tool_call_id: "tc-1",
  });
  streaming = applyStreamingEvent(streaming, "delegation.completed", {
    delegation_id: "del-1",
  });
  streaming = applyStreamingEvent(streaming, "assistant.reasoning.end", {});
  streaming = applyStreamingEvent(streaming, "assistant.text.delta", {
    message_id: "m1",
    content_index: 0,
    offset: 0,
    delta: "已为你整理好第一场方案。",
  });
  expect(streaming).toEqual({
    reasoningActive: false,
    messages: [{ id: "m1", blocks: ["已为你整理好第一场方案。"] }],
    completedActivities: [
      JSON.stringify([null, null, null, "tc-1"]),
      "expert:del-1",
    ],
    activeTools: [],
    activeDelegations: [],
  });

  const runningRun = {
    snapshot: {
      root_run_id: "run",
      session_id: "sid",
      submission_id: "sub",
      goal: "",
      manifest: {},
      execution_available: true,
      events: [],
      snapshot_cursor: "1:0",
      messages_page: { items: [], through: "1:0" },
      state: { status: "running", execution_revision: 1 },
    } satisfies API.RunSnapshot,
    messages: [],
    streaming,
  };
  const completed = mergeRun(runningRun, {
    ...runningRun.snapshot,
    snapshot_cursor: "2:0",
    events: [
      {
        event_type: "run.completed",
        payload: {},
      },
    ] as API.RunSnapshot["events"],
    state: { status: "completed", execution_revision: 2 },
  });
  expect(completed.streaming).toBeUndefined();
  const late = mergeRun(completed, {
    ...runningRun.snapshot,
    state: { status: "waiting_approval", execution_revision: 2 },
  });
  expect(late.snapshot.state.status).toBe("completed");
  expect(late.snapshot.snapshot_cursor).toBe("2:0");
});

it("keeps concurrent experts independent when events replay and finish out of order", () => {
  const start = { delegation_id: "a", role: "scriptwriter" };
  let state = applyStreamingEvent(undefined, "delegation.started", start);
  state = applyStreamingEvent(state, "delegation.started", start);
  state = applyStreamingEvent(state, "delegation.started", {
    delegation_id: "b",
    role: "production",
  });
  expect(state?.activeDelegations.map((x) => x.id)).toEqual(["a", "b"]);
  state = applyStreamingEvent(state, "delegation.completed", {
    delegation_id: "b",
  });
  expect(state?.activeDelegations.map((x) => x.id)).toEqual(["a"]);
});

it("只有同一主消息的真实推理边界更新思考状态，子任务和过时的结束事件不覆盖新消息", () => {
  let stream = applyStreamingEvent(undefined, "assistant.reasoning.start", {
    message_id: "new",
  });
  const first = stream;
  for (const [name, data] of [
    ["assistant.reasoning.delta", { message_id: "new", delta: "私有内容" }],
    ["assistant.reasoning.end", { message_id: "earlier" }],
    ["assistant.reasoning.end", { message_id: "new", delegation_id: "worker" }],
  ] as const) {
    stream = applyStreamingEvent(stream, name, data);
    expect(stream).toBe(first);
    expect(stream?.reasoningActive).toBe(true);
  }
  stream = applyStreamingEvent(stream, "assistant.reasoning.end", {
    message_id: "new",
  });
  expect(stream?.reasoningActive).toBe(false);
  stream = applyStreamingEvent(stream, "assistant.reasoning.start", {
    message_id: "child",
    delegation_id: "d",
  });
  expect(stream?.reasoningActive).toBe(false);
  expect(JSON.stringify(stream)).not.toContain("私有内容");
});

it("较早消息的工具回执不打断当前思考，当前消息的正文会结束思考", () => {
  const started = applyStreamingEvent(undefined, "assistant.reasoning.start", {
    message_id: "next",
  });
  const late = applyStreamingEvent(started, "tool.completed", {
    message_id: "previous",
    tool_name: "subject_list",
    tool_call_id: "lookup",
    is_error: false,
  });
  expect(late?.reasoningActive).toBe(true);
  expect(late?.messages[0]?.tools).toEqual([
    { label: "查找主体", failed: false },
  ]);
  const reply = applyStreamingEvent(late, "assistant.text.delta", {
    message_id: "next",
    content_index: 0,
    offset: 0,
    delta: "这是方案。",
  });
  expect(reply?.reasoningActive).toBe(false);
});

it("仅收到思考摘要的快照保留本轮可见回复，切换执行批次时清空预览", () => {
  const snapshot = (attempt: string, sequence: string): API.RunSnapshot => ({
    root_run_id: "run",
    session_id: "sid",
    submission_id: "sub",
    goal: "",
    manifest: {},
    execution_available: true,
    events: [{ event_type: "run.input.opened", payload: { attempt } }],
    snapshot_cursor: sequence,
    messages_page: { items: [], through: sequence },
    state: { status: "running", execution_revision: 1 },
  });
  const streaming = applyStreamingEvent(undefined, "assistant.text.delta", {
    message_id: "reply",
    content_index: 0,
    offset: 0,
    delta: "已完成第一镜。",
  });
  const current = {
    snapshot: snapshot("first", "1:0"),
    messages: [],
    streaming,
  };
  const update = snapshot("first", "2:0");
  update.messages_page.items.push({
    run_id: "run",
    conversation_id: 1,
    sequence: "2:0",
    message_id: "summary",
    part_index: 0,
    kind: "reasoning",
    content: "核对素材",
  });
  const merged = mergeRun(current, update);
  expect(merged.streaming).toBe(streaming);
  expect(mergeRun(merged, snapshot("earlier", "0:0")).streaming).toBe(
    streaming,
  );
  expect(mergeRun(merged, snapshot("second", "3:0")).streaming).toBeUndefined();
});
