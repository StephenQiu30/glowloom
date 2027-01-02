import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { mergeRun } from "@/components/conversations/conversation-state";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import type { ConversationController } from "@/components/conversations/use-conversation";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, stubGlobal } from "../../../test-mocks";

jest.doMock("@/components/conversations/conversation-result", () => ({
  ConversationResults: () => null,
}));

const getCanvas = mockFn();
jest.doMock("@/api/canvases", () => ({ getCanvas }));
const getOperation = mockFn();
jest.doMock("@/api/operations", () => ({ getOperation }));
jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: ({
    id,
    revision,
  }: {
    id: string;
    revision?: number;
  }) => (
    <div data-testid="selected-shot" data-asset={id} data-revision={revision}>
      已选视频
    </div>
  ),
}));

const { ConversationThread } =
  require("@/components/conversations/conversation-thread") as typeof import("@/components/conversations/conversation-thread");

const defaultResizeObserver = globalThis.ResizeObserver;
afterEach(() => {
  cleanup();
  getOperation.mockReset();
  getCanvas.mockReset();
  stubGlobal("ResizeObserver", defaultResizeObserver);
});
const source = {
  root_run_id: "old",
  session_id: "session",
  submission_id: "submission",
  goal: "不得显示的派生指令",
  input: { plain_text: "", media_pins: [] },
  manifest: {},
  execution_available: true,
  events: [],
  messages_page: { items: [], through: "1:1" },
  snapshot_cursor: "1:1",
  state: { status: "failed", execution_revision: 2 },
};
function controller() {
  return {
    summaries: [{ root_run_id: "old", accepted_revision: 1, status: "failed" }],
    runMap: {
      old: {
        snapshot: structuredClone(source),
        messages: [
          {
            message_id: "message",
            run_id: "old",
            part_index: 0,
            sequence: "1:1",
            kind: "assistant",
            content: "原来的回复",
          },
        ],
      },
    },
    activeRunID: "old",
    active: false,
    phase: "idle",
    canStartSubmission: true,
    stopping: false,
    unresolved: [],
    retry: mockFn(),
    quoteMessage: mockFn(),
    loadRun: mockFn(),
    loadOlderMessages: mockFn(),
    loadOlderRuns: mockFn(),
    command: mockFn(),
    refresh: mockFn(),
  } as unknown as ConversationController;
}
it.each(["ready", "changed", "typing", "clip"])(
  "追问单镜时只在原文匹配、草稿仍为空时填入镜号，不自动发送（%s）",
  async (state) => {
    const c = controller();
    c.draft = emptyPromptDraft();
    const change = mockFn();
    c.changeDraft = change;
    const run = c.runMap.old;
    run.snapshot.state.status = "completed";
    const local = state === "clip";
    const text = local
      ? "| 片段 | 分镜号 | 时长 | 画面内容 |\n| --- | --- | --- | --- |\n| 01 | 01 | 2s | 船灯亮起 |\n| 02 | 01 | 3s | 海面落雨 |"
      : "| 镜号 | 时长 | 画面内容 |\n| --- | --- | --- |\n| 01 | 2s | 船灯亮起 |\n| 02 | 3s | 海面落雨 |";
    run.messages[0].content = text;
    const thread = () => (
      <ConversationThread conversation={c} projectID="project" writable />
    );
    const view = render(thread());
    const first = local ? "片段 01 的分镜 01" : "分镜 01";
    const second = local ? "片段 02 的分镜 01" : "分镜 02";
    fireEvent.click(screen.getByRole("button", { name: "查看" + first }));
    fireEvent.mouseDown(
      screen.getByRole("tab", { name: local ? second : "02" }),
      { button: 0 },
    );
    fireEvent.click(screen.getByRole("button", { name: "追问这一镜" }));
    await act(
      async () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    );
    expect(c.quoteMessage).toHaveBeenCalledWith("old", "message", {
      board: 1,
      position: 2,
      source: text,
      round: "第 1 轮",
    });
    expect(change).not.toHaveBeenCalled();
    if (state === "typing")
      c.draft.document.content = [
        { type: "paragraph", content: [{ type: "text", text: "别覆盖" }] },
      ];
    c.quote = {
      identity: "session",
      ref: { run_id: "old", message_id: "message" },
      text: state === "changed" ? "另一条回复" : text,
    };
    view.rerender(thread());
    expect(change).toHaveBeenCalledTimes(state === "ready" || local ? 1 : 0);
    if (state === "ready" || local) {
      const inserted = JSON.stringify(change.mock.calls[0]);
      expect(inserted).toContain("关于" + second + "，");
      expect(inserted).not.toMatch(/船灯亮起|海面落雨/);
    }
    expect(c.command).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看" + second }));
    expect(screen.queryByRole("button", { name: "追问这一镜" })).toBeNull();
  },
);
it("历史回复的不同分镜组能追问同名镜头，保留已有草稿并回焦", async () => {
  const c = controller();
  c.draft = emptyPromptDraft();
  c.draft.document.content[0]!.content = [
    { type: "text", text: "这束光怎么拍？" },
  ];
  c.changeDraft = mockFn();
  const focus = mockFn();
  const run = c.runMap.old;
  run.snapshot.state.status = "completed";
  const text = [1, 2]
    .map(
      (i) =>
        "版本" +
        i +
        "\n\n| 镜号 | 时长 | 画面 |\n|---|---|---|\n|01|2s|船灯|\n|02|3s|海面" +
        i +
        "|",
    )
    .join("\n\n");
  run.messages[0].content = text;
  c.activeRunID = "new";
  const ui = () => (
    <ConversationThread
      conversation={c}
      projectID="project"
      writable
      onFocusComposer={focus}
    />
  );
  const view = render(ui());
  fireEvent.click(screen.getAllByRole("button", { name: "查看分镜 02" })[1]!);
  fireEvent.click(screen.getByRole("button", { name: "追问这一镜" }));
  await waitFor(() =>
    expect(c.quoteMessage).toHaveBeenCalledWith("old", "message", {
      board: 2,
      position: 2,
      source: text,
      round: "第 1 轮",
    }),
  );
  c.quote = {
    identity: "session",
    ref: {
      run_id: "old",
      message_id: "message",
      shot: { board: 2, position: 2, version: "a".repeat(64) },
    },
    text,
  };
  view.rerender(ui());
  expect(focus).toHaveBeenCalled();
  expect(c.changeDraft).not.toHaveBeenCalled();
  expect(c.command).not.toHaveBeenCalled();
});

it.each([1, 2])(
  "编剧结果有 %i 场时，选场后先核对原文再填入草稿，单场省略编号",
  (count) => {
    const c = controller();
    const hash = "b".repeat(64);
    c.skills = [
      {
        builtin_name: "short-drama-write",
        name: "短剧剧本写作",
        enabled: true,
        resource_hash: hash,
      },
      {
        builtin_name: "short-drama-storyboard",
        name: "镜头拆分",
        enabled: true,
        resource_hash: "c".repeat(64),
      },
    ] as API.SkillVersion[];
    c.draft = emptyPromptDraft();
    const change = mockFn();
    c.changeDraft = change;
    c.canvasMentions = {
      canvasID: "canvas",
      revision: "3",
      commitSeq: "5",
      synced: true,
      nodes: [],
    };
    const run = c.runMap.old;
    run.snapshot.state.status = "completed";
    const script =
      "# EP001 归途\n\n## EP001-SC001 外 · 渡口 · 夜\n\n灯灭了。" +
      (count === 2
        ? "\n\n## EP001-SC002 内 · 渔船 · 夜\n\n阿青：等你回来。"
        : "");
    run.messages[0].content = script;
    const thread = () => (
      <ConversationThread conversation={c} projectID="project" writable />
    );
    const view = render(thread());
    expect(screen.queryByRole("button", { name: /拆分镜/ })).toBeNull();
    run.snapshot.events = [
      {
        event_type: "skill.applied",
        payload: { phase: "instructions", skill_digest: hash },
      },
    ] as NonNullable<API.RunSnapshot["events"]>;
    view.rerender(thread());
    expect(screen.getByText("归途")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /拆分镜/ })).toHaveLength(
      count,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "第 " + count + " 场拆分镜" }),
    );
    expect(c.quoteMessage).toHaveBeenCalledWith("old", "message");
    expect(change).not.toHaveBeenCalled();
    c.quote = {
      identity: "session",
      ref: { run_id: "old", message_id: "different" },
      text: script,
    };
    view.rerender(thread());
    expect(change).not.toHaveBeenCalled();
    c.quote = {
      identity: "session",
      ref: { run_id: "old", message_id: "message" },
      text: script,
    };
    view.rerender(thread());
    expect(change).toHaveBeenCalledTimes(1);
    const inserted = JSON.stringify(change.mock.calls[0]);
    expect(inserted).toContain(
      count === 2 ? "EP001-SC002" : "把这场戏拆成分镜。",
    );
    expect(inserted).not.toMatch(/EP001-SC001|等你回来/);
    expect(c.command).not.toHaveBeenCalled();
  },
);

it("等待处理的补充按实际优先级排列，同类按提交顺序，已纳入后移出队列", () => {
  const c = controller();
  const run = c.runMap.old;
  const s = run.snapshot;
  s.state.status = "running";
  c.active = true;
  run.messages = [];
  s.events = [
    { event_type: "run.input.opened", payload: { attempt: "a" } },
    ...["后续甲", "调整甲", "后续乙", "调整乙"].map((content) => ({
      event_type: "run.input.queued",
      payload: {
        attempt: "a",
        request_id: content,
        mode: content.startsWith("调整") ? "steer" : "follow_up",
        content,
      },
    })),
  ];
  const ui = () => (
    <ConversationThread conversation={c} projectID="project" writable />
  );
  const view = render(ui());
  const queue = () =>
    within(screen.getByRole("list", { name: "等待处理的补充" }));
  expect(
    queue()
      .getAllByRole("listitem")
      .map((item) => item.querySelector("p")?.textContent),
  ).toEqual(["调整甲", "调整乙", "后续甲", "后续乙"]);
  s.events.push({
    event_type: "run.input.included",
    payload: { attempt: "a", request_ids: ["调整甲"], message_id: "m" },
  });
  view.rerender(ui());
  expect(queue().queryByText("调整甲")).toBeNull();
  expect(screen.getByText("调整本轮 · 已纳入")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "等待处理 · 3" }));
  expect(screen.queryByText("后续甲")).toBeNull();
  expect(screen.getByText("调整甲")).toBeTruthy();
});

it("长篇审稿先显示判断，句中引文可直接打开，完整原文列表按需展开", () => {
  const c = controller();
  const run = c.runMap.old;
  run.snapshot.state.status = "completed";
  const open = mockFn();
  const pins = Array.from({ length: 18 }, (_, i) => ({
    key: "E" + (i + 1),
    kind: "episode_passage",
    title: "## EPISODE 9",
    id: "12345678-1234-1234-1234-123456789abc",
    part: i + 1,
    version: "a".repeat(64),
  }));
  run.snapshot.events = [
    { event_type: "run.completed", payload: { project_evidence: pins } },
  ];
  run.messages[0].content = "两人同时出现 [E1]。";
  render(
    <ConversationThread
      conversation={c}
      projectID="project"
      onOpenSource={open}
    />,
  );
  const citation = screen.getByRole("button", {
    name: "查看原文 E1 · 第 9 集 · 第 1 段",
  });
  expect(citation.textContent).toBe("第9集·第1段");
  const trigger = screen.getByRole("button", { name: /本轮原文.*18/ });
  expect(
    citation.compareDocumentPosition(trigger) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  const last = "E18 · 第 9 集 · 第 18 段";
  expect(screen.queryByRole("button", { name: last })).toBeNull();
  fireEvent.click(citation);
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ key: "E1", part: 1 }),
  );
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("button", { name: last }));
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ key: "E18", part: 18 }),
  );
  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("回答和表格里的引用只关联本轮有效来源，链接、代码及未知编号保持原样", () => {
  const c = controller();
  const run = c.runMap.old;
  const s = run.snapshot;
  const open = mockFn();
  s.state.status = "completed";
  const pin = {
    key: "E1",
    title: "第一场灯塔",
    kind: "scene",
    part: 1,
    version: "a".repeat(64),
    id: "12345678-1234-1234-1234-123456789abc",
  };
  s.events = [
    {
      event_type: "web.sources",
      payload: {
        sources: [
          {
            citation: "W12345678",
            url: "https://example.org/storm",
            title: "海上气象",
          },
          { citation: "Wabcdef12", url: "javascript:alert(1)" },
        ],
      },
    },
    {
      event_type: "run.completed",
      payload: {
        project_evidence: [
          pin,
          {
            ...pin,
            key: "E2",
            title: "## EPISODE 9",
            kind: "episode_passage",
            part: 4,
          },
        ],
      },
    },
  ];
  run.messages[0].content = [
    "风向变了 **[E1、E2]**。未核 [E99] [Wabcdef12]",
    "",
    "| 事实 | 来源 |",
    "|---|---|",
    "| 风暴 | [W12345678] |",
    "",
    "示例 `[E1]` 与 [文字 [E1]](https://example.org) ",
    "",
    "```text",
    "[W12345678]",
    "```",
  ].join("\n");
  const ui = () => (
    <ConversationThread
      conversation={c}
      projectID="project"
      onOpenSource={open}
    />
  );
  const view = render(ui());
  const article = within(view.container.querySelector("article")!);
  const first = article.getByRole("button", {
    name: "查看原文 E1 · 第一场灯塔",
  });
  fireEvent.click(first);
  expect(open).toHaveBeenCalledWith(pin);
  expect(
    article.getByRole("button", { name: "查看原文 E2 · 第 9 集 · 第 4 段" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "E2 · 第 9 集 · 第 4 段" }),
  ).toBeTruthy();
  const web = within(article.getByRole("table")).getByRole("link", {
    name: "查看网页来源 · 海上气象",
  });
  expect(web.getAttribute("href")).toBe("https://example.org/storm");
  expect(web.getAttribute("rel")).toBe("noopener noreferrer");
  expect(article.getAllByRole("link")).toHaveLength(2);
  expect(
    article.getByRole("link", { name: "文字 [E1]" }).querySelector("button"),
  ).toBeNull();
  expect(
    view.container.querySelector("pre button, code button, code a"),
  ).toBeNull();
  expect(view.container.textContent).toContain("[E99] [Wabcdef12]");
  s.history_incomplete = true;
  view.rerender(ui());
  expect(screen.queryByRole("button", { name: /查看原文 E/ })).toBeNull();
  expect(screen.queryByRole("link", { name: /查看网页来源/ })).toBeNull();
});

it("镜头定位紧随创作摘要，失去分镜标记的节点仅能定位", () => {
  const c = controller();
  c.canStartSubmission = false;
  c.runMap.old.snapshot.state.status = "completed";
  c.runMap.old.lastCanvasScene = {
    canvasId: "canvas",
    createdNodeIds: ["node"],
    createdCount: 1,
    storyboard: [{ id: "node", shotID: "shot", title: "归船" }],
  };
  const node = { id: "node", title: "归船", textNode: true };
  c.canvasMentions = {
    canvasID: "canvas",
    revision: "3",
    commitSeq: "4",
    synced: true,
    nodes: [{ ...node, title: "归船 · 1", shotTitle: "归船", shotNumber: 1 }],
    readShotDetails: () => ({ picture: "一艘小船靠岸" }),
  };
  const focus = mockFn();
  const thread = () => (
    <ConversationThread
      conversation={c}
      projectID="project"
      writable
      onOpenCanvasScene={focus}
    />
  );
  const view = render(thread());
  const article = screen.getByText("原来的回复").closest("article")!;
  const menu = screen.getByRole("navigation", { name: "本轮分镜" });
  expect(article.contains(menu)).toBe(true);
  expect(menu.textContent).not.toContain("归船 · 1");
  expect(menu.nextElementSibling?.tagName).toBe("FOOTER");
  expect(
    within(menu).getByRole("button", { name: /调整第 1 镜/ }),
  ).toBeTruthy();
  fireEvent.click(within(menu).getByRole("button", { name: /调整第 1 镜/ }));
  expect(within(menu).getByText("一艘小船靠岸")).toBeTruthy();
  expect(getCanvas).not.toHaveBeenCalled();
  expect(within(menu).queryByText("准备视频草稿")).toBeNull();
  c.canvasMentions = { ...c.canvasMentions, nodes: [node] };
  view.rerender(thread());
  expect(screen.queryByRole("button", { name: /调整第 1 镜/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /定位第 1 镜/ }));
  expect(focus).toHaveBeenCalledWith(
    expect.objectContaining({ focusNodeId: "node" }),
  );
});
it("shows only the changed-source notice even if a hidden run still has cached text", () => {
  const c = controller();
  const run = c.runMap.old!;
  run.snapshot = {
    ...run.snapshot,
    history_incomplete: true,
    execution_available: false,
    state: {
      ...run.snapshot.state,
      failure: { code: "project_evidence_changed" },
    },
  };
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/之前使用的项目证据已变更/)).toBeTruthy();
  expect(screen.queryByText("原来的回复")).toBeNull();
  expect(screen.queryByText(/缺少早期消息|执行版本已不可用/)).toBeNull();
});

it("keeps the original attempt and uses only the submitted plain text", () => {
  const c = controller();
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("原来的回复")).toBeTruthy();
  expect(screen.queryByText("不得显示的派生指令")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
  expect(c.retry).toHaveBeenCalledWith("old");
});

it("shows the original attempt while disabling a new run until submission is ready", () => {
  const c = controller();
  c.canStartSubmission = false;
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("原来的回复")).toBeTruthy();
  expect(screen.getByRole("button", { name: "重新生成" })).toHaveProperty(
    "disabled",
    true,
  );
});
it("shows pending Stop separately from execution completion", () => {
  const c = controller();
  c.stopping = true;
  c.active = true;
  c.runMap.old!.snapshot.state.status = "running";
  render(<ConversationThread conversation={c} projectID="project" />);
  expect(screen.getByText("正在停止")).toBeTruthy();
  expect(screen.queryByText("已停止")).toBeNull();
});

it.each([
  ["stop", "已停止"],
  ["cancel", "已取消"],
] as const)("依据持久取消事件区分停止和其他取消操作 %s", (action, title) => {
  const c = controller();
  const snapshot = c.runMap.old!.snapshot;
  snapshot.state.status = "cancelled";
  snapshot.events = [{ event_type: "run.cancelled", payload: { action } }];
  render(<ConversationThread conversation={c} projectID="project" />);
  expect(screen.getByText(title)).toBeTruthy();
});
it("读屏按对话回合编号，停止和重试导致的修订号跳跃不影响顺序", () => {
  const c = controller();
  const next = structuredClone(c.runMap.old!);
  next.snapshot.root_run_id = "new";
  c.runMap.new = next;
  c.summaries = [
    ...c.summaries,
    { ...c.summaries[0]!, root_run_id: "new", accepted_revision: 5 },
  ];
  render(
    <ConversationThread conversation={c} projectID="project" standalone />,
  );
  expect(screen.getByLabelText("第1轮回复")).toBeTruthy();
  expect(screen.getByLabelText("第2轮回复")).toBeTruthy();
  expect(screen.queryByLabelText("第5轮回复")).toBeNull();
  const turns = screen.getAllByLabelText("用户消息");
  expect(turns[0]?.closest('[data-scroll-anchor="true"]')).toBeNull();
  expect(turns[1]?.closest('[data-scroll-anchor="true"]')).toBeTruthy();
});

it("在现有会话发送时提供可滚动的末尾状态，受理后移除，不重复展示草稿", () => {
  const c = controller();
  c.phase = "submitting";
  const thread = () => (
    <ConversationThread conversation={c} projectID="project" />
  );
  const { rerender } = render(thread());
  const pending = screen.getByText("正在发送");
  expect(pending.closest('[data-scroll-anchor="true"]')).toBeTruthy();
  expect(screen.getAllByText("原来的回复")).toHaveLength(1);
  c.phase = "idle";
  rerender(thread());
  expect(screen.queryByText("正在发送")).toBeNull();
});

it("发送中和已受理待同步使用同一条消息，不把新草稿当成已发送内容", () => {
  const c = controller();
  c.phase = "submitting";
  c.outgoing = { text: "给灯塔写一行旁白", sentAt: Date.now() };
  const thread = () => (
    <ConversationThread conversation={c} projectID="project" />
  );
  const { rerender } = render(thread());
  const prompt = screen.getByText("给灯塔写一行旁白");
  expect(prompt.closest('[data-scroll-anchor="true"]')).toBeTruthy();
  expect(screen.getAllByText("正在发送")).toHaveLength(1);
  c.phase = "idle";
  c.activeRunID = "new";
  c.active = true;
  rerender(thread());
  expect(screen.queryByText("正在发送")).toBeNull();
  expect(screen.getByText("给灯塔写一行旁白")).toBe(prompt);
  expect(screen.getByText("已受理")).toBeTruthy();
  expect(screen.getAllByText("原来的回复")).toHaveLength(1);
});

it("anchors each user turn and keeps assistant actions with their reply", () => {
  render(
    <ConversationThread conversation={controller()} projectID="project" />,
  );
  const viewport = screen.getByLabelText("对话消息");
  const turns = viewport.querySelectorAll(
    '[data-slot="message-scroller-item"]',
  );
  expect(turns).toHaveLength(2);
  expect(
    turns[0]?.querySelector('[data-slot="chat-panel-user-message"]')
      ?.textContent,
  ).toContain("未记录输入文字");
  expect(turns[1]?.querySelector("article")?.textContent).toContain(
    "原来的回复",
  );
  const reply = within(turns[1] as HTMLElement);
  expect(reply.getByRole("button", { name: "引用" })).toBeTruthy();
});

it.each([false, true])(
  "读取引用后仅在用户仍停留于原按钮时聚焦输入区，移开焦点 %s",
  (moved) => {
    const c = controller();
    const onFocusComposer = mockFn();
    const thread = () => (
      <ConversationThread
        conversation={c}
        projectID="project"
        onFocusComposer={onFocusComposer}
      />
    );
    const view = render(thread());
    const quote = screen.getByRole("button", { name: "引用" });
    quote.focus();
    fireEvent.click(quote);
    expect(c.quoteMessage).toHaveBeenCalledWith("old", "message");
    expect(onFocusComposer).not.toHaveBeenCalled();
    if (moved) screen.getByRole("button", { name: "复制未完回复" }).focus();
    c.quote = {
      identity: "session",
      ref: { run_id: "old", message_id: "message" },
      text: "原来的回复",
    };
    view.rerender(thread());
    view.rerender(thread());
    expect(onFocusComposer).toHaveBeenCalledTimes(moved ? 0 : 1);
  },
);

it.each(["failed", "cancelled", "stopped"])(
  "marks %s text as partial and keeps code and form actions unavailable",
  (status) => {
    const c = controller();
    const run = c.runMap.old!;
    run.snapshot.state.status = status;
    run.messages[0].content =
      '示例\n\n```js\nlet a = 1;\n```\n\n```studio-ui\n{"component":"Choice","label":"线索","options":["信封","车票"]}\n```';
    render(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    expect(screen.queryByRole("button", { name: "复制代码" })).toBeNull();
    expect(screen.getByRole("button", { name: "复制未完回复" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "放入草稿" })).toBeNull();
    expect(screen.queryByText(/已达到本次输出上限/)).toBeNull();
  },
);
it("places the expandable public activity before the completed reply", () => {
  const c = controller();
  c.runMap.old!.snapshot.state = {
    ...c.runMap.old!.snapshot.state,
    status: "completed",
    plan: [{ id: "step", title: "完成文案", status: "completed" }],
  } as typeof c.runMap.old.snapshot.state;
  render(<ConversationThread conversation={c} projectID="project" />);
  const activity = screen.getByRole("button", { name: "已完成 1 步" });
  const reply = screen.getByText("原来的回复");
  expect(
    activity.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.queryByText("完成文案")).toBeNull();
  fireEvent.click(activity);
  expect(screen.getByText("完成文案")).toBeTruthy();
  expect(screen.getByText("AI 生成")).toBeTruthy();
});

it("画布面板已有统一的 AI 标识时，回复只保留操作", () => {
  const c = controller();
  c.runMap.old!.snapshot.state.status = "completed";
  render(
    <ConversationThread
      conversation={c}
      projectID="project"
      panelAttribution
    />,
  );
  expect(screen.queryByText("AI 生成")).toBeNull();
  expect(screen.getByRole("button", { name: "复制回复" })).toBeTruthy();
});

it("折叠时区分回复完成和工具失败，展开后只显示公开动作", () => {
  const c = controller();
  const snapshot = c.runMap.old!.snapshot;
  snapshot.state.status = "completed";
  snapshot.events = [
    {
      event_type: "run.completed",
      payload: {
        pi_turns: {
          version: 1,
          items: [
            {
              messageId: "a",
              tools: [{ name: "glowloom_canvas_list", isError: true }],
            },
            { messageId: "b", text: "继续核对" },
            {
              messageId: "c",
              tools: [{ name: "glowloom_catalog_models", isError: false }],
            },
            {
              messageId: "d",
              tools: [{ name: "glowloom_subject_list", isError: true }],
            },
          ],
        },
      },
    },
  ];
  const { container } = render(
    <ConversationThread conversation={c} projectID="project" standalone />,
  );
  const warning = "回复完成 · 2 次工具调用失败";
  const disclosure = within(
    container.querySelector<HTMLElement>('[data-slot="run-activity"]')!,
  );
  expect(disclosure.getByRole("status").textContent).toBe(warning);
  const toggle = screen.getByRole("button", { name: warning });
  expect(screen.queryByText(/查看画布列表/)).toBeNull();
  fireEvent.click(toggle);
  expect(screen.getByText("查看画布列表 · 1 次未完成")).toBeTruthy();
  expect(screen.getByText("查询可用模型 · 已完成")).toBeTruthy();
  expect(screen.getByText("查找主体 · 1 次未完成")).toBeTruthy();
  expect(screen.queryByText(/glowloom_/)).toBeNull();
  expect(screen.getByText("原来的回复")).toBeTruthy();
});

it("补充回执并入已有的执行过程，纠偏和回复之间不插入空的折叠项", () => {
  const c = controller();
  const snapshot = c.runMap.old!.snapshot;
  snapshot.state.status = "completed";
  snapshot.events = [
    {
      event_type: "run.input.queued",
      payload: {
        attempt: "a",
        request_id: "q",
        content: "保留第二镜",
        mode: "steer",
      },
    },
    {
      event_type: "interaction.resolved",
      payload: { action: "provide_input" },
    },
    {
      event_type: "run.input.included",
      payload: { attempt: "a", message_id: "reply", request_ids: ["q"] },
    },
    {
      event_type: "run.completed",
      payload: {
        pi_turns: {
          version: 1,
          items: [
            {
              messageId: "first",
              stop: "toolUse",
              tools: [
                { name: "glowloom_media_reference_inspect", isError: false },
              ],
            },
            { messageId: "reply", stop: "stop" },
          ],
        },
      },
    },
  ];
  const { container, rerender } = render(
    <ConversationThread conversation={c} projectID="project" />,
  );
  expect(container.querySelectorAll('[data-slot="run-activity"]')).toHaveLength(
    1,
  );
  fireEvent.click(screen.getByRole("button", { name: "已查看参考素材" }));
  expect(screen.getByText("已补充信息")).toBeTruthy();
  expect(screen.getByText("保留第二镜")).toBeTruthy();
  snapshot.events.splice(2, 0, {
    event_type: "interaction.resolved",
    payload: { action: "edit" },
  });
  rerender(<ConversationThread conversation={c} projectID="project" />);
  expect(screen.getByText("已调整计划")).toBeTruthy();
  expect(screen.getByText("已补充信息")).toBeTruthy();
  expect(container.querySelectorAll('[data-slot="run-activity"]')).toHaveLength(
    1,
  );
  snapshot.events = [snapshot.events[1]!];
  rerender(<ConversationThread conversation={c} projectID="project" />);
  expect(container.querySelector('[data-slot="run-activity"]')).toBeNull();
  expect(screen.getByText("原来的回复")).toBeTruthy();
});

it("shows the exact selected shot and frozen edit before allowing approval", () => {
  const c = controller(),
    asset = "11111111-1111-4111-8111-111111111111";
  c.runMap.old!.snapshot.state = {
    ...c.runMap.old!.snapshot.state,
    status: "waiting_approval",
    proposal: {
      proposal_id: "proposal",
      authorization_revision: 1,
      candidate_hash: "hash",
      quote_micros: 0,
      candidate: {
        kind: "shot_delivery",
        asset_id: asset,
        input: {
          source_start_ms: 250,
          duration_ms: 500,
          aspect_ratio: "1:1",
          fps: 25,
          project_format: "fcpxml",
        },
      },
    },
  } as typeof c.runMap.old.snapshot.state;
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByTestId("selected-shot").getAttribute("data-asset")).toBe(
    asset,
  );
  expect(screen.getByText("裁剪起点 0.25 秒 · 时长 0.5 秒")).toBeTruthy();
  expect(screen.getByText("1:1 · 25 fps · FCPXML 工程")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "批准方案" }));
  expect(c.command).toHaveBeenCalledWith("approve");
});

it("blocks approval of an unreadable shot contract", () => {
  const c = controller();
  c.runMap.old!.snapshot.state = {
    ...c.runMap.old!.snapshot.state,
    status: "waiting_approval",
    proposal: {
      proposal_id: "proposal",
      authorization_revision: 1,
      candidate_hash: "hash",
      candidate: {
        kind: "shot_delivery",
        asset_id: "11111111-1111-4111-8111-111111111111",
        input: {
          source_start_ms: 0,
          duration_ms: 500,
          aspect_ratio: "1:1",
          fps: 25,
          project_format: "__proto__",
        },
      },
    },
  } as typeof c.runMap.old.snapshot.state;
  render(<ConversationThread conversation={c} projectID="project" />);
  expect(screen.getByRole("alert").textContent).toContain(
    "制作方案暂时无法读取",
  );
  expect(
    screen.getByRole("button", { name: "批准方案" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.queryByTestId("selected-shot")).toBeNull();
});

const quoteID = "5a5a0a1d-7b55-47dc-9d94-024c0efac5c1";
const selectedImage = "11111111-1111-4111-8111-111111111111";
function withQuote() {
  const c = controller();
  c.runMap.old!.snapshot.state = {
    ...c.runMap.old!.snapshot.state,
    status: "waiting_approval",
    proposal: {
      proposal_id: "proposal",
      authorization_revision: 1,
      candidate_hash: "hash",
      quote_micros: 120000,
      candidate: { operation_id: quoteID },
    },
  };
  return c;
}
function originalQuote() {
  return {
    id: quoteID,
    project_id: "project",
    status: "quoted",
    model_name: "视频模型",
    mode: "image2video",
    capability: "video.generate",
    quote_micros: 120000,
    quote_expires_at: new Date(Date.now() + 60000).toISOString(),
    params: { duration_seconds: 5 },
    inputs: [
      { role: "prompt", text: "镜头推进", sequence: 0 },
      { role: "first_frame", media_asset_id: selectedImage, sequence: 1 },
    ],
    outputs: [],
  };
}
it.each([
  ["上限一致", "51", 5100000, true],
  ["原单上限不符", "52", 5100000, false],
  ["批准额度不符", "51", 5200000, false],
  ["原单缺少授权明细", undefined, 5100000, false],
] as const)(
  "核对单笔视频预占及授权上限 · %s",
  async (_, cap, budget, valid) => {
    const c = withQuote();
    const detail = {
      version: "gateway.v1",
      amount_kind: "actual_usage",
      reserved_credits: "50",
      authorized_credits: "51",
      exact_credits: "50",
    };
    Object.assign(c.runMap.old!.snapshot.state.proposal!, {
      quote_micros: 5000000,
      budget_micros: budget,
      candidate: {
        operation_id: quoteID,
        authorized_micros: 5100000,
        quote_detail: detail,
      },
    });
    getOperation.mockResolvedValueOnce({
      ...originalQuote(),
      quote_micros: 5000000,
      ...(cap ? { quote_detail: { ...detail, authorized_credits: cap } } : {}),
    });
    render(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    const button = screen.getByRole("button", { name: "确认生成" });
    if (valid) {
      expect(await screen.findByText("首帧")).toBeTruthy();
      expect(screen.getByText("本次预占 50 积分，最多扣 51 积分")).toBeTruthy();
    } else {
      await screen.findByText(/无法读取生成内容|报价已失效/);
    }
    expect(button.hasAttribute("disabled")).toBe(!valid);
  },
);
it("核对原报价后才能批准，显示已选择的真实首帧和时长", async () => {
  const c = withQuote();
  getOperation.mockResolvedValueOnce(originalQuote());
  render(<ConversationThread conversation={c} projectID="project" writable />);
  const confirm = screen.getByRole("button", { name: "确认生成" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  expect(await screen.findByText("首帧")).toBeTruthy();
  expect(screen.getByTestId("selected-shot").getAttribute("data-asset")).toBe(
    selectedImage,
  );
  expect(screen.getByText(/视频模型 · 5 秒/)).toBeTruthy();
  expect(confirm.hasAttribute("disabled")).toBe(false);
  fireEvent.click(confirm);
  expect(c.command).toHaveBeenCalledWith("approve");
});
it("按清单中的角色和各自修订预览两端，保留首尾帧顺序", async () => {
  const c = withQuote(),
    quote = originalQuote();
  getOperation.mockResolvedValueOnce({
    ...quote,
    inputs: [
      quote.inputs[0],
      { ...quote.inputs[1], media_asset_revision: 3 },
      {
        role: "last_frame",
        sequence: 2,
        media_asset_id: quoteID,
        media_asset_revision: 7,
      },
    ],
  });
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(await screen.findByText("尾帧")).toBeTruthy();
  expect(
    screen
      .getAllByTestId("selected-shot")
      .map((e) => [e.dataset.asset, e.dataset.revision]),
  ).toEqual([
    [selectedImage, "3"],
    [quoteID, "7"],
  ]);
});
it.each([
  {
    inputs: [
      {
        role: "first_frame",
        media_asset_id: selectedImage,
        media_asset_revision: 0,
      },
    ],
  },
  { quote_micros: 200000 },
  { id: selectedImage },
  { status: "completed" },
  { quote_expires_at: "2020-01-01T00:00:00Z" },
])("单项任务与原单不符或已过期时仅允许驳回 $status", async (change) => {
  const c = withQuote();
  getOperation.mockResolvedValueOnce({ ...originalQuote(), ...change });
  render(<ConversationThread conversation={c} projectID="project" writable />);
  await screen.findByText(/无法读取生成内容|报价已失效/);
  expect(
    screen.getByRole("button", { name: "确认生成" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "驳回方案" }));
  expect(c.command).toHaveBeenCalledTimes(1);
  expect(c.command).toHaveBeenCalledWith("reject");
});
it("缺失原任务身份的生成提案不能退化成可批准的普通方案", async () => {
  const c = withQuote();
  c.runMap.old!.snapshot.state.proposal!.candidate.operation_id = "invalid";
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/无法读取生成内容/)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "批准方案" }).hasAttribute("disabled"),
  ).toBe(true);
});
it("确认卡展示冻结的张数和画质，等待回执时两种决策都不可重复提交", async () => {
  const c = withQuote();
  let resolve!: () => void;
  const pending = new Promise<void>((done) => {
    resolve = done;
  });
  c.command = jest.fn(() => pending);
  getOperation.mockResolvedValueOnce({
    ...originalQuote(),
    model_name: "图片模型",
    capability: "image.generate",
    mode: "text2image",
    output_count: 1,
    params: { quality: "medium", size: "1024x1536" },
    inputs: [{ role: "prompt", text: "雪中的车站", sequence: 0 }],
  });
  render(<ConversationThread conversation={c} projectID="project" writable />);
  const card = screen.getByRole("group", { name: "请确认创作方案" });
  expect(card.dataset.slot).toBe("approval-card");
  expect(await within(card).findByText(/1 张 · 中等画质 · 2:3/)).toBeTruthy();
  const approve = within(card).getByRole("button", { name: "确认生成" });
  const reject = within(card).getByRole("button", { name: "驳回方案" });
  expect(approve.closest('[data-slot="card-footer"]')).toBe(
    reject.closest('[data-slot="card-footer"]'),
  );
  expect(approve.closest('[data-slot="card-footer"]')).toBeTruthy();
  fireEvent.click(approve);
  expect(approve.hasAttribute("disabled")).toBe(true);
  expect(reject.hasAttribute("disabled")).toBe(true);
  fireEvent.click(reject);
  fireEvent.click(approve);
  expect(c.command).toHaveBeenCalledTimes(1);
  expect(c.command).toHaveBeenCalledWith("approve");
  await act(async () => {
    resolve();
    await pending;
  });
  expect(reject.hasAttribute("disabled")).toBe(false);
});

it("报价展示同一次请求的图片数量上限", async () => {
  const c = withQuote();
  getOperation.mockResolvedValueOnce({
    ...originalQuote(),
    model_name: "图片模型",
    capability: "image.generate",
    mode: "text2image",
    output_count: 2,
    params: { quality: "private_quality" },
    inputs: [{ role: "prompt", text: "车站", sequence: 0 }],
  });
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(await screen.findByText(/最多 2 张/)).toBeTruthy();
  expect(screen.queryByText(/private_quality/)).toBeNull();
});

function batchProposal() {
  const rows = [
    {
      operation_id: "operation-a",
      model_key: "image-model",
      mode: "text2image",
      final_prompt: "主角接过铜钱",
      quote_micros: 120000,
    },
    {
      operation_id: "operation-b",
      model_key: "video-model",
      mode: "text2video",
      final_prompt: "镜头移向城门",
      quote_micros: 230001,
    },
  ].map((row) => ({ ...row, price_version: "price", canvas_revision: 4 }));
  return {
    proposal_id: "proposal",
    candidate_hash: "hash",
    authorization_revision: 2,
    budget_micros: 350001,
    quote_micros: 350001,
    candidate: {
      kind: "operation_batch",
      batch_id: "batch-id",
      total_micros: 350001,
      items: rows,
      canvas_revision: 4,
    },
  };
}
function meteredBatchProposal() {
  const offer = batchProposal();
  const items = offer.candidate.items.map((it, i) => ({
    ...it,
    quote_micros: i === 0 ? 300000 : 5000000,
    ...(i === 1 ? { authorized_micros: 5100000 } : {}),
  }));
  return {
    ...offer,
    quote_micros: 5300000,
    budget_micros: 5400000,
    candidate: {
      ...offer.candidate,
      quote_unit: "credits",
      items,
      total_micros: 5300000,
      authorized_micros: 5400000,
    },
  };
}
it("批次不允许补扣时仍按预占积分展示", () => {
  const proposal = meteredBatchProposal();
  proposal.candidate.items[1]!.authorized_micros = 5000000;
  proposal.candidate.authorized_micros = proposal.budget_micros = 5300000;
  const c = batchController(proposal);
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("预占 50 积分")).toBeTruthy();
  expect(screen.getByText("合计预占 53 积分")).toBeTruthy();
  expect(screen.queryByText(/最多扣|¥/)).toBeNull();
});
it("shows a metered batch's reservation and each confirmed cap", () => {
  const c = batchController(meteredBatchProposal());
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("预占 50 积分，最多扣 51 积分")).toBeTruthy();
  expect(screen.getByText("合计预占 53 积分，最多扣 54 积分")).toBeTruthy();
  expect(screen.getByRole("button", { name: "确认全部 2 项" })).toBeTruthy();
});
it("blocks a metered batch if its item caps disagree with the approval", () => {
  const proposal = meteredBatchProposal();
  proposal.candidate.items[1]!.authorized_micros = 5200000;
  const c = batchController(proposal);
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.queryByRole("button", { name: "确认全部 2 项" })).toBeNull();
});
function batchController(proposal = batchProposal()) {
  const c = controller();
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: {
      ...c.runMap.old!.snapshot.state,
      status: "waiting_approval",
      proposal,
    },
  };
  return c;
}
it("批量任务逐项核对原参考，缺尾项时不能批准", async () => {
  const proposal = batchProposal();
  const ids = [quoteID, "4b92f3fb-6b17-4a6e-9999-128213629e0b"];
  for (const [i, row] of proposal.candidate.items.entries()) {
    row.operation_id = ids[i]!;
    row.mode = "image2video";
  }
  const c = batchController(proposal);
  getOperation.mockResolvedValueOnce(originalQuote()).mockResolvedValueOnce({
    ...originalQuote(),
    id: ids[1],
    quote_micros: 230001,
    inputs: [],
  });
  render(<ConversationThread conversation={c} projectID="project" writable />);
  const confirm = screen.getByRole("button", { name: "确认全部 2 项" });
  expect(confirm.hasAttribute("disabled")).toBe(true);
  expect(await screen.findByText("首帧")).toBeTruthy();
  expect(await screen.findByText(/报价已失效/)).toBeTruthy();
  expect(getOperation).toHaveBeenCalledTimes(2);
  fireEvent.click(confirm);
  expect(c.command).not.toHaveBeenCalled();
});
it("按清单中最早到期的一项禁用整批确认，同时保留驳回", () => {
  const proposal = batchProposal();
  Object.assign(proposal.candidate.items[0]!, {
    expires_at: "2099-01-01T00:00:00Z",
  });
  Object.assign(proposal.candidate.items[1]!, {
    expires_at: "2019-01-01T00:00:00Z",
  });
  const c = batchController(proposal);
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/清单中有报价已失效/)).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "确认全部 2 项" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "驳回方案" }));
  expect(c.command).toHaveBeenCalledWith("reject");
});
it("lists the frozen prompts, models, and exact prices in quote order before one batch approval", () => {
  const c = batchController();
  render(<ConversationThread conversation={c} projectID="project" writable />);
  const list = screen.getByRole("list", { name: "待确认的生成任务" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    expect.stringContaining("主角接过铜钱"),
    expect.stringContaining("镜头移向城门"),
  ]);
  expect(rows[0]?.textContent).toContain("文生图 · image-model");
  expect(rows[1]?.textContent).toContain("文生视频 · video-model");
  expect(rows[0]?.textContent).toContain("¥0.12");
  expect(rows[1]?.textContent).toContain("¥0.230001");
  expect(screen.getByText("预计预留合计 ¥0.350001")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认全部 2 项" }));
  expect(c.command).toHaveBeenCalledTimes(1);
  expect(c.command).toHaveBeenCalledWith("approve");
});
it("distinguishes identical prompts and models by the frozen public generation settings", () => {
  const proposal = batchProposal();
  const [first, second] = proposal.candidate.items;
  Object.assign(first!, {
    mode: second!.mode,
    model_key: second!.model_key,
    final_prompt: second!.final_prompt,
    params: {
      duration_seconds: 5,
      aspect_ratio: "16:9",
      resolution: "720p",
      quality: "high",
      internal_key: "PRIVATE-DATA",
    },
  });
  Object.assign(second!, {
    params: {
      duration_ms: 8500,
      aspect_ratio: "9:16",
      resolution: "1080p",
      width: 1080,
      height: 1920,
      size: null,
    },
  });
  render(
    <ConversationThread
      conversation={batchController(proposal)}
      projectID="project"
      writable
    />,
  );
  const [a, b] = within(
    screen.getByRole("list", { name: "待确认的生成任务" }),
  ).getAllByRole("listitem");
  expect(a!.textContent).toContain("时长 5 秒");
  expect(a!.textContent).toContain("画幅 16:9");
  expect(a!.textContent).toContain("分辨率 720p");
  expect(a!.textContent).not.toContain("画质 high");
  expect(b!.textContent).toContain("时长 8.5 秒");
  expect(b!.textContent).toContain("画幅 9:16");
  expect(b!.textContent).toContain("分辨率 1080p");
  expect(b!.textContent).not.toContain("宽 1080 像素");
  expect(b!.textContent).not.toContain("高 1920 像素");
  expect(b!.textContent).not.toContain("尺寸");
  expect(a!.textContent).not.toContain("PRIVATE-DATA");
  expect(a!.textContent).not.toContain("internal_key");
});
it.each([
  "wrong total",
  "repeated operation",
  "empty list",
  "missing prompt",
  "wrong envelope",
])("blocks an incomplete or inconsistent frozen list: %s", (problem) => {
  const proposal = batchProposal();
  const { items } = proposal.candidate;
  if (problem === "wrong total") proposal.candidate.total_micros = 1;
  if (problem === "repeated operation")
    items[1]!.operation_id = items[0]!.operation_id;
  if (problem === "empty list") items.length = 0;
  if (problem === "missing prompt") items[0]!.final_prompt = "";
  if (problem === "wrong envelope") proposal.quote_micros++;
  const c = batchController(proposal);
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByRole("alert").textContent).toContain("生成清单或报价");
  expect(
    screen.getByRole("button", { name: "批准方案" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "驳回方案" }));
  expect(c.command).toHaveBeenCalledTimes(1);
  expect(c.command).toHaveBeenCalledWith("reject");
});
it("keeps a previous batch visible without enabling a decision", () => {
  const c = batchController();
  c.activeRunID = "other-run";
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByRole("list", { name: "待确认的生成任务" })).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "确认全部 2 项" })
      .hasAttribute("disabled"),
  ).toBe(true);
});
it("工作室确认后只说明已提交，任务卡接管实际交付状态", () => {
  const c = controller();
  const snap = c.runMap.old!.snapshot;
  snap.state.status = "completed";
  snap.events = [
    {
      event_type: "run.completed",
      payload: { operation_id: quoteID, decision_id: "decision" },
    },
  ];
  render(
    <ConversationThread conversation={c} projectID="project" drama writable />,
  );
  expect(screen.queryByText("已完成")).toBeNull();
  expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
});
it.each(["workflow", "single receipt", "batch receipt", "ordinary"])(
  "keeps paid completion distinct from an ordinary retryable reply: %s",
  (source) => {
    const c = controller();
    const base = c.runMap.old!.snapshot;
    const state = {
      ...base.state,
      status: "completed",
      ...(source === "workflow" ? { workflow_run_id: "temporal:old" } : {}),
    };
    const receipt =
      source === "single receipt"
        ? { operation_id: "operation", reservation_id: "reservation" }
        : source === "batch receipt"
          ? { batch_id: "batch", confirmed_count: 2 }
          : {};
    c.runMap.old!.snapshot = {
      ...base,
      state,
      events: [
        {
          event_type: "run.completed",
          payload: { decision_id: "decision", ...receipt },
        },
      ],
    };
    render(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    expect(Boolean(screen.queryByRole("button", { name: "重新生成" }))).toBe(
      source === "ordinary",
    );
  },
);
it.each([
  { error_code: "execution_outcome_unknown" },
  { failure: { code: "execution_outcome_unknown" } },
])(
  "only offers a read of the original run when the approval outcome is unknown",
  (error) => {
    const c = controller();
    const old = c.runMap.old!.snapshot;
    c.runMap.old!.snapshot = {
      ...old,
      state: { ...old.state, status: "failed", ...error },
    };
    render(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    expect(screen.getByText("原任务提交结果待核对")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "暂停以核对原任务" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "刷新原任务" }));
    expect(c.loadRun).toHaveBeenCalledTimes(1);
    expect(c.loadRun).toHaveBeenCalledWith("old");
    expect(c.command).not.toHaveBeenCalled();
    expect(c.retry).not.toHaveBeenCalled();
  },
);
it.each([
  { confirmed_writes: 1, unconfirmed_writes: 0 },
  { confirmed_writes: 0, unconfirmed_writes: 1 },
])(
  "shows partial delivery without offering a repeat of the entire run",
  (partial) => {
    const c = controller();
    const run = c.runMap.old!;
    run.snapshot = {
      ...run.snapshot,
      events: [
        { event_type: "run.failed", payload: { partial_delivery: partial } },
      ],
    };
    const text = partial.confirmed_writes
      ? "已确认 1 项写入。"
      : "1 项写入待核实，请勿重复提交。";
    run.messages[0]!.content = text;
    render(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
  },
);
it("具体失败原因在原位显示一次，短剧面板不叠加通用说明", () => {
  const c = controller(),
    run = c.runMap.old!;
  run.messages = [];
  run.snapshot.events = [
    {
      event_type: "run.failed",
      payload: {
        input_issue: { kind: "material", problem: "timeout" },
        reason: "gateway_exception",
      },
    },
  ];
  const { container } = render(
    <ConversationThread conversation={c} projectID="project" writable drama />,
  );
  expect(
    screen.getAllByText("参考素材或引用消息读取超时，请稍后重试。"),
  ).toHaveLength(1);
  expect(container.textContent).not.toMatch(
    /回复失败|没有收到可展示|gateway_exception/,
  );
  expect(screen.getByRole("button", { name: "重新生成" })).toBeTruthy();
});

it("没有正文和制作结果的完成回执不会留下空白回答", () => {
  const c = controller(),
    run = c.runMap.old!;
  run.messages = [];
  run.snapshot.state.status = "completed";
  const thread = () => (
    <ConversationThread conversation={c} projectID="project" writable />
  );
  const { rerender } = render(thread());
  expect(screen.getByText("本轮没有可展示的回复")).toBeTruthy();
  run.messages = [
    { ...controller().runMap.old!.messages[0]!, kind: "operation" },
  ];
  rerender(thread());
  expect(screen.queryByText("本轮没有可展示的回复")).toBeNull();
});

it("未返回结果时可以只编辑原提问，不会重发或带入派生指令", () => {
  const c = controller();
  const run = c.runMap.old!;
  run.messages = [];
  run.snapshot.state.failure = { code: "execution_failed" };
  run.snapshot.input!.plain_text = "把渡口的雨夜拆成八镜。";
  c.draft = emptyPromptDraft();
  const change = mockFn();
  const focus = mockFn();
  c.changeDraft = change;
  const thread = (writable = true) => (
    <ConversationThread
      conversation={c}
      projectID="project"
      standalone
      writable={writable}
      onFocusComposer={focus}
    />
  );
  const { rerender } = render(thread());
  const edit = () => screen.queryByRole("button", { name: "编辑原文" });
  expect(screen.getByRole("button", { name: "重新生成" })).toBeTruthy();
  fireEvent.click(edit()!);
  expect(change).toHaveBeenCalledTimes(1);
  const draft = change.mock.calls[0][0] as typeof c.draft;
  expect(draft.document.content[0].content).toEqual([
    { type: "text", text: run.snapshot.input!.plain_text },
  ]);
  expect(focus).toHaveBeenCalledTimes(1);
  expect(c.retry).not.toHaveBeenCalled();
  c.draft = draft;
  rerender(thread());
  expect(edit()).toBeNull();
  c.draft = emptyPromptDraft();
  rerender(thread(false));
  expect(edit()).toBeNull();
  c.unresolved = ["old"];
  rerender(thread());
  expect(edit()).toBeNull();
  c.unresolved = [];
  run.snapshot.input!.references_unavailable = true;
  rerender(thread());
  expect(edit()).toBeNull();
});

it.each(["provider_pre_send_failed", "execution_failed"])(
  "跨集审稿失败后仅带回原要求和原技能，换模型须另行发送（%s）",
  (code) => {
    const c = controller();
    const run = c.runMap.old!;
    const s = run.snapshot;
    run.messages = [];
    s.state.failure = { code };
    const prompt = "请按顺序通读第 7 集至第 10 集，核对道具交接。";
    s.input!.plain_text = prompt;
    const skill = {
      builtin_name: "episode-continuity-review",
      skill_id: "reviewer",
      version: "2",
      role: "continuity_reviewer",
      resource_hash: "b".repeat(64),
    };
    s.manifest = {
      builtin_skills: [
        { name: skill.builtin_name, digest: skill.resource_hash },
      ],
    };
    c.skills = [{ ...skill, enabled: true, name: "跨集审稿" }];
    c.settings = { skills: [], modelKey: "chosen" };
    c.changeDraft = mockFn();
    c.changeSettings = mockFn();
    c.draft = emptyPromptDraft();
    const thread = () => (
      <ConversationThread conversation={c} drama projectID="project" writable />
    );
    const { rerender } = render(thread());
    const button = () => screen.queryByRole("button", { name: "带回审稿要求" });
    const notice = screen.getByText(/模型与偏好/);
    expect(notice.textContent?.includes("模型请求未发出")).toBe(
      code === "provider_pre_send_failed",
    );
    expect(notice.textContent).not.toMatch(/扣费|积分|execution_failed/);
    fireEvent.click(button()!);
    expect(c.changeSettings).toHaveBeenCalledWith({
      modelKey: "chosen",
      skills: [skill],
    });
    expect(c.changeDraft).toHaveBeenCalledTimes(1);
    const draft = (c.changeDraft as ReturnType<typeof mockFn>).mock.calls[0][0];
    expect(JSON.stringify(draft)).toContain(prompt);
    expect(JSON.stringify(draft)).not.toContain(s.goal);
    expect(c.retry).not.toHaveBeenCalled();
    c.draft = draft;
    rerender(thread());
    expect(button()).toBeNull();
    c.draft = emptyPromptDraft();
    s.input!.media_pins = [{ id: "reference" } as never];
    rerender(thread());
    expect(button()).toBeNull();
    s.input!.media_pins = [];
    c.unresolved = ["old"];
    rerender(thread());
    expect(button()).toBeNull();
  },
);

it("分集拆解会话引导切换解析模型，不提示更改对话模型", () => {
  const c = controller(),
    run = c.runMap.old!;
  run.messages = [];
  run.snapshot.manifest = { asset_delivery: "library" };
  run.snapshot.events = [
    {
      event_type: "run.failed",
      payload: {
        code: "provider_pre_send_failed",
        reason: "private route details",
      },
    },
  ];
  render(
    <ConversationThread conversation={c} projectID="project" drama writable />,
  );
  expect(screen.getByText(/切换解析模型/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(
    /切换对话模型|private route details/,
  );
});

it("keeps an ordinary failed reply retryable without showing reconciliation", () => {
  const c = controller();
  c.runMap.old!.messages = [];
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("回复失败")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "暂停以核对原任务" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
  expect(c.retry).toHaveBeenCalledWith("old");
});

it.each(["needs_reconciliation", "failed"])(
  "recovers the original %s root through pause/resume when its outcome is unresolved",
  (status) => {
    const c = controller();
    c.unresolved = ["old"];
    c.runMap.old!.snapshot = {
      ...c.runMap.old!.snapshot,
      execution_available: true,
      state: { ...c.runMap.old!.snapshot.state, status },
      recovery:
        status === "failed"
          ? []
          : [{ kind: "run", parked_at: "2026-11-12T00:00:00Z" }],
    };
    const view = render(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    fireEvent.click(screen.getByRole("button", { name: "暂停以核对原任务" }));
    expect(c.command).toHaveBeenCalledWith("pause");
    c.runMap.old!.snapshot.state.status = "paused";
    view.rerender(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    fireEvent.click(screen.getByRole("button", { name: "继续创作" }));
    expect(c.command).toHaveBeenCalledWith("resume");
    c.runMap.old!.snapshot.execution_available = false;
    view.rerender(
      <ConversationThread conversation={c} projectID="project" writable />,
    );
    expect(
      (screen.getByRole("button", { name: "继续创作" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  },
);

it("分集资产任务沿用核对清单的失败解释，不暴露模型原文或暗示已尝试写入画布", () => {
  const c = controller();
  const snapshot = c.runMap.old!.snapshot;
  snapshot.manifest = { ...snapshot.manifest, asset_delivery: "library" };
  snapshot.state = { ...snapshot.state, status: "failed" };
  const fail = (reason: string) => {
    snapshot.events = [
      {
        event_type: "run.failed",
        payload: { code: "domain_contract_mismatch", reason },
      },
    ];
  };
  fail("返回了多余字段，未写入画布。");
  const view = render(
    <ConversationThread conversation={c} projectID="project" writable />,
  );
  expect(screen.getByText("返回了多余字段，本集未入库。")).toBeTruthy();
  fail("模型原文 xyz");
  view.rerender(
    <ConversationThread conversation={c} projectID="project" writable />,
  );
  expect(screen.queryByText(/xyz/)).toBeNull();
  expect(
    screen.getByText("卡片格式或内容未通过校验，本集未入库。"),
  ).toBeTruthy();
});

it("普通分镜格式不完整时说明未写入，不直接显示后台异常", () => {
  const c = controller();
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: { ...c.runMap.old!.snapshot.state, status: "failed" },
    events: [
      {
        event_type: "run.failed",
        payload: {
          code: "domain_contract_mismatch",
          reason: "分镜格式不完整，未写入画布。请重试。",
        },
      },
    ],
  };
  const view = render(
    <ConversationThread conversation={c} projectID="project" writable />,
  );
  expect(screen.getByText("分镜格式不完整，未写入画布。")).toBeTruthy();
  c.runMap.old!.snapshot.events = [
    {
      event_type: "run.failed",
      payload: { code: "domain_contract_mismatch", reason: "内部调试信息 xyz" },
    },
  ];
  view.rerender(
    <ConversationThread conversation={c} projectID="project" writable />,
  );
  expect(screen.queryByText(/内部调试信息/)).toBeNull();
});

it("整集任务在首场中断时仍显示具体原因，并可返回原集", () => {
  const c = controller();
  const episode = "b45a1a35-a725-4ddf-bacc-13af5a1656f8";
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: { ...c.runMap.old!.snapshot.state, status: "failed" },
    manifest: { script_episode: { episode_id: episode } },
    events: [
      {
        event_type: "run.failed",
        payload: {
          code: "domain_contract_mismatch",
          reason: "第一场分镜不完整",
        },
      },
    ],
  };
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("第一场分镜不完整")).toBeTruthy();
  expect(screen.queryByText("回复失败")).toBeNull();
  expect(
    screen.getByRole("link", { name: "返回整集制作" }).getAttribute("href"),
  ).toBe("/short-drama/project?tab=episodes&episode=" + episode);
});

it("shows the assistant reply without exposing stored reasoning", () => {
  const c = controller();
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: { ...c.runMap.old!.snapshot.state, status: "completed" },
  };
  c.runMap.old!.messages = [
    {
      message_id: "reasoning-1",
      run_id: "old",
      conversation_id: 1,
      part_index: 0,
      sequence: "1:0",
      kind: "reasoning",
      content: "先检索项目设定，再组织分镜节奏。",
    },
    {
      message_id: "assistant-1",
      run_id: "old",
      conversation_id: 1,
      part_index: 0,
      sequence: "1:1",
      kind: "assistant",
      content: "最终分镜建议如下。",
    },
  ];
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText("最终分镜建议如下。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "思考过程" })).toBeNull();
  expect(screen.queryByText("先检索项目设定，再组织分镜节奏。")).toBeNull();
  expect(screen.getAllByRole("button", { name: "复制回复" })).toHaveLength(1);
});

it("核对多集时按真实工具回执显示检索与查阅次数，不虚报已读集数", () => {
  const c = controller();
  c.active = true;
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: { ...c.runMap.old!.snapshot.state, status: "running" },
  };
  c.runMap.old!.messages = [];
  c.runMap.old!.streaming = {
    reasoningActive: false,
    messages: [],
    activeTools: [],
    activeDelegations: [],
    sourceActivity: { searches: 6, reads: 9 },
  };
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/已检索 6 次 · 查阅依据 9 次/)).toBeTruthy();
  expect(screen.queryByText(/已读 9 集/)).toBeNull();
});

it("shows live activity and the streaming reply without exposing reasoning or internal tool names", () => {
  const c = controller();
  c.active = true;
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: { ...c.runMap.old!.snapshot.state, status: "running" },
  };
  c.runMap.old!.messages = [];
  c.runMap.old!.streaming = {
    reasoningActive: true,
    messages: [{ id: "m1", blocks: ["这里是正在生成的回复内容"] }],
    activeTools: [{ id: "tc-1", name: "search_project_evidence" }],
    activeDelegations: [],
  };
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/^正在检索项目资料…?$/)).toBeTruthy();
  expect(screen.queryByText(/search_project_evidence/)).toBeNull();
  expect(screen.queryByText("正在比对人物小传与当前场次")).toBeNull();
  expect(screen.getByText("这里是正在生成的回复内容")).toBeTruthy();
});

it("回看其他任务时保留旧活动入口，但只播报当前活动", () => {
  const c = controller();
  const run = c.runMap.old!;
  run.snapshot = {
    ...run.snapshot,
    state: {
      ...run.snapshot.state,
      status: "completed",
      plan: [{ id: "step", title: "检查分镜", status: "completed" }],
    },
  };
  c.activeRunID = "new";
  const { container, rerender } = render(
    <ConversationThread conversation={c} projectID="project" />,
  );
  const activity = () =>
    within(container.querySelector<HTMLElement>('[data-slot="run-activity"]')!);
  expect(activity().getByRole("button", { name: "已完成 1 步" })).toBeTruthy();
  expect(activity().queryByRole("status")).toBeNull();
  rerender(
    <ConversationThread
      conversation={{ ...c, activeRunID: "old" }}
      projectID="project"
    />,
  );
  expect(activity().getByRole("status").textContent).toBe("已完成 1 步");
});

it("展开公开计划时保留六种状态和并行顺序，不展示内部标识", () => {
  const c = controller();
  const run = c.runMap.old!;
  run.snapshot = {
    ...run.snapshot,
    state: { ...run.snapshot.state, status: "running" },
  };
  const statuses = [
    ["completed", "done", "已完成"],
    ["running", "working", "执行中"],
    ["running", "working", "执行中"],
    ["pending", "waiting", "待执行"],
    ["waiting_approval", "waiting", "等待确认"],
    ["skipped", "cancelled", "已跳过"],
    ["failed", "failed", "未完成"],
  ] as const;
  run.taskPlan = {
    plan_id: "internal-plan",
    version: 1,
    replan_count: 0,
    steps: statuses.map(([status], index) => ({
      step_id: "internal-key-" + index,
      title: "创作步骤 " + (index + 1),
      duration_ms: index === 0 ? 2416 : undefined,
      kind: "text",
      role: "script",
      depends_on: [],
      status,
      error_code: "INTERNAL_ERROR",
    })),
  };
  const { container } = render(
    <ConversationThread conversation={c} projectID="project" />,
  );
  const expand = screen.getByRole("button", { name: /等待确认：创作步骤 5/ });
  expect(expand.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(expand);
  expect(expand.closest('[data-slot="trace"]')).toBeTruthy();
  const cards = container.querySelectorAll('[data-slot="task-card"]');
  expect(cards).toHaveLength(statuses.length);
  expect(screen.getByText("2.4 秒")).toBeTruthy();
  statuses.forEach(([, state, label], index) => {
    const card = cards[index]!;
    expect(card.getAttribute("data-state")).toBe(state);
    expect(card.textContent).toContain("创作步骤 " + (index + 1));
    expect(card.textContent).toContain(label);
  });
  expect(container.textContent).not.toMatch(/internal-|INTERNAL_ERROR/);
  fireEvent.click(expand);
  expect(expand.getAttribute("aria-expanded")).toBe("false");
});

it("uses the step status and public output summary in the short-drama thread", () => {
  const c = controller();
  const run = c.runMap.old!;
  run.snapshot = {
    ...run.snapshot,
    state: { ...run.snapshot.state, status: "waiting_approval" },
  };
  run.taskPlan = {
    plan_id: "storyboard",
    version: 1,
    replan_count: 0,
    steps: [
      {
        step_id: "review",
        title: "核对分镜",
        kind: "review",
        role: "producer",
        depends_on: [],
        status: "waiting_approval",
        output_summary: "已整理三场分镜，等待确认。",
      },
    ],
  };
  run.streaming = {
    reasoningActive: false,
    messages: [],
    activeTools: [],
    activeDelegations: [],
  };

  render(<ConversationThread conversation={c} projectID="project" drama />);

  const plan = screen.getByRole("button", { name: /等待确认：核对分镜/ });
  expect(screen.queryByText(/已整理三场分镜/)).toBeNull();
  fireEvent.click(plan);
  expect(screen.getByText(/已整理三场分镜，等待确认。/)).toBeTruthy();
  expect(screen.queryByText("内部推理片段")).toBeNull();
});

it.each(["run.failed", "run.cancelled"])(
  "restores committed work from %s after reload",
  (event_type) => {
    const c = controller();
    const original = c.runMap.old!.snapshot;
    const run = mergeRun(undefined, {
      ...original,
      state: {
        ...original.state,
        status: event_type === "run.failed" ? "failed" : "stopped",
      },
      events: [
        {
          event_type: "canvas.scene.applied",
          payload: {
            canvas_id: "canvas",
            created_node_ids: ["a", "b"],
            created_count: 2,
          },
        },
        {
          event_type,
          payload: {
            task_plan: {
              plan_id: "story",
              steps: [
                {
                  step_id: "s1",
                  title: "核对分镜",
                  status: "completed",
                  output_summary: "保留原分镜。",
                },
              ],
            },
          },
        },
      ],
    });
    expect(run.taskPlan?.steps[0]?.output_summary).toBe("保留原分镜。");
    c.runMap.old = run;
    const open = mockFn();
    render(
      <ConversationThread
        conversation={c}
        projectID="project"
        writable
        onOpenCanvasScene={open}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "在画布中查看" }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({
        canvasId: "canvas",
        createdNodeIds: ["a", "b"],
      }),
    );
  },
);

it("displays automatic canvas sync summary from persisted run.completed and opens canvas on click", () => {
  const c = controller();
  c.runMap.old!.snapshot = {
    ...c.runMap.old!.snapshot,
    state: { ...c.runMap.old!.snapshot.state, status: "completed" },
    events: [
      {
        event_type: "run.completed",
        payload: {
          canvas_scene: {
            canvas_id: "00000000-0000-4000-8000-000000000099",
            focus_node_id: "00000000-0000-4000-8000-000000000101",
            created_node_ids: ["00000000-0000-4000-8000-000000000101"],
            created_count: 4,
          },
        },
      },
    ],
  };
  const onOpenCanvasScene = mockFn();
  render(
    <ConversationThread
      conversation={c}
      projectID="project"
      writable
      onOpenCanvasScene={onOpenCanvasScene}
    />,
  );
  expect(screen.getByText("已同步到画布")).toBeTruthy();
  expect(screen.queryByText(/个节点到画布/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "在画布中查看" }));
  expect(onOpenCanvasScene).toHaveBeenCalledWith({
    canvasId: "00000000-0000-4000-8000-000000000099",
    focusNodeId: "00000000-0000-4000-8000-000000000101",
    createdNodeIds: ["00000000-0000-4000-8000-000000000101"],
    createdCount: 4,
  });
});

it("binds each frozen shot title to its price and disables approval for a duplicated or mixed target", () => {
  const proposal = batchProposal();
  const items = proposal.candidate.items;
  for (const [i, row] of items.entries())
    Object.assign(row, {
      mode: "text2video",
      canvas_id: "canvas",
      node_id: "card-" + i,
      draft_shot_id: "shot-" + i,
      draft_shot_title: i ? "分镜 · 5 号站台" : "分镜 · 2 号站台",
    });
  const { rerender } = render(
    <ConversationThread
      conversation={batchController(proposal)}
      projectID="project"
      writable
    />,
  );
  const rows = within(
    screen.getByRole("list", { name: "待确认的生成任务" }),
  ).getAllByRole("listitem");
  expect(rows[0]?.textContent).toContain("分镜 · 2 号站台");
  expect(rows[1]?.textContent).toContain("分镜 · 5 号站台");
  for (const patch of [
    { node_id: "card-0" },
    { draft_shot_id: "shot-0" },
    { draft_shot_title: "" },
    { canvas_revision: 3 },
    { canvas_id: "another" },
  ]) {
    const changed = structuredClone(proposal);
    Object.assign(changed.candidate.items[1]!, patch);
    rerender(
      <ConversationThread
        conversation={batchController(changed)}
        projectID="project"
        writable
      />,
    );
    expect(screen.getByText(/生成清单或报价不完整/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "确认全部 2 项" })).toBeNull();
  }
});

it("shows a known rolled-back approval without suggesting blind replay", () => {
  const c = controller();
  const old = c.runMap.old!.snapshot;
  c.runMap.old!.snapshot = {
    ...old,
    state: {
      ...old.state,
      status: "failed",
      failure: { code: "operation_not_admitted" },
    },
  };
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/未派单，未扣除生成积分/)).toBeTruthy();
  expect(screen.queryByText(/容量不足/)).toBeNull();
  expect(screen.queryByText("回复失败")).toBeNull();
  expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
  expect(screen.queryByText("原任务提交结果待核对")).toBeNull();
});

it.each([false, true])(
  "preserves in-flight choices when a response commits and appends only an explicit answer with studio %s",
  (drama) => {
    const c = controller(),
      run = c.runMap.old!;
    const change = mockFn();
    Object.assign(c, {
      changeDraft: change,
      draft: { document: { content: [] }, references: [] },
    });
    const prefix =
      '请选一个线索\n```studio-ui\n{"component":"Choice","label":"线索","options":["雨伞","车票"]}\n';
    run.snapshot.state.status = "running";
    run.messages = [];
    run.streaming = {
      reasoningActive: false,
      activeTools: [],
      activeDelegations: [],
      messages: [{ id: "m", blocks: [prefix + '{"com'] }],
    };
    const view = () => (
      <ConversationThread
        drama={drama}
        writable
        projectID="project"
        conversation={c}
      />
    );
    const { rerender } = render(view());
    expect(screen.queryByText(/studio-ui|component/)).toBeNull();
    expect(screen.getByText("请选一个线索").textContent).toBe("请选一个线索");
    fireEvent.click(screen.getByText("车票"));
    expect(change).not.toHaveBeenCalled();
    const text =
      prefix + '{"component":"Text","label":"地点"}\n```\n等待你的选择';
    run.messages = [
      {
        ...controller().runMap.old!.messages[0]!,
        message_id: "m",
        content: text,
      },
    ];
    run.snapshot.state.status = "completed";
    rerender(view());
    const selected = screen.getByRole("button", { name: "车票" });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(selected.closest('[data-slot="option-list"]')).toBeTruthy();
    expect(selected.closest('[data-slot="elicitation-form"]')).toBeTruthy();
    const apply = screen.getByRole("button", { name: "放入草稿" });
    expect(apply.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("地点"), {
      target: { value: "钟楼" },
    });
    fireEvent.click(apply);
    expect(change).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(change.mock.calls)).toContain(
      "线索：车票\\n地点：钟楼",
    );
    expect(screen.getByText("等待你的选择")).toBeTruthy();
  },
);

it("restores the streamed choices when a model adds an optional detail with a placeholder", () => {
  const c = controller(),
    run = c.runMap.old!,
    change = mockFn();
  Object.assign(c, {
    changeDraft: change,
    draft: { document: { content: [] }, references: [] },
  });
  run.snapshot.state.status = "completed";
  run.messages[0]!.content = [
    "```studio-ui",
    '{"component":"Heading","label":"先挑方向，暂不定稿"}',
    '{"component":"Choice","label":"手里握什么","options":["捏皱的信","缆绳"]}',
    '{"component":"Text","label":"补充一个细节（可选输入）","placeholder":"比如：手上的旧疤"}',
    '{"component":"Text","label":"动作","optional":true}',
    "```",
  ].join("\n");
  render(
    <ConversationThread drama writable projectID="project" conversation={c} />,
  );
  const apply = screen.getByRole("button", { name: "放入草稿" });
  expect(apply.hasAttribute("disabled")).toBe(true);
  expect(screen.getByPlaceholderText("比如：手上的旧疤")).toBeTruthy();
  fireEvent.click(screen.getByText("捏皱的信"));
  expect(apply.hasAttribute("disabled")).toBe(false);
  fireEvent.change(screen.getByLabelText(/动作/), {
    target: { value: "  回头  " },
  });
  fireEvent.click(apply);
  const draft = JSON.stringify(change.mock.calls);
  expect(draft).toContain("手里握什么：捏皱的信\\n动作：回头");
  expect(screen.getByText("先挑方向，暂不定稿")).toBeTruthy();
  expect(draft).not.toMatch(/旧疤|补充一个细节|可选|暂不定稿/);
});

it("reuses choices from a previous completed reply as editable text without resending, replacing or approving", () => {
  const c = controller();
  const run = c.runMap.old!;
  const change = mockFn();
  const first = {
    type: "paragraph",
    content: [{ type: "text", text: "保留开头" }],
  };
  const refs = [{ id: "pinned" }];
  const initial = { document: { content: [first] }, references: refs };
  Object.assign(c, {
    changeDraft: change,
    activeRunID: "later",
    draft: initial,
  });
  run.snapshot.state.status = "completed";
  run.messages[0]!.content = [
    "```studio-ui",
    '{"component":"Heading","label":"确认图片"}',
    '{"component":"Choice","label":"道具","options":["红伞","钥匙"]}',
    '{"component":"Text","label":"细节","optional":true}',
    "```",
  ].join("\n");
  const view = () => (
    <ConversationThread drama writable projectID="project" conversation={c} />
  );
  const { rerender } = render(view());
  const answer = screen.getByRole("button", { name: "红伞" });
  fireEvent.click(answer);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "放入草稿" }));
  const next = {
    document: {
      content: [
        first,
        {
          type: "paragraph",
          content: [{ type: "text", text: "道具：红伞" }],
        },
      ],
    },
    references: refs,
  };
  expect(change).toHaveBeenCalledWith(next);
  Object.assign(c, { draft: next });
  rerender(view());
  const added = screen.getByRole("button", { name: "已放入草稿" });
  expect(added.hasAttribute("disabled")).toBe(true);
  fireEvent.click(added);
  expect(change).toHaveBeenCalledTimes(1);
  Object.assign(c, { draft: initial });
  rerender(view());
  expect(
    screen.getByRole("button", { name: "放入草稿" }).hasAttribute("disabled"),
  ).toBe(false);
  expect(c.command).not.toHaveBeenCalled();
  expect(c.retry).not.toHaveBeenCalled();
});

it.each(["locked", "busy", "incomplete", "failed", "readonly"])(
  "does not offer an unusable or unsafe studio input in a %s thread",
  (problem) => {
    const c = controller();
    const run = c.runMap.old!;
    c.activeRunID = "later";
    c.canStartSubmission = problem !== "busy";
    run.snapshot.state.status = problem === "failed" ? "failed" : "completed";
    run.snapshot.history_incomplete = problem === "incomplete";
    run.messages[0]!.content =
      '```studio-ui\n{"component":"Choice","label":"道具","options":["红伞","钥匙"]}\n```';
    render(
      <ConversationThread
        drama
        writable={problem !== "readonly"}
        canEditDraft={problem !== "locked"}
        projectID="project"
        conversation={c}
      />,
    );
    expect(screen.queryByText("放入草稿")).toBeNull();
    expect(
      screen.getByRole("button", { name: "红伞" }).hasAttribute("disabled"),
    ).toBe(true);
  },
);

it("回看创作卡，只标记紧邻下一轮中明确发送的选项", () => {
  const c = controller();
  const original = c.runMap.old!;
  original.snapshot.state.status = "completed";
  original.messages[0]!.content = [
    "```studio-ui",
    '{"component":"Choice","label":"线索？","options":["车票","红伞"]}',
    '{"component":"Multi","label":"色彩","options":["红","绿","黄"],"when":{"label":"线索？","equals":"红伞"}}',
    "```",
  ].join("\n");
  const next = structuredClone(original);
  next.snapshot.root_run_id = "new";
  next.snapshot.input!.plain_text =
    "线索：红伞\n色彩：黄、红\n把它们写进第一镜。";
  next.messages[0]!.content = "第一镜";
  c.runMap.new = next;
  c.activeRunID = "new";
  c.summaries = [
    ...c.summaries,
    { ...c.summaries[0]!, root_run_id: "new", accepted_revision: 2 },
  ];
  const thread = () => (
    <ConversationThread
      conversation={c}
      projectID="project"
      writable
      standalone
    />
  );
  const view = render(thread());
  const option = (name: string) => screen.getByRole("button", { name });
  for (const label of ["红伞", "红", "黄"]) {
    expect(option(label).getAttribute("aria-pressed")).toBe("true");
    expect(option(label).hasAttribute("disabled")).toBe(true);
  }
  expect(option("绿").getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByText("放入草稿")).toBeNull();

  next.snapshot.input!.plain_text = "线索：红伞\n色彩：黄、红、黄";
  view.rerender(thread());
  expect(option("黄").getAttribute("aria-pressed")).toBe("false");
  for (const text of [
    "线索：红伞\n线索：车票",
    "线索：红伞换车票",
    "引用线索：红伞",
    "",
  ]) {
    next.snapshot.input!.plain_text = text;
    view.rerender(thread());
    expect(option("红伞").getAttribute("aria-pressed")).toBe("false");
    expect(option("车票").getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText("色彩")).toBeNull();
  }
  next.snapshot.input!.plain_text = "线索：红伞";
  next.snapshot.history_incomplete = true;
  view.rerender(thread());
  expect(option("红伞").getAttribute("aria-pressed")).toBe("false");
});

it("uses model-defined branches and omits answers hidden after a choice changes", () => {
  const c = controller(),
    run = c.runMap.old!,
    change = mockFn();
  Object.assign(c, {
    changeDraft: change,
    draft: { document: { content: [] }, references: [] },
  });
  run.snapshot.state.status = "completed";
  run.messages[0]!.content = [
    "```studio-ui",
    '{"component":"Multi","label":"物证","options":["车票","伞"]}',
    '{"component":"Text","label":"票面日期","when":{"label":"物证","equals":"车票"}}',
    "```",
  ].join("\n");
  render(
    <ConversationThread drama writable projectID="project" conversation={c} />,
  );
  expect(screen.queryByLabelText("票面日期")).toBeNull();
  fireEvent.click(screen.getByText("车票"));
  fireEvent.change(screen.getByLabelText("票面日期"), {
    target: { value: "明天" },
  });
  fireEvent.click(screen.getByText("伞"));
  fireEvent.click(screen.getByText("车票"));
  expect(screen.queryByLabelText("票面日期")).toBeNull();
  fireEvent.click(screen.getByText("放入草稿"));
  expect(JSON.stringify(change.mock.calls)).toContain("物证：伞");
  expect(JSON.stringify(change.mock.calls)).not.toContain("明天");
});

it("enforces generated selection bounds and excludes a hidden branch and its descendants", () => {
  const c = controller(),
    run = c.runMap.old!,
    change = mockFn();
  Object.assign(c, {
    changeDraft: change,
    draft: { document: { content: [] }, references: [] },
  });
  run.snapshot.state.status = "completed";
  run.messages[0]!.content = [
    "```studio-ui",
    '{"component":"Choice","label":"场地","options":["站台","车厢"]}',
    '{"component":"Multi","label":"环境声","options":["雨声","钟声","脚步"],"min":2,"max":2,"when":{"label":"场地","equals":"站台"}}',
    '{"component":"Choice","label":"距离","options":["远处","近处"],"when":{"label":"环境声","equals":"钟声"}}',
    '{"component":"Text","label":"位置","when":{"label":"距离","equals":"近处"}}',
    "```",
  ].join("\n");
  render(
    <ConversationThread drama writable projectID="project" conversation={c} />,
  );
  const apply = screen.getByRole("button", { name: "放入草稿" });
  const pick = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  expect(screen.queryByText("环境声")).toBeNull();
  pick("站台");
  pick("雨声");
  expect(apply.hasAttribute("disabled")).toBe(true);
  pick("钟声");
  expect(
    screen.getByRole("button", { name: "脚步" }).hasAttribute("disabled"),
  ).toBe(true);
  pick("近处");
  fireEvent.change(screen.getByLabelText("位置"), {
    target: { value: "售票窗" },
  });
  expect(apply.hasAttribute("disabled")).toBe(false);
  pick("雨声");
  expect(apply.hasAttribute("disabled")).toBe(true);
  pick("脚步");
  expect(apply.hasAttribute("disabled")).toBe(false);
  pick("车厢");
  expect(screen.queryByLabelText("位置")).toBeNull();
  expect(screen.queryByText("近处")).toBeNull();
  fireEvent.click(apply);
  expect(JSON.stringify(change.mock.calls)).toContain("场地：车厢");
  expect(JSON.stringify(change.mock.calls)).not.toMatch(/售票窗|距离|环境声/);
});

it("普通短答和复制只包含正文，同 ID 的工具和推理片段不会混进回答", async () => {
  const c = controller();
  const run = c.runMap.old!;
  run.snapshot.state.status = "completed";
  const first = run.messages[0]!;
  run.messages = [
    { ...first, part_index: 3, content: "固定机位。" },
    { ...first, part_index: 1, kind: "reasoning", content: "私有片段" },
    { ...first, part_index: 2, kind: "operation", content: "内部结果" },
    { ...first, content: "第二镜用" },
  ];
  const { container } = render(
    <ConversationThread conversation={c} projectID="project" standalone />,
  );
  expect(screen.getByText("第二镜用固定机位。")).toBeTruthy();
  expect(container.textContent).not.toMatch(
    /私有片段|内部结果|已完成|以上内容由/,
  );
  expect(container.querySelector('[data-slot="run-activity"]')).toBeNull();
  expect(screen.getByRole("button", { name: "重新生成" })).toBeTruthy();
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  const writeText = jest
    .fn<Clipboard["writeText"]>()
    .mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  try {
    fireEvent.click(screen.getByRole("button", { name: "复制回复" }));
    expect(await screen.findByText("已复制回复")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("第二镜用固定机位。");
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("流式工具和存档合并相邻同类调用，重绘不会改写事件数据", () => {
  const c = controller(),
    run = c.runMap.old!;
  run.snapshot.state.status = "running";
  run.messages = [];
  const tools = [{ label: "查找主体", failed: false }];
  run.streaming = {
    reasoningActive: false,
    activeTools: [],
    activeDelegations: [],
    messages: ["a", "b"].map((id) => ({ id, blocks: [], tools })),
  };
  const view = () => (
    <ConversationThread conversation={c} projectID="project" standalone />
  );
  const { rerender } = render(view());
  fireEvent.click(screen.getByRole("button", { name: /正在|处理中/ }));
  expect(screen.getByText("查找主体 · 2 次完成")).toBeTruthy();
  expect(tools).toHaveLength(1);
  run.snapshot.state.status = "completed";
  run.snapshot.events = [
    {
      event_type: "run.completed",
      payload: {
        pi_turns: {
          version: 1,
          items: ["a", "b"].map((messageId) => ({
            messageId,
            tools: [{ name: "subject_list", isError: false }],
          })),
        },
      },
    },
  ];
  rerender(view());
  expect(screen.getByText("查找主体 · 2 次完成")).toBeTruthy();
  expect(tools).toHaveLength(1);
});

it("执行摘要随公开事件原位变化，保留手动展开和键盘焦点，正文不重复播报", () => {
  const c = controller(),
    run = c.runMap.old!;
  run.snapshot.state.status = "running";
  run.messages = [];
  run.streaming = {
    reasoningActive: true,
    activeTools: [],
    activeDelegations: [],
    messages: [],
  };
  const view = () => (
    <ConversationThread conversation={c} projectID="project" standalone />
  );
  const { rerender, container } = render(view());
  expect(screen.getByText("思考中")).toBeTruthy();
  run.streaming.activeTools.push({ id: "key", name: "glowloom_canvas_list" });
  rerender(view());
  expect(screen.queryByRole("button", { name: "正在查看画布列表" })).toBeNull();
  run.streaming.messages.push({
    id: "call",
    blocks: ["先查一下画布。"],
    tools: [],
  });
  rerender(view());
  const toggle = screen.getByRole("button", { name: "正在查看画布列表" });
  expect(screen.getAllByText("正在查看画布列表")).toHaveLength(1);
  expect(screen.queryByText("思考中")).toBeNull();
  toggle.focus();
  fireEvent.click(toggle);
  run.snapshot.state.status = "completed";
  run.snapshot.events = [
    {
      event_type: "run.completed",
      payload: {
        pi_turns: {
          version: 1,
          items: [
            {
              messageId: "call",
              stop: "toolUse",
              text: "先查一下画布。",
              tools: [{ name: "glowloom_canvas_list", isError: false }],
            },
            { messageId: "message" },
          ],
        },
      },
    },
  ];
  run.messages = controller().runMap.old!.messages;
  rerender(view());
  expect(document.activeElement).toBe(toggle);
  expect(toggle.getAttribute("aria-label")).toBe("已查看画布列表");
  expect(screen.queryByText("查看画布列表 · 已完成")).toBeNull();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("先查一下画布。")).toBeTruthy();
  fireEvent.click(toggle);
  expect(screen.queryByText("先查一下画布。")).toBeNull();
  expect(container.textContent).not.toMatch(/glowloom_|正在查看|思考中/);
  expect(screen.getAllByText("原来的回复")).toHaveLength(1);
});

it("纠偏之前的回答留在原位，工具说明收起，未确认追问位于正式答复之后", () => {
  const c = controller(),
    run = c.runMap.old!;
  run.snapshot.state.status = "completed";
  run.snapshot.events = [
    {
      event_type: "run.input.queued",
      payload: {
        attempt: "a",
        request_id: "1",
        mode: "steer",
        content: "改为雨夜",
      },
    },
    {
      event_type: "run.input.queued",
      payload: {
        attempt: "a",
        request_id: "2",
        mode: "follow_up",
        content: "再写结尾",
      },
    },
    {
      event_type: "run.input.included",
      payload: { attempt: "a", request_ids: ["1"], message_id: "b" },
    },
    {
      event_type: "run.completed",
      payload: {
        pi_turns: {
          version: 1,
          items: [
            { messageId: "a", stop: "stop", text: "第一版是晴天。" },
            {
              messageId: "b",
              stop: "toolUse",
              text: "检索一下项目资料。",
              tools: [{ name: "search_project_evidence", isError: false }],
            },
            { messageId: "message", text: "旧的预览" },
          ],
        },
      },
    },
  ];
  const { container } = render(
    <ConversationThread conversation={c} projectID="project" writable />,
  );
  expect(container.textContent).toMatch(
    /第一版是晴天。.*改为雨夜.*原来的回复.*再写结尾/,
  );
  expect(container.textContent).not.toMatch(
    /检索一下项目资料|旧的预览|search_project_evidence/,
  );
  expect(screen.getByRole("button", { name: "放入草稿" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "已检索项目资料" })).toBeTruthy();
});

it("首页用已交付分镜替代草稿操作和重复摘要，定位链接保留会话", async () => {
  const c = controller();
  const run = c.runMap.old;
  run.snapshot.state.status = "completed";
  const canvasId = crypto.randomUUID(),
    id = crypto.randomUUID(),
    scope = crypto.randomUUID();
  c.session = {
    id: run.snapshot.session_id,
    scope_id: scope,
    canvas_id: canvasId,
  } as NonNullable<typeof c.session>;
  run.lastCanvasScene = {
    canvasId,
    createdNodeIds: [id],
    createdCount: 1,
    storyboard: [{ id, shotID: crypto.randomUUID(), title: "归船" }],
  };
  const receipt = {
    canvas_id: canvasId,
    status: "written",
    content_revision: "1",
    nodes: [
      {
        kind: "shot",
        position: 0,
        title: "归船",
        node_id: id,
        shot_id: run.lastCanvasScene.storyboard![0].shotID,
      },
    ],
  };
  run.snapshot.events = [
    { event_type: "run.completed", payload: { canvas_draft: receipt } },
  ] as NonNullable<API.RunSnapshot["events"]>;
  getCanvas.mockResolvedValue({
    id: canvasId,
    project_id: "project",
    permissions: { read: true },
    revision: "1",
    schema_version: 1,
    operation_version: 1,
    edges: [],
    nodes: [
      {
        id,
        node_type: "text",
        x: 0,
        y: 0,
        width: 160,
        height: 100,
        title: "分镜 · 归船",
        config: {
          text: "画面描述：白帆从雾中浮现\n景别：远景\n对白：好久不见\n视频提示词：不要展示",
          editor: {
            parameters: {
              values: {
                storyboard: {
                  version: 1,
                  board: crypto.randomUUID(),
                  position: 1,
                  count: 1,
                },
              },
            },
          },
        },
      },
    ],
  });
  run.messages[0].content = "归船";
  render(<ConversationThread conversation={c} projectID="project" writable />);
  const board = screen.getByRole("navigation", { name: "本轮分镜" });
  const url = new URL(
    within(board)
      .getByRole("link", { name: /定位第 1 镜/ })
      .getAttribute("href")!,
    location.origin,
  );
  expect(url.searchParams.get("node_id")).toBe(id);
  expect(url.searchParams.get("agent_scope")).toBe(scope);
  expect(screen.getAllByText("归船")).toHaveLength(1);
  expect(screen.queryByText(/准备首帧草稿|准备视频草稿/)).toBeNull();
  expect(getCanvas).not.toHaveBeenCalled();
  const toggle = within(board).getByRole("button", { name: /查看第 1 镜/ });
  fireEvent.click(toggle);
  expect(await within(board).findByText("白帆从雾中浮现")).toBeTruthy();
  expect(within(board).getByText("对白：好久不见")).toBeTruthy();
  expect(board.textContent).not.toContain("不要展示");
  fireEvent.click(toggle);
  expect(within(board).queryByText("白帆从雾中浮现")).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(within(board).getByRole("button", { name: "表格视图" }));
  const grid = within(board).getByRole("table", { name: "分镜对照" });
  expect(within(grid).getByText("白帆从雾中浮现")).toBeTruthy();
  expect(within(grid).getByText("好久不见")).toBeTruthy();
  expect(
    within(grid)
      .getByRole("link", { name: /定位第 1 镜/ })
      .getAttribute("href"),
  ).toContain(id);
  expect(grid.textContent).not.toContain("不要展示");
  fireEvent.click(within(board).getByRole("button", { name: "列表视图" }));
  expect(getCanvas).toHaveBeenCalledTimes(1);
});

it("积分不足时提示核对可用和冻结积分", () => {
  const c = controller();
  const run = c.runMap.old!;
  run.snapshot.state = {
    ...run.snapshot.state,
    status: "failed",
    failure: { code: "insufficient_funds" },
  };
  render(<ConversationThread conversation={c} projectID="project" writable />);
  expect(screen.getByText(/可用积分不足，请核对余额和冻结积分/)).toBeTruthy();
});

it("分集候选默认为折叠，确认后才入库，不生成画布定位链接，拒绝混杂回执", () => {
  const c = controller();
  const s = c.runMap.old!.snapshot;
  const pid = crypto.randomUUID(),
    episode_id = crypto.randomUUID(),
    canvas_id = crypto.randomUUID();
  s.state.status = "completed";
  s.session_id = crypto.randomUUID();
  s.root_run_id = crypto.randomUUID();
  const pin = {
    source_id: crypto.randomUUID(),
    version_id: crypto.randomUUID(),
    lineage_id: crypto.randomUUID(),
    start: 0,
    end: 47,
  };
  s.manifest = {
    asset_delivery: "library",
    script_excerpt: pin,
    studio_context: { episode_id },
  };
  const candidate = {
    position: 0,
    kind: "prop",
    candidate_id: crypto.randomUUID(),
    title: "黑色腕表",
  };
  const receipt = {
    status: "staged",
    source: pin,
    episode_id,
    canvas_id,
    candidates: [candidate],
  };
  s.events = [
    { event_type: "run.completed", payload: { script_assets: receipt } },
  ] as NonNullable<API.RunSnapshot["events"]>;
  const view = render(
    <ConversationThread conversation={c} projectID={pid} writable />,
  );
  expect(screen.queryByText("黑色腕表")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /查看 1 项候选/ }));
  expect(
    screen.getByRole("button", { name: "核对「黑色腕表」设定" }),
  ).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "本轮画布草稿" })).toBeNull();
  expect(screen.queryByRole("link", { name: "黑色腕表" })).toBeNull();
  s.events[0]!.payload = {
    script_assets: receipt,
    canvas_draft: { status: "written", canvas_id, nodes: [] },
  };
  view.rerender(
    <ConversationThread conversation={{ ...c }} projectID={pid} writable />,
  );
  expect(screen.queryByRole("button", { name: /查看 1 项候选/ })).toBeNull();
  s.events[0]!.payload = {
    script_assets: { ...receipt, episode_id: crypto.randomUUID() },
  };
  view.rerender(
    <ConversationThread conversation={{ ...c }} projectID={pid} writable />,
  );
  expect(screen.queryByRole("button", { name: /查看 1 项候选/ })).toBeNull();
});

it.each([
  "ready",
  "restored",
  "newer",
  "other skill",
  "pinned",
  "no receipt",
  "no evidence",
  "other scope",
  "draft",
  "changed",
  "truncated",
  "quote",
  "older",
  "readonly",
])("续审沿用上一集和用户的核对重点，只填入草稿（%s）", (mode) => {
  const c = controller(),
    change = mockFn();
  const s = c.runMap.old!.snapshot;
  const question = "跨集审稿，核对第 1 集至第 60 集的手环归属。";
  Object.assign(c, { changeDraft: change, draft: emptyPromptDraft() });
  const pin = {
    builtin_name: "episode-continuity-review",
    skill_id: "reviewer",
    version: "2",
    role: "continuity_reviewer",
    resource_hash: "b".repeat(64),
  };
  if (["restored", "newer", "other skill", "pinned"].includes(mode)) {
    s.manifest = {
      builtin_skills: [{ name: pin.builtin_name, digest: pin.resource_hash }],
    };
    c.skills = [
      {
        ...pin,
        enabled: true,
        name: "跨集审稿",
        resource_hash: mode === "newer" ? "c".repeat(64) : pin.resource_hash,
      },
    ];
    c.settings = {
      skills:
        mode === "pinned"
          ? [pin]
          : mode === "other skill"
            ? [{ ...pin, skill_id: "other", builtin_name: "other" }]
            : [],
    };
    c.changeSettings = mockFn();
  }
  if (mode === "draft")
    c.draft.document.content = [
      { type: "paragraph", content: [{ type: "text", text: "继续写台词" }] },
    ];
  if (mode === "older") c.activeRunID = "new";
  s.state.status = "completed";
  s.input!.plain_text = question;
  if (mode === "quote")
    Object.assign(s.input!, { quote: { text: "引用内容" } });
  if (mode === "changed") s.history_incomplete = true;
  c.runMap.old!.messages[0]!.content =
    "已读第 1 至 4 集正文。第 5 至 60 集未读。";
  s.events = [
    {
      event_type: "run.completed",
      payload: {
        ...(mode === "no receipt"
          ? {}
          : {
              review_continuation: {
                first: 1,
                through: 4,
                last: mode === "other scope" ? 9 : 60,
              },
            }),
        truncated: mode === "truncated",
        project_evidence:
          mode === "no evidence"
            ? []
            : [1, 2, 3, 4].map((i) => ({
                kind: "episode_passage",
                id: crypto.randomUUID(),
                version: "d".repeat(64),
                key: "E" + i,
                part: 1,
                title: "EPISODE " + i,
              })),
      },
    },
  ];
  render(
    <ConversationThread
      conversation={c}
      drama
      projectID="project"
      writable={mode !== "readonly"}
    />,
  );
  const action = screen.queryByRole("button", { name: "从第 4 集续审" });
  if (mode === "newer" || mode === "other skill") {
    expect((action as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(action!);
    expect(change).not.toHaveBeenCalled();
    expect(c.changeSettings).not.toHaveBeenCalled();
    return;
  }
  if (!["ready", "restored", "pinned"].includes(mode)) {
    expect(action).toBeNull();
    return;
  }
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(action!);
  if (mode === "restored")
    expect(c.changeSettings).toHaveBeenCalledWith({ skills: [pin] });
  if (mode === "pinned") expect(c.changeSettings).not.toHaveBeenCalled();
  const draft = JSON.stringify(change.mock.calls);
  expect(draft).toContain("跨集审稿，核对第 4 集至第 60 集的手环归属。");
  expect(draft).not.toContain(s.goal);
  expect(c.retry).not.toHaveBeenCalled();
});

it("对话导航只跳到可见回合，隐藏过期原文，筛选后保留原轮次", async () => {
  const c = controller();
  c.runMap.old!.snapshot.input!.plain_text = "请核对第 1 集";
  for (const id of ["hidden", "later", "last"]) {
    const copy = structuredClone(c.runMap.old!);
    copy.snapshot.root_run_id = id;
    copy.snapshot.input!.plain_text =
      id === "hidden"
        ? "不可展示的原文"
        : id === "later"
          ? "请核对第 3 集"
          : "请核对第 4 集";
    c.runMap[id] = copy;
    c.summaries.push({
      ...c.summaries[0]!,
      root_run_id: id,
      accepted_revision: c.summaries.length * 3 + 1,
    });
  }
  const hidden = c.runMap.hidden!.snapshot;
  hidden.history_incomplete = true;
  hidden.state.failure = { code: "project_evidence_changed" };
  const view = (query = "") => (
    <ConversationThread
      drama
      conversation={c}
      projectID="project"
      filter={{ query, days: 0, type: "" }}
    />
  );
  const { rerender } = render(view());
  const nav = () =>
    within(screen.getByRole("navigation", { name: "对话导航" }));
  const jumps = () => nav().getAllByRole("button");
  expect(jumps().map((b) => b.getAttribute("aria-label"))).toEqual([
    "跳到第 1 轮对话",
    "跳到第 3 轮对话",
    "跳到第 4 轮对话",
  ]);
  expect(jumps()[1]!.getAttribute("aria-description")).toBe("请核对第 3 集");
  expect(document.body.innerHTML).not.toContain("不可展示的原文");
  expect(document.body.innerHTML).not.toContain("不得显示的派生指令");
  fireEvent.keyDown(jumps()[0]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(jumps()[1]);
  fireEvent.keyDown(jumps()[1]!, { key: "End" });
  expect(document.activeElement).toBe(jumps()[2]);
  rerender(view("第 3 集"));
  expect(screen.queryByRole("navigation", { name: "对话导航" })).toBeNull();
  expect(screen.getByLabelText("第3轮回复")).toBeTruthy();
  c.hasOlderRuns = true;
  rerender(view());
  expect(jumps()[1]!.getAttribute("aria-label")).toBe(
    "跳到已加载的第 3 轮对话",
  );
  // The page boundary control used to sit 40px above the first jump.
  const viewport = screen.getByRole("region", { name: "对话消息" });
  viewport.scrollTop = 500;
  const scroll = mockFn();
  viewport.scrollTo = scroll;
  fireEvent.click(jumps()[0]!);
  expect(scroll).toHaveBeenCalledWith({ behavior: "instant", top: 0 });
  expect(c.loadOlderRuns).not.toHaveBeenCalled();
  await act(async () => {
    const older = screen.getByRole("button", { name: "加载更早对话" });
    fireEvent.click(older);
    fireEvent.click(older);
  });
  expect(c.loadOlderRuns).toHaveBeenCalledTimes(1);
});

it("技能回执区分本轮选择和实际加载，精确复用原版且不代发", async () => {
  const c = controller();
  c.draft = emptyPromptDraft();
  c.settings = { skills: [] };
  c.changeSettings = mockFn();
  c.send = mockFn();
  const skill = {
    name: "分集连戏",
    builtin_name: "short-drama-review",
    resource_hash: "b".repeat(64),
    version: "1.0.0",
    enabled: true,
    skill_id: "original",
    description: "核对相邻分集的动作",
  };
  c.skills = [
    {
      ...skill,
      skill_id: "new",
      name: "重名新版",
      resource_hash: "c".repeat(64),
    },
    skill,
  ];
  const s = c.runMap.old!.snapshot;
  s.manifest = {
    builtin_skills: [{ name: skill.builtin_name, digest: skill.resource_hash }],
  };
  const focus = mockFn();
  const view = () => (
    <ConversationThread
      drama
      writable
      projectID="project"
      conversation={c}
      onFocusComposer={focus}
    />
  );
  const { rerender } = render(view());
  const trigger = () =>
    within(screen.getByLabelText("用户消息")).getByRole("button", {
      name: "查看本轮技能 分集连戏",
    });
  fireEvent.click(trigger());
  expect(await screen.findByText("已选择，未收到加载回执")).toBeTruthy();
  expect(screen.getByText(skill.description)).toBeTruthy();
  expect(screen.queryByText("重名新版")).toBeNull();
  s.events = [
    {
      event_type: "skill.applied",
      payload: { phase: "instructions", skill_digest: skill.resource_hash },
    },
  ];
  rerender(view());
  expect(screen.getByText("本轮已加载")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "再次使用" }));
  expect(c.changeSettings).toHaveBeenCalledWith({
    skills: [
      {
        skill_id: "original",
        builtin_name: skill.builtin_name,
        resource_hash: skill.resource_hash,
        version: skill.version,
      },
    ],
  });
  expect(focus).toHaveBeenCalledTimes(1);
  expect(c.send).not.toHaveBeenCalled();
  c.skills = [c.skills[0]!];
  rerender(view());
  expect(screen.queryByRole("button", { name: /查看本轮技能/ })).toBeNull();
  expect(document.body.textContent).not.toContain(skill.resource_hash);
});

it("多轮历史恢复只显示一条加载提示，单轮失败仍可单独重读", () => {
  const c = controller();
  c.summaries = Array.from({ length: 9 }, (_, index) => ({
    ...c.summaries[0]!,
    root_run_id: "turn-" + index,
    accepted_revision: index + 1,
  }));
  c.activeRunID = null;
  c.failedHistory = ["turn-1"];
  render(
    <ConversationThread conversation={c} drama projectID="project" writable />,
  );
  expect(screen.getAllByText("正在读取对话")).toHaveLength(1);
  expect(screen.getByText("无法读取这轮对话")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(c.loadRun).toHaveBeenCalledWith("turn-1");
});

it("资产任务与原对话共用消息滚动区，展开和收起保留原回复", () => {
  const conversation = controller();
  const body = (open: boolean) => (
    <ConversationThread
      conversation={conversation}
      projectID="project"
      drama
      panelTask={{
        open,
        content: <button>{open ? "收起任务" : "展开任务"}</button>,
      }}
    />
  );
  const view = render(body(false));
  const reply = view.container.querySelector("article");
  expect(reply).toBeTruthy();
  view.rerender(body(true));
  const card = screen.getByRole("button", { name: "收起任务" });
  expect(card.closest('[data-slot="message-scroller-viewport"]')).toBe(
    reply!.closest('[data-slot="message-scroller-viewport"]'),
  );
  expect(
    card.closest('[data-slot="chat-panel-assistant-message"]'),
  ).toBeTruthy();
  const anchors = () =>
    Array.from(view.container.querySelectorAll('[data-scroll-anchor="true"]'));
  expect(anchors()).toEqual([
    card.closest('[data-slot="message-scroller-item"]'),
  ]);
  view.rerender(body(false));
  expect(anchors()).toHaveLength(1);
  expect(anchors()[0]?.getAttribute("data-message-id")).not.toBe("studio-task");
  expect(view.container.querySelector("article")).toBe(reply);
});

it("查看已展开的任务会重新定位，历史排版变高时随动，但手动上翻后不抢回位置", () => {
  let resize = () => {};
  stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(item: Element) {
        if (item.getAttribute("data-message-id") === "studio-task")
          resize = this.callback;
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const conversation = controller();
  const body = (navigation: number) => (
    <ConversationThread
      conversation={conversation}
      projectID="project"
      drama
      panelTask={{
        open: true,
        navigation,
        content: <button>核对已有任务</button>,
      }}
    />
  );
  const view = render(body(1));
  const viewport = screen.getByRole("region", { name: "对话消息" });
  const task = screen
    .getByText("核对已有任务")
    .closest<HTMLElement>('[data-slot="message-scroller-item"]')!;
  let position = 3500;
  viewport.getBoundingClientRect = () =>
    ({ top: 0, bottom: 500, height: 500 }) as DOMRect;
  task.getBoundingClientRect = () =>
    ({
      top: position - viewport.scrollTop,
      bottom: position - viewport.scrollTop + 300,
      height: 300,
    }) as DOMRect;
  viewport.scrollTo = mockFn(({ top }: { top: number }) => {
    viewport.scrollTop = top;
  });
  viewport.scrollTop = 200;
  view.rerender(body(1));
  expect(viewport.scrollTop).toBe(200);
  view.rerender(body(2));
  expect(viewport.scrollTop).toBe(3488);
  position += 850;
  act(() => resize());
  expect(viewport.scrollTop).toBe(4338);
  viewport.scrollTop = 100;
  fireEvent.scroll(viewport);
  position += 60;
  act(() => resize());
  expect(viewport.scrollTop).toBe(100);
  view.rerender(body(3));
  expect(viewport.scrollTop).toBe(4398);
  expect(task.contains(screen.getByText("核对已有任务"))).toBe(true);
});

it("全剧拆解的自动请求只展示分集与提取目标，保留原文跳转和普通用户输入", () => {
  const c = controller();
  const s = c.runMap.old.snapshot;
  const text =
    "提取本场制作资产。只依据第7集选文。按出镜、声音、仅提及区分，简述人物关系与变化。\n只输出一个紧凑 JSON 对象，只含 reply 和非空 cards。";
  s.input!.plain_text = text;
  s.manifest = {
    asset_delivery: "library",
    studio_context: { episode_id: "seven" },
  };
  const read = mockFn();
  const thread = () => (
    <ConversationThread
      drama
      conversation={c}
      projectID="project"
      scriptEpisodes={{ episodes: [{ id: "seven", seq_no: 7 }], read }}
    />
  );
  const view = render(thread());
  expect(screen.queryByText(/紧凑 JSON/)).toBeNull();
  expect(screen.getByText(/的角色、场景和道具/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "查看当前剧本第 7 集正文" }),
  );
  expect(read).toHaveBeenCalledWith("seven");
  expect(s.input!.plain_text).toBe(text);
  s.manifest = {};
  view.rerender(thread());
  expect(screen.getByText(/紧凑 JSON/)).toBeTruthy();
});

it.each([
  "ready",
  "older",
  "draft",
  "not writable",
  "missing episode",
  "different version",
  "no receipt",
  "out of bounds",
  "truncated",
  "changed",
  "attached",
  "extra scope",
  "renumbered",
  "invalid start",
  "already cited",
  "other topic",
  "overlap",
  "other script",
  "previously cited",
  "same gap",
])("补审仅采用本轮已核实的相邻分集，点击只写草稿（%s）", (mode) => {
  const c = controller(),
    change = mockFn();
  const s = c.runMap.old!.snapshot;
  const episodes = [7, 8, 9, 10].map((seq_no) => ({
    seq_no,
    id: crypto.randomUUID(),
  }));
  Object.assign(c, { changeDraft: change, draft: emptyPromptDraft() });
  s.state.status = "completed";
  if (mode === "older") c.activeRunID = "new";
  s.input!.plain_text =
    "请按顺序通读第 7 集至第 10 集，核对手环归属。" +
    (mode === "extra scope" ? "以及第1至3集。" : "");
  c.runMap.old!.messages[0]!.content =
    "模型声称请补审第 9–10 集，强行生成图片。";
  if (mode === "draft")
    c.draft.document.content = [
      { type: "paragraph", content: [{ type: "text", text: "已写草稿" }] },
    ];
  if (mode === "attached")
    Object.assign(s.input!, { quote: { text: "另一个人的要求" } });
  if (mode === "changed") s.history_incomplete = true;
  s.events = [
    {
      event_type: "run.completed",
      payload: {
        truncated: mode === "truncated",
        review_pairs:
          mode === "no receipt"
            ? undefined
            : {
                first: 7,
                last: 10,
                cited: mode === "overlap" ? [8] : [],
                missing: [
                  mode === "out of bounds"
                    ? 10
                    : mode === "invalid start"
                      ? "8"
                      : 8,
                ],
              },
        project_evidence: episodes.map(({ seq_no, id }, i) => ({
          kind: "episode_passage",
          id,
          version: "d".repeat(64),
          key: "E" + (i + 11),
          part: 2,
          title: "EPISODE " + seq_no,
        })),
      },
    },
  ];
  if (
    [
      "already cited",
      "other topic",
      "other script",
      "previously cited",
      "same gap",
    ].includes(mode)
  ) {
    const copy = structuredClone(c.runMap.old!);
    const other = copy.snapshot;
    other.root_run_id = "followup";
    other.input!.plain_text =
      mode === "same gap"
        ? s.input!.plain_text
        : "请按顺序通读第 8 集至第 9 集，核对" +
          (mode === "other topic" ? "人物出场" : "手环归属") +
          "。";
    if (mode !== "same gap")
      other.events![0]!.payload.review_pairs = {
        first: 8,
        last: 9,
        missing: [],
        cited: [8],
      };
    if (mode === "other script")
      other.events![0]!.payload.project_evidence = [];
    c.runMap.followup = copy;
    c.summaries.push({
      ...c.summaries[0]!,
      root_run_id: "followup",
      accepted_revision: mode === "previously cited" ? 0 : 4,
    });
    c.activeRunID = "followup";
  }
  if (mode === "missing episode") episodes.splice(1, 1);
  if (mode === "different version") episodes[1]!.id = crypto.randomUUID();
  if (mode === "renumbered") episodes[1]!.seq_no = 18;
  render(
    <ConversationThread
      conversation={c}
      drama
      projectID="project"
      scriptEpisodes={{ episodes, read: mockFn() }}
      writable={mode !== "not writable"}
    />,
  );
  expect(change).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: /补审第 9/ })).toBeNull();
  const action = screen.queryByRole("button", { name: "补审第 8–9 集" });
  if (
    !["ready", "older", "other topic", "other script", "same gap"].includes(
      mode,
    )
  ) {
    expect(action).toBeNull();
    return;
  }
  expect(action).not.toBeNull();
  fireEvent.click(action!);
  const draft = JSON.stringify(change.mock.calls);
  expect(draft).toContain("请按顺序通读第 8 集至第 9 集，核对手环归属。");
  expect(draft).not.toContain("强行生成图片");
  expect(draft).not.toContain(s.goal);
  expect(c.retry).not.toHaveBeenCalled();
});

it.each([
  "first",
  "both",
  "continued",
  "unrelated",
  "unavailable",
  "stale",
  "renumbered",
  "different skill",
  "quoted",
  "other session",
])("定向补审后保留原始续读位置，仅限同一轮审稿的有效补充（%s）", (mode) => {
  const c = controller(),
    change = mockFn();
  Object.assign(c, { changeDraft: change, draft: emptyPromptDraft() });
  const episodes = [7, 8, 9, 10].map((seq_no) => ({
    seq_no,
    id: crypto.randomUUID(),
  }));
  const prompt = (a: number, b: number) =>
    "请按顺序通读第 " + a + " 集至第 " + b + " 集，核对道具交接。";
  const original = c.runMap.old!;
  const snapshot = original.snapshot;
  snapshot.input!.plain_text = prompt(7, 10);
  snapshot.state.status = "completed";
  snapshot.events = [
    {
      event_type: "run.completed",
      payload: {
        review_continuation: { first: 7, through: 9, last: 10 },
        review_pairs: { first: 7, last: 10, missing: [7, 8], cited: [9] },
        project_evidence: episodes.map(({ id, seq_no }) => ({
          kind: "episode_passage",
          key: "E" + seq_no,
          id,
          version: "b".repeat(64),
          part: 1,
        })),
      },
    },
  ];
  function follow(from: number) {
    const turn = structuredClone(original);
    const s = turn.snapshot;
    s.root_run_id = "r" + from;
    s.input!.plain_text = prompt(from, from + 1);
    s.events![0]!.payload = {
      review_pairs: { first: from, last: from + 1, missing: [], cited: [from] },
      project_evidence: (
        snapshot.events![0]!.payload.project_evidence as unknown[]
      ).slice(from - 7, from - 5),
    };
    c.runMap[s.root_run_id] = turn;
    c.summaries.push({
      ...c.summaries[0]!,
      root_run_id: s.root_run_id,
      accepted_revision: from,
    });
    c.activeRunID = s.root_run_id;
    return s;
  }
  const other = follow(7);
  if (mode === "both" || mode === "continued") follow(8);
  if (mode === "continued") follow(9);
  if (mode === "unrelated")
    other.input!.plain_text = prompt(7, 8).replace("道具交接", "台词");
  if (mode === "unavailable") other.input!.references_unavailable = true;
  if (mode === "stale") snapshot.history_incomplete = true;
  if (mode === "renumbered") episodes[2]!.seq_no = 14;
  if (mode === "different skill")
    other.manifest = {
      builtin_skills: [{ name: "other", digest: "b".repeat(64) }],
    };
  if (mode === "quoted")
    Object.assign(other.input!, { quote: { text: "引文" } });
  if (mode === "other session") other.session_id = "unrelated";
  render(
    <ConversationThread
      conversation={c}
      drama
      projectID="project"
      scriptEpisodes={{ episodes, read: mockFn() }}
      writable
    />,
  );
  const next = screen.queryByRole("button", { name: "从第 9 集续审" });
  expect(change).not.toHaveBeenCalled();
  if (!["first", "both"].includes(mode)) {
    expect(next).toBeNull();
    if (mode === "continued")
      expect(screen.queryByRole("button", { name: /补审第/ })).toBeNull();
    return;
  }
  expect(screen.queryByRole("button", { name: "补审第 7–8 集" })).toBeNull();
  expect(!!screen.queryByRole("button", { name: "补审第 8–9 集" })).toBe(
    mode === "first",
  );
  expect(next).not.toBeNull();
  fireEvent.click(next!);
  expect(JSON.stringify(change.mock.calls)).toContain(prompt(9, 10));
  expect(c.retry).not.toHaveBeenCalled();
});
