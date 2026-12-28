import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { mockFn } from "../../../test-mocks";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import type { ConversationController } from "@/components/conversations/use-conversation";
import { conversationTimeline } from "@/components/conversations/conversation-timeline";
import {
  ConversationSearchTools,
  noFilter,
  type ConversationFilter,
} from "@/components/conversations/conversation-filter";

const operation = "44444444-4444-4444-8444-444444444444";
const pid = "33333333-3333-4333-8333-333333333333";
const sid = "55555555-5555-4555-8555-555555555555";
const actor = "11111111-1111-4111-8111-111111111111";
const attach = mockFn(),
  read = mockFn(),
  changed = mockFn(),
  rememberEditor = mockFn();
jest.doMock("@/api/agent", () => ({ attachAgentOperation: attach }));
jest.doMock("@/api/operations", () => ({ getOperation: read }));
jest.doMock("@/components/conversations/conversation-context", () => ({
  useConversationContext: () => ({
    changed,
    rememberEditor,
    readEditor: () => undefined,
  }),
}));
jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => <div>作品预览</div>,
}));
const { useDirectHistory } =
  require("@/components/conversations/use-direct-history") as typeof import("@/components/conversations/use-direct-history");
const { TaskDetail } =
  require("@/components/generation/task-detail") as typeof import("@/components/generation/task-detail");

beforeEach(() => {
  for (const fn of [attach, read, changed, rememberEditor]) fn.mockReset();
});
afterEach(cleanup);
const entry = {
  operationID: operation,
  draftID: "draft",
  type: "image" as const,
};
const session = { id: sid, actor_id: actor, project_id: pid };

it("初次任务的并发回执只关联一次，保留编辑器，卸载后拒绝迟到导航", async () => {
  const next = mockFn(),
    receipt = Promise.withResolvers<unknown>();
  attach.mockReturnValueOnce(receipt.promise);
  const { result, unmount } = renderHook(() =>
    useDirectHistory(pid, undefined, next),
  );
  let first: Promise<void> | undefined;
  act(() => {
    first = result.current.link(entry);
    void result.current.link(entry);
  });
  expect(attach).toHaveBeenCalledTimes(1);
  expect(attach).toHaveBeenCalledWith(
    { pid },
    { operation_id: operation },
    expect.any(Object),
  );
  await act(async () => {
    receipt.resolve(session);
    await first;
  });
  expect(rememberEditor).toHaveBeenCalledWith(pid + "/" + sid, entry);
  expect(next).toHaveBeenCalledWith(sid);
  expect(changed).toHaveBeenCalledTimes(1);
  await act(() => result.current.link(entry));
  expect(attach).toHaveBeenCalledTimes(1);
  const pending = Promise.withResolvers<unknown>();
  attach.mockReturnValueOnce(pending.promise);
  act(() => {
    first = result.current.link({ ...entry, operationID: "later" });
  });
  unmount();
  pending.resolve(session);
  await first;
  expect(next).toHaveBeenCalledTimes(1);
});

it("已有对话只重试同一任务关联，拒绝跨会话回执，成功后只刷新当前记录", async () => {
  const next = mockFn();
  attach
    .mockResolvedValueOnce({ ...session, id: "different" })
    .mockRejectedValueOnce(new Error("断线"))
    .mockResolvedValueOnce(session);
  const { result } = renderHook(() => useDirectHistory(pid, sid, next));
  for (const attempt of [1, 2]) {
    await act(() => result.current.link(entry));
    expect(result.current.failed).toEqual(entry);
    expect(result.current.revision).toBe(0);
    expect(attach).toHaveBeenNthCalledWith(
      attempt,
      { pid },
      { operation_id: operation, session_id: sid },
      expect.any(Object),
    );
  }
  await act(() => result.current.link(entry));
  expect(result.current.failed).toBeNull();
  expect(result.current.revision).toBe(1);
  expect(next).not.toHaveBeenCalled();
  act(() => result.current.onSettled(operation));
  expect(result.current.settled.has(operation)).toBe(true);
});

function history() {
  return {
    summaries: [
      {
        root_run_id: "agent",
        status: "completed",
        created_at: "2026-11-01T10:00:00Z",
      },
    ],
    timeline: [
      { id: "agent", kind: "agent", created_at: "2026-11-01T10:00:00Z" },
      { id: operation, kind: "image", created_at: "2026-11-02T10:00:00Z" },
    ],
    runMap: {
      agent: {
        snapshot: {
          root_run_id: "agent",
          goal: "私有指令",
          input: { plain_text: "用户要求" },
          events: [
            {
              event_type: "run.completed",
              payload: {
                pi_turns: {
                  version: 1,
                  items: [
                    {
                      messageId: "tool",
                      tools: [{ name: "私有工具", isError: false }],
                    },
                  ],
                },
              },
            },
          ],
          state: { status: "completed" },
        },
        messages: [
          {
            kind: "assistant",
            message_id: "m",
            part_index: 2,
            content: "镜头",
          },
          {
            kind: "reasoning",
            message_id: "m",
            part_index: 1,
            content: "思考摘要",
          },
          {
            kind: "assistant",
            message_id: "m",
            part_index: 0,
            content: "第一",
          },
        ],
        older: { before: "1:1", through: "3:0" },
      },
    },
    unresolved: [],
  } as unknown as ConversationController;
}
it("仅检索公开内容，跨消息分片命中，保留较早消息游标和需要处理的回合", () => {
  const c = history(),
    media = new Map([[operation, "图像提示词"]]);
  const find = (query: string) =>
    conversationTimeline(
      c,
      { ...noFilter, query },
      media,
      new Date("2026-11-02T10:00:00Z"),
    );
  const ids = (q: string) =>
    find(q)
      .rows.filter((r) => r.visible)
      .map((r) => r.entry.id);
  expect(ids("")).toEqual(["agent", operation]);
  expect(ids("第一镜")).toEqual(["agent"]);
  expect(ids("镜头第一")).toEqual([]);
  expect(ids("思考摘要")).toEqual([]);
  expect(ids("图像提示词")).toEqual([operation]);
  expect(ids("私有")).toEqual([]);
  expect(find("私有").earlier).toEqual(["agent"]);
  const run = c.runMap.agent!;
  run.snapshot.history_incomplete = true;
  run.snapshot.state.failure = { code: "project_evidence_changed" };
  expect(ids("用户要求")).toEqual([]);
  expect(ids("第一镜")).toEqual([]);
  expect(find("第一镜").earlier).toHaveLength(0);
  run.snapshot.state.status = "waiting_approval";
  expect(find("图像提示词").protectedItems).toBe(true);
  expect(ids("图像提示词")).toEqual(["agent", operation]);
});

it("直接生成仅绑定本人结果，费用待核验时不开放重新生成", async () => {
  const edit = mockFn(),
    repeat = mockFn(),
    prompt = mockFn();
  const task = {
    id: operation,
    project_id: pid,
    requested_by_me: true,
    capability: "image.generate",
    model_name: "已选模型",
    params: { aspect_ratio: "16:9", resolution: "1K" },
    status: "completed",
    editor_draft: emptyPromptDraft(),
    inputs: [{ role: "prompt", text: "风车" }],
    outputs: [],
    billing_outcome: {
      charge_state: "settled",
      delivery_state: "ready",
      regenerate: "allowed",
    },
  };
  read.mockResolvedValueOnce(task);
  const view = (id: string) => (
    <TaskDetail
      projectID={pid}
      id={id}
      presentation="workspace"
      resultActions
      onHistoryPrompt={prompt}
      onReuse={edit}
      onRegenerate={repeat}
    />
  );
  const { rerender } = render(view(operation));
  fireEvent.click(await screen.findByRole("button", { name: "重新编辑" }));
  expect(edit).toHaveBeenCalledWith(task);
  expect(repeat).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
  expect(repeat).toHaveBeenCalledWith(task);
  expect(prompt).toHaveBeenCalledWith(operation, "风车");
  read.mockResolvedValueOnce({
    ...task,
    id: sid,
    billing_outcome: { charge_state: "pending", regenerate: "blocked" },
  });
  rerender(view(sid));
  await waitFor(() => expect(prompt).toHaveBeenCalledWith(sid, "风车"));
  expect(screen.queryByText("重新生成")).toBeNull();
  read.mockResolvedValueOnce({ ...task, id: sid });
  fireEvent.click(await screen.findByRole("button", { name: "重新查询" }));
  expect(await screen.findByRole("button", { name: "重新生成" })).toBeTruthy();
  expect(repeat).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce({ ...task, id: actor, requested_by_me: false });
  rerender(view(actor));
  await waitFor(() => expect(prompt).toHaveBeenCalledWith(actor, null));
  expect(screen.queryByText("风车")).toBeNull();
  expect(screen.queryByText("重新编辑")).toBeNull();
});

it("对话搜索和筛选收进工具栏弹窗，不常驻占据对话正文区域", async () => {
  let current: ConversationFilter = noFilter;
  const onChange = jest.fn((next: ConversationFilter) => {
    current = next;
  });
  const view = render(
    <ConversationSearchTools value={current} onChange={onChange} />,
  );
  expect(screen.queryByPlaceholderText("搜索提示词和回复")).toBeNull();
  expect(screen.queryByRole("button", { name: "重置筛选" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "搜索对话" }));
  const search = await screen.findByLabelText("搜索提示词和回复");
  fireEvent.change(search, { target: { value: "灯塔" } });
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilter, query: "灯塔" });

  view.rerender(
    <ConversationSearchTools value={current} onChange={onChange} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  expect(onChange).toHaveBeenLastCalledWith(noFilter);

  view.rerender(
    <ConversationSearchTools value={current} onChange={onChange} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "筛选对话" }));
  fireEvent.click(await screen.findByRole("radio", { name: "近一周" }));
  expect(onChange).toHaveBeenLastCalledWith({ ...noFilter, days: 7 });

  view.rerender(
    <ConversationSearchTools value={current} onChange={onChange} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  expect(onChange).toHaveBeenLastCalledWith(noFilter);
});
