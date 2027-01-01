import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import { mockFn } from "../../../test-mocks";
import type { ConversationController } from "@/components/conversations/use-conversation";
import {
  inputAttempt,
  piTranscript,
  toolSummary,
} from "@/components/conversations/conversation-live";
import { applyStreamingEvent } from "@/components/conversations/conversation-state";

const submit = mockFn();
const withdraw = mockFn();
jest.doMock("@/api/agent", () => ({
  submitRunInput: submit,
  withdrawRunInput: withdraw,
}));
jest.doMock("@/lib/request", () => ({
  captureRequestContext: () => ({ isCurrent: () => true }),
  RequestError: class extends Error {},
}));
const { RunInputComposer } =
  require("@/components/conversations/run-input-composer") as typeof import("@/components/conversations/run-input-composer");
const { RunInputQueue } =
  require("@/components/conversations/run-input-queue") as typeof import("@/components/conversations/run-input-queue");
const { RunInputWithdrawals } =
  require("@/components/conversations/run-input-withdrawals") as typeof import("@/components/conversations/run-input-withdrawals");

afterEach(() => {
  cleanup();
  submit.mockReset();
  withdraw.mockReset();
});

function edge(event: string, extra: Record<string, unknown> = {}) {
  return {
    event_type: "run.input." + event,
    payload: { attempt: "attempt", ...extra },
  };
}
function sample(withQueue = false) {
  const focusDraft = mockFn();
  const run = {
    root_run_id: "r",
    session_id: "s",
    execution_available: true,
    state: { status: "running" },
    events: [edge("opened")],
  } as unknown as API.RunSnapshot;
  const controller = {
    runMap: { r: { snapshot: run } },
    activeRunID: "r",
    active: true,
    connection: "connected",
    loadRun: mockFn(),
    stop: mockFn(),
    changeDraft: mockFn(),
    draft: {
      ...emptyPromptDraft(),
      document: {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "原草稿" }] },
        ],
      },
    },
  } as unknown as ConversationController;
  const ui = (enabled = true) => {
    const items = piTranscript(run).filter(
      (item) => item.kind === "user" && item.state === "queued",
    ) as Parameters<typeof RunInputQueue>[0]["items"];
    return (
      <RunInputWithdrawals
        enabled={enabled}
        conversation={controller}
        projectID="project"
      >
        {withQueue && items.length > 0 && (
          <RunInputQueue runID="r" items={items} />
        )}
        <RunInputComposer
          enabled={enabled}
          onRestore={focusDraft}
          conversation={controller}
          projectID="project"
        >
          <p>普通输入</p>
        </RunInputComposer>
      </RunInputWithdrawals>
    );
  };
  const { rerender } = render(ui());
  return {
    run,
    controller,
    focusDraft,
    refresh: (enabled = true) => rerender(ui(enabled)),
  };
}
const receipt = (_: unknown, input: API.RunInput) =>
  Promise.resolve({ ...input, run_id: "r", sequence: 7 });
const editor = () =>
  screen.getByRole("textbox", { name: "调整内容" }) as HTMLTextAreaElement;
const change = (value: string) =>
  fireEvent.change(editor(), { target: { value } });
const send = () =>
  fireEvent.click(screen.getByRole("button", { name: "发送调整" }));

function queuedSample() {
  const result = sample(true);
  result.run.events = [
    edge("opened", { can_withdraw: true }),
    edge("queued", {
      request_id: "item",
      mode: "follow_up",
      content: "只补环境声",
    }),
  ];
  result.refresh();
  return result;
}
const retract = () =>
  fireEvent.click(screen.getByRole("button", { name: "撤回到草稿" }));
it("只恢复本窗口主动撤回的条目，事件先到也能恢复原追问模式且不自动发送", async () => {
  withdraw.mockImplementation(() => new Promise(() => {}));
  const { run, refresh } = queuedSample();
  retract();
  expect(withdraw).toHaveBeenCalledWith(
    { pid: "project", sid: "s", rid: "r" },
    { request_id: "item", attempt: "attempt" },
    expect.anything(),
  );
  run.events.push(edge("withdrawn", { request_id: "item", attempt: "other" }));
  refresh();
  expect(editor().value).toBe("");
  expect(screen.getByText("只补环境声")).toBeTruthy();
  run.events.push(edge("withdrawn", { request_id: "item" }));
  refresh();
  await waitFor(() =>
    expect(
      (screen.getByLabelText("追问内容") as HTMLTextAreaElement).value,
    ).toBe("只补环境声"),
  );
  expect(screen.queryByRole("list")).toBeNull();
  fireEvent.change(screen.getByLabelText("追问内容"), {
    target: { value: "继续修改" },
  });
  refresh();
  expect((screen.getByLabelText("追问内容") as HTMLTextAreaElement).value).toBe(
    "继续修改",
  );
  expect(submit).not.toHaveBeenCalled();
});

it("撤回回执先到时刷新队列，保留已有文字，由用户确认合并", async () => {
  const { controller } = queuedSample();
  withdraw.mockImplementation((_: unknown, input: API.RunInputWithdrawal) =>
    Promise.resolve({ ...input, run_id: "r", sequence: 8, withdrawn: true }),
  );
  change("保留原稿");
  retract();
  const merge = await screen.findByRole("button", { name: "合并到草稿" });
  expect(editor().value).toBe("保留原稿");
  expect(controller.loadRun).toHaveBeenCalledWith("r");
  change("");
  expect(editor().value).toBe("");
  expect(merge.isConnected).toBe(true);
  change("保留原稿");
  fireEvent.click(merge);
  expect(editor().value).toBe("保留原稿\n只补环境声");
  expect(submit).not.toHaveBeenCalled();
});

it("撤回请求未返回时，服务端已开始采用的事件直接终止等待，保留用户输入", () => {
  withdraw.mockImplementation(() => new Promise(() => {}));
  const { run, refresh } = queuedSample();
  change("保留原稿");
  retract();
  run.events.push(edge("claimed", { request_id: "item" }));
  refresh();
  expect(screen.getByText(/补充已进入处理/)).toBeTruthy();
  expect(screen.queryByText("重新核对")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(editor().value).toBe("保留原稿");
  expect(submit).not.toHaveBeenCalled();
});

it("其他窗口撤回、当前执行已采用或停止时禁用撤回，不把队列文本注入草稿", () => {
  const { run, refresh, controller } = queuedSample();
  controller.stopping = true;
  refresh();
  expect(screen.queryByText("撤回到草稿")).toBeNull();
  controller.stopping = false;
  run.events.push(edge("claimed", { request_id: "item", attempt: "other" }));
  refresh();
  expect(screen.getByText("撤回到草稿")).toBeTruthy();
  run.events.push(edge("claimed", { request_id: "item" }));
  refresh();
  expect(piTranscript(run)).toEqual([
    expect.objectContaining({ state: "claimed", id: "item" }),
  ]);
  expect(screen.queryByText("撤回到草稿")).toBeNull();
  run.events.pop();
  run.events.push(edge("withdrawn", { request_id: "item" }));
  refresh();
  expect(editor().value).toBe("");
  expect(piTranscript(run)).toEqual([]);
  expect(withdraw).not.toHaveBeenCalled();
});

it("撤回回执错配时不触碰草稿，仍可核对原请求", async () => {
  const { controller } = queuedSample();
  withdraw.mockImplementation(() =>
    Promise.resolve({
      run_id: "r",
      request_id: "other",
      attempt: "attempt",
      sequence: 5,
      withdrawn: true,
    }),
  );
  change("保留");
  retract();
  await screen.findByText("重新核对");
  expect(controller.loadRun).toHaveBeenCalledWith("r");
  expect(editor().value).toBe("保留");
  expect(submit).not.toHaveBeenCalled();
});

it("在运行中输入框按 Esc 停止且保留未发送的编辑，选词和长按不触发", () => {
  const { controller, refresh, run } = sample();
  change("稍后继续编辑");
  for (const options of [
    { keyCode: 229 },
    { isComposing: true },
    { repeat: true },
    { metaKey: true },
  ])
    fireEvent.keyDown(editor(), { key: "Escape", ...options });
  expect(controller.stop).not.toHaveBeenCalled();
  fireEvent.keyDown(editor(), { key: "Escape" });
  controller.stopping = true;
  refresh();
  fireEvent.keyDown(editor(), { key: "Escape" });
  expect(controller.stop).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
  run.state.status = "cancelled";
  controller.active = false;
  refresh();
  expect(screen.getByText("稍后继续编辑")).toBeTruthy();
  expect(screen.getByText("放入草稿")).toBeTruthy();
});

it("切换执行批次后，空的追问框默认回到调整本轮", () => {
  const { run, refresh } = sample();
  fireEvent.click(screen.getByText("追问"));
  expect(screen.getByRole("textbox", { name: "追问内容" })).toBeTruthy();
  run.events.push(edge("opened", { attempt: "next" }));
  refresh();
  expect(editor().value).toBe("");
  expect(submit).not.toHaveBeenCalled();
});

it("只在当前执行实例明确接收输入时开放，切换实例和结束时保留草稿", () => {
  const { controller, run, refresh, focusDraft } = sample();
  change("第二镜从远景开始");
  run.events?.push(edge("opened", { attempt: "next" }));
  refresh();
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByText("继续编辑"));
  expect(editor().value).toEqual("第二镜从远景开始");
  expect(document.activeElement).toBe(editor());
  run.events?.push(edge("closed", { attempt: "next" }));
  controller.active = false;
  refresh();
  expect(screen.getByText("普通输入")).toBeTruthy();
  fireEvent.click(screen.getByText("放入草稿"));
  expect(focusDraft).toHaveBeenCalledTimes(1);
  expect(controller.changeDraft).toHaveBeenCalledWith({
    ...emptyPromptDraft(),
    document: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "原草稿" }] },
        {
          type: "paragraph",
          content: [{ type: "text", text: "第二镜从远景开始" }],
        },
      ],
    },
  });
  expect(submit).not.toHaveBeenCalled();
  run.events?.push(edge("opened"));
  run.execution_available = false;
  expect(inputAttempt(run)).toBeUndefined();
  run.execution_available = true;
  refresh(false);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("中文输入法选词和换行不提交，单次回车只发一个有边界的请求", async () => {
  submit.mockImplementation(receipt);
  sample();
  change("🌃".repeat(4001));
  send();
  expect(screen.getByRole("alert").textContent).toContain("4000");
  change("  保留两镜  ");
  for (const options of [
    { keyCode: 229 },
    { isComposing: true },
    { shiftKey: true },
  ])
    fireEvent.keyDown(editor(), { key: "Enter", ...options });
  expect(submit).not.toHaveBeenCalled();
  fireEvent.keyDown(editor(), { key: "Enter" });
  send();
  await waitFor(() => expect(editor().value).toBe(""));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith(
    { pid: "project", sid: "s", rid: "r" },
    {
      attempt: "attempt",
      request_id: expect.any(String),
      mode: "steer",
      content: "保留两镜",
    },
    expect.anything(),
  );
});

it("空输入只提供停止，排队回执不抢回已移到其他操作的焦点", async () => {
  let complete!: () => void;
  submit.mockImplementation(
    (route, input) =>
      new Promise((resolve) => {
        complete = () => resolve(receipt(route, input));
      }),
  );
  sample();
  expect(screen.queryByRole("button", { name: "发送调整" })).toBeNull();
  fireEvent.click(screen.getByText("追问"));
  const field = screen.getByRole("textbox", { name: "追问内容" });
  fireEvent.change(field, { target: { value: "给一个备选结局" } });
  const button = screen.getByRole("button", { name: "排队追问" });
  button.focus();
  fireEvent.click(button);
  expect(submit.mock.calls[0]?.[1]).toMatchObject({
    mode: "follow_up",
    content: "给一个备选结局",
  });
  const stop = screen.getByRole("button", { name: "停止" });
  stop.focus();
  complete();
  await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(""));
  expect(screen.getByRole("textbox", { name: "追问内容" })).toBe(field);
  expect(document.activeElement).toBe(stop);
  expect(screen.queryByRole("button", { name: "发送调整" })).toBeNull();
});

it("请求回执丢失后原样重试沿用请求身份，编辑后不会被旧回执清空", async () => {
  submit
    .mockRejectedValueOnce(new Error("lost"))
    .mockImplementationOnce(receipt)
    .mockRejectedValueOnce(new Error("lost"));
  const { run, refresh } = sample();
  change("补一句旁白");
  send();
  await screen.findByRole("alert");
  send();
  await waitFor(() => expect(editor().value).toBe(""));
  expect(submit.mock.calls[0]?.[1]).toEqual(submit.mock.calls[1]?.[1]);
  change("补一句旁白");
  send();
  await screen.findByRole("alert");
  const input = submit.mock.calls[2]?.[1];
  expect(input.request_id).not.toEqual(submit.mock.calls[0]?.[1].request_id);
  change("保留现在的修改");
  run.events?.push(edge("queued", input));
  refresh();
  expect(editor().value).toBe("保留现在的修改");
});

it("已收到排队事件就能继续输入，迟到的 HTTP 回执不能擦掉下一条", async () => {
  const held = Promise.withResolvers<unknown>();
  submit.mockReturnValueOnce(held.promise).mockImplementationOnce(receipt);
  const { run, refresh } = sample();
  change("先用夜景");
  send();
  const [path, first] = submit.mock.calls[0]!;
  run.events.push(edge("queued", { ...first, request_id: "other" }));
  refresh();
  expect(editor().value).toBe("先用夜景");
  run.events.push(edge("queued", first));
  refresh();
  await waitFor(() => expect(editor().readOnly).toBe(false));
  expect(editor().value).toBe("");
  change("保留灯塔");
  send();
  await waitFor(() => expect(editor().value).toBe(""));
  change("继续写第三条");
  held.resolve(await receipt(path, first));
  await waitFor(() => expect(editor().value).toBe("继续写第三条"));
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]![1].content).toBe("保留灯塔");
});

it("同一请求的事件可以补回丢失的响应，其他实例的同文请求不能", async () => {
  submit.mockResolvedValue({ sequence: 0 });
  const { run, refresh } = sample();
  change("只改第二镜");
  send();
  await screen.findByRole("alert");
  const input = submit.mock.calls[0]?.[1];
  run.events?.push(edge("queued", { ...input, attempt: "other" }));
  refresh();
  expect(editor().value).toBe("只改第二镜");
  run.events?.push(edge("queued", input));
  refresh();
  expect(editor().value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("响应丢失并从事件补回回执后，切到下一轮不再提示已排队的内容未发送", async () => {
  submit.mockRejectedValueOnce(new Error("lost"));
  const { controller, run, refresh } = sample();
  change("先补一镜夜景");
  send();
  await screen.findByRole("alert");
  run.events.push(edge("queued", submit.mock.calls[0]![1]));
  refresh();
  expect(editor().value).toBe("");
  controller.activeRunID = null;
  controller.active = false;
  refresh();
  expect(screen.queryByText("放入草稿")).toBeNull();
  expect(screen.queryByText("先补一镜夜景")).toBeNull();
  expect(submit).toHaveBeenCalledTimes(1);
});

it("按模型采纳顺序回放相同内容的请求，保留成对工具进度，最终正文只由正式消息显示", () => {
  const { run } = sample();
  run.events?.push(
    edge("queued", { request_id: "1", content: "重复", mode: "follow_up" }),
    edge("queued", { request_id: "2", content: "重复", mode: "steer" }),
    edge("included", { request_ids: ["2"], message_id: "m" }),
    edge("included", {
      request_ids: ["1"],
      message_id: "m2",
      attempt: "other",
    }),
  );
  expect(piTranscript(run).map((x) => x.id)).toEqual(["2", "1"]);
  run.events?.push(edge("included", { request_ids: ["1"], message_id: "m2" }), {
    event_type: "run.completed",
    payload: {
      pi_turns: {
        version: 1,
        items: [
          {
            messageId: "m",
            tools: [{ name: "arbitrary_tool_internal", isError: true }],
          },
          { messageId: "m1", text: "已说明" },
          { messageId: "m2", text: "最终正文" },
        ],
      },
    },
  });
  const rows = piTranscript(run);
  expect(rows.map((x) => x.id)).toEqual(["2", "m", "m1", "1"]);
  const tools = rows.find((x) => x.kind === "tools")!;
  expect(toolSummary(tools)).toEqual(["工具调用 · 1 次未完成"]);
  expect(rows.find((item) => item.id === "m1")?.kind).toBe("assistant");
  expect(JSON.stringify(rows)).not.toMatch(/arbitrary_tool_internal|最终正文/);
});

it("正文以消息和块为单位去重并拒绝断片，工具调用 ID 可跨消息复用，迟到的开始不能重开任务", () => {
  const text = { message_id: "a", content_index: 1, offset: 0, delta: "🌠" };
  let state = applyStreamingEvent(undefined, "assistant.text.delta", text);
  expect(
    applyStreamingEvent(state, "assistant.text.delta", {
      ...text,
      delegation_id: "delegate",
      message_id: "draft",
      delta: "内部草稿",
    }),
  ).toBe(state);
  for (const event of [
    text,
    { ...text, offset: 3 },
    { ...text, offset: 2, delta: "夜" },
    { ...text, message_id: "b" },
  ])
    state = applyStreamingEvent(state, "assistant.text.delta", event);
  expect(state?.messages.map((x) => x.blocks.join(""))).toEqual(["🌠夜", "🌠"]);
  const tool = {
    attempt: "p",
    message_id: "a",
    tool_call_id: "1",
    tool_name: "canvas_inspect",
  };
  state = applyStreamingEvent(state, "tool.started", tool);
  state = applyStreamingEvent(state, "tool.progress", {
    ...tool,
    stage: "checking",
  });
  state = applyStreamingEvent(state, "tool.progress", {
    ...tool,
    stage: "executing",
  });
  expect(state?.activeTools[0]?.stage).toBe("checking");
  state = applyStreamingEvent(state, "tool.progress", {
    ...tool,
    message_id: "b",
    stage: "executing",
  });
  state = applyStreamingEvent(state, "tool.completed", tool);
  state = applyStreamingEvent(state, "tool.started", tool);
  expect(state?.activeTools.map((x) => x.stage)).toEqual(["executing"]);
});

it("跨集核对只计入本轮已完成的公开检索和查阅，重放、失败和子任务不重复统计", () => {
  const r = {
    tool_call_id: "p1",
    tool_name: "read_project_evidence",
    is_error: false,
    result: "不可公开的段落",
    args: { query: "内部参数" },
  };
  let s = applyStreamingEvent(undefined, "tool.started", r);
  expect(s?.sourceActivity).toBeUndefined();
  for (const item of [
    r,
    r,
    { ...r, tool_call_id: "q", tool_name: "search_project_evidence" },
    { ...r, tool_call_id: "p2", is_error: true },
    { ...r, tool_call_id: "p3", delegation_id: "d" },
    { ...r, tool_call_id: "x", tool_name: "other" },
    { ...r, tool_call_id: "p4", is_error: undefined },
  ])
    s = applyStreamingEvent(s, "tool.completed", item);
  expect(s?.sourceActivity).toEqual({ searches: 1, reads: 1 });
  expect(JSON.stringify(s)).not.toMatch(/不可公开|内部参数/);
});
