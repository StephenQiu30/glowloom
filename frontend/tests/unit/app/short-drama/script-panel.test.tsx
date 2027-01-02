import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

const api = (() => ({
  create: mockFn(),
  update: mockFn(),
  upload: mockFn(),
  parse: mockFn(),
  list: mockFn(),
  sources: mockFn(),
  source: mockFn(),
  episodeText: mockFn(),
  split: mockFn(),
  confirmSplit: mockFn(),
  adopt: mockFn(),
}))();

jest.doMock("@/api/script", () => ({
  createScriptSource: api.create,
  updateScriptSource: api.update,
  createScriptFileImport: api.parse,
  listScriptFileImports: api.list,
  listScriptSources: api.sources,
  getScriptSource: api.source,
  getScriptVersionSourceText: api.episodeText,
  listScriptEpisodes: api.split,
  confirmScriptEpisodeSplit: api.confirmSplit,
  adoptScriptVersion: api.adopt,
}));

jest.doMock("@/api/media", () => ({ uploadMediaAsset: api.upload }));

const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { ScriptPanel } =
  require("@/app/short-drama/script-panel") as typeof import("@/app/short-drama/script-panel");
const { ScriptAnalysisDialog } =
  require("@/app/short-drama/script-analysis-dialog") as typeof import("@/app/short-drama/script-analysis-dialog");
const { ScriptEpisodeReader } =
  require("@/app/short-drama/script-episode-reader") as typeof import("@/app/short-drama/script-episode-reader");
const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

const project = "11111111-1111-4111-8111-111111111111";
const resource = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  cleanup();
  resetTestMocks();
});

function setup(
  initialInput?: { text: string; needsFile?: boolean },
  onConsumed?: () => void,
) {
  api.list.mockResolvedValue({ items: [] });
  const refresh = mockFn(async () => {});
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ScriptPanel
        projectID={project}
        owner="test-owner"
        head={{ project_id: project, revision: 0 }}
        writable
        initialInput={initialInput}
        onConsumed={onConsumed}
        onChange={refresh}
        onLock={() => {}}
      />
    </SWRConfig>,
  );
  return refresh;
}

it("只读取展开分集的规范区间，拒绝其他版本的正文回执", async () => {
  const episodes = [
    { id: "episode-one", title: "第1集 归航", span_start: 0, span_end: 21 },
    { id: "episode-two", title: "第2集 灯亮", span_start: 21, span_end: 42 },
  ];
  const second = {
    script_version_id: resource,
    span_start: 21,
    span_end: 42,
  };
  api.episodeText
    .mockResolvedValueOnce({
      script_version_id: resource,
      span_start: 0,
      span_end: 21,
      text: "第1集 归航\n外景 码头 黄昏",
    })
    .mockResolvedValueOnce({
      ...second,
      script_version_id: project,
      text: "旧版本正文",
    })
    .mockResolvedValueOnce({ ...second, text: "内景 灯塔 夜" });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ScriptEpisodeReader
        episodes={episodes}
        owner="test-owner"
        projectID={project}
        version={resource}
      />
    </SWRConfig>,
  );
  await screen.findByText("外景 码头 黄昏");
  expect(api.episodeText.mock.calls).toEqual([
    [{ pid: project, vid: resource, from: 0, to: 21 }],
    [{ pid: project, vid: resource, from: 21, to: 42 }],
  ]);
  await screen.findByRole("alert");
  expect(screen.queryByText("旧版本正文")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByText("内景 灯塔 夜");
  fireEvent.click(screen.getByRole("button", { name: /收起全部/ }));
  expect(screen.queryByText("内景 灯塔 夜")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "第2集 灯亮" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(api.episodeText.mock.calls[2]).toEqual([
    { pid: project, vid: resource, from: 21, to: 42 },
  ]);
});

it("粘贴剧本受理结果未知时重放原内容与幂等键", async () => {
  const refresh = setup();
  api.create
    .mockRejectedValueOnce(new RequestError("timeout", 503))
    .mockResolvedValueOnce({ version_id: resource, script_revision: 1 });
  fireEvent.click(screen.getByRole("button", { name: "粘贴文本" }));
  const text = screen.getByRole("textbox", { name: "粘贴文本" });
  fireEvent.change(text, { target: { value: "第1集\n镜头一：窗外有雪。" } });
  const save = screen.getByRole("button", { name: "保存为剧本草稿" });
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(save);
  fireEvent.click(await screen.findByRole("button", { name: "重试原操作" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(api.create).toHaveBeenCalledTimes(2);
  expect(api.create.mock.calls[0].slice(0, 2)).toEqual(
    api.create.mock.calls[1].slice(0, 2),
  );
  expect(api.create.mock.calls[0][2].headers).toEqual(
    api.create.mock.calls[1][2].headers,
  );
  expect(api.create.mock.calls[0][1]).toMatchObject({
    expected_revision: 0,
    rights_confirmed: true,
    document: {
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "第1集\n镜头一：窗外有雪。" }],
        },
      ],
    },
  });
});

it("恢复粘贴的剧本时保留文本，不要求重新选择文件", () => {
  setup({ text: "第一集：星星", needsFile: false });
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "粘贴文本" })
      .value,
  ).toBe("第一集：星星");
  expect(screen.queryByText(/请重新选择本地剧本文件/)).toBeNull();
});

it.each(["txt", "md"])(
  "已上传%s原件在解析受理未知时只重放解析请求",
  async (extension) => {
    const consumed = mockFn();
    const recoverFile = extension === "md";
    setup(recoverFile ? { text: "", needsFile: true } : undefined, consumed);
    api.upload.mockResolvedValue({
      asset: { id: resource, project_id: project, kind: "document" },
    });
    api.parse
      .mockRejectedValueOnce(new RequestError("timeout", 503))
      .mockResolvedValueOnce({
        id: resource,
        project_id: project,
        status: "queued",
      });
    if (recoverFile) {
      screen.getByRole("button", {
        name: "选择剧本文件",
        description: /请重新选择本地剧本文件/,
      });
      expect(
        screen
          .getByRole("button", { name: "上传并解析" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(api.upload).not.toHaveBeenCalled();
    } else {
      fireEvent.click(screen.getByRole("button", { name: "上传剧本" }));
    }
    fireEvent.change(screen.getByLabelText("上传文件"), {
      target: {
        files: [
          new File(["# 第一集"], `script.${extension}`, {
            type: extension === "md" ? "text/markdown" : "text/plain",
          }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.queryByText(/请重新选择本地剧本文件/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "上传并解析" }));
    const retry = await screen.findByRole("button", { name: "重试原操作" });
    expect(consumed).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(consumed).toHaveBeenCalledTimes(1));
    expect(api.parse).toHaveBeenCalledTimes(2);
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(api.parse.mock.calls[1][1]).toMatchObject({ asset_ids: [resource] });
    expect(api.parse.mock.calls[0][2].headers).toEqual(
      api.parse.mock.calls[1][2].headers,
    );
  },
);

it("保留离开剧本页签时的输入，仅在返回剧本页签后读取解析任务", async () => {
  jest.useFakeTimers();
  try {
    api.list.mockResolvedValue({
      items: [{ id: resource, status: "running" }],
    });
    const cache = new Map();
    const tree = (active: boolean) => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <ScriptPanel
          active={active}
          projectID={project}
          owner="test-owner"
          head={{ project_id: project, revision: 0 }}
          writable
          onChange={async () => {}}
          onLock={() => {}}
        />
      </SWRConfig>
    );
    const view = render(tree(false));
    await act(() => jest.advanceTimersByTimeAsync(2500));
    expect(api.list).not.toHaveBeenCalled();
    view.rerender(tree(true));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "粘贴文本" }));
    fireEvent.change(screen.getByRole("textbox", { name: "粘贴文本" }), {
      target: { value: "未提交剧本" },
    });
    view.rerender(tree(false));
    await act(() => jest.advanceTimersByTimeAsync(4500));
    expect(api.list).toHaveBeenCalledTimes(1);
    view.rerender(tree(true));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("textbox", { name: "粘贴文本" })).toHaveProperty(
      "value",
      "未提交剧本",
    );
  } finally {
    jest.useRealTimers();
  }
});

it("从正式剧本选一场时按 Unicode 字符固定版本和来源，发送前可审阅", async () => {
  const version = "33333333-3333-4333-8333-333333333333",
    lineage = "44444444-4444-4444-8444-444444444444";
  const prepare = mockFn();
  api.list.mockResolvedValue({ items: [] });
  const source = {
    id: resource,
    source_lineage_id: lineage,
    title: "站台告别",
    plain_text: "🚂阿禾递票",
    char_count: 5,
  };
  api.sources.mockResolvedValue({ items: [source] });
  api.source.mockResolvedValue(source);
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ScriptPanel
        projectID={project}
        owner="test-owner"
        head={{ draft_version_id: version, revision: 2 }}
        writable
        onChange={async () => {}}
        onLock={() => {}}
        cardSkills={[
          {
            skill_id: "skill-1",
            builtin_name: "custom-scene-shots",
            name: "拆成三张分镜",
            version: "1.0.0",
            resource_hash: "a".repeat(64),
            enabled: true,
            delivery_kind: "canvas-cards",
            delivery_kinds: ["shot"],
            entries: ["short-drama"],
          },
        ]}
        onPrepareCards={prepare}
      />
    </SWRConfig>,
  );
  await screen.findByRole("heading", { name: "站台告别" });
  const text = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: /剧本正文/,
  });
  text.setSelectionRange(2, 4);
  fireEvent.click(screen.getByRole("button", { name: "拆成三张分镜" }));
  expect(prepare).toHaveBeenCalledWith(
    "custom-scene-shots",
    expect.stringContaining("第 2–3 字"),
    {
      version_id: version,
      lineage_id: lineage,
      source_id: resource,
      start: 1,
      end: 3,
    },
    undefined,
    "拆成三张分镜",
  );
});

it("编辑已有正文时保留原段间距、版本和来源", async () => {
  const source = {
    id: resource,
    source_lineage_id: resource,
    title: "末班渡船",
    status: "draft",
    source_kind: "chapter",
    plain_text: "码头\n\n黄昏",
    document: {
      type: "doc",
      content: ["码头", "黄昏"].map((text) => ({
        type: "paragraph",
        content: [{ type: "text", text }],
      })),
    },
  };
  api.list.mockResolvedValue({ items: [] });
  api.sources.mockResolvedValue({ items: [source] });
  api.source.mockResolvedValue(source);
  api.update.mockResolvedValue({ version_id: resource, script_revision: 3 });
  const refresh = mockFn(async () => {});
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ScriptPanel
        projectID={project}
        owner="test-owner"
        head={{ draft_version_id: resource, revision: 2 }}
        writable
        onChange={refresh}
        onLock={() => {}}
      />
    </SWRConfig>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "编辑正文" }));
  fireEvent.change(screen.getByRole("textbox", { name: "编辑剧本正文" }), {
    target: { value: "码头\n\n黄昏。" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: "我有权使用修改后的内容。" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(api.update.mock.calls[0].slice(0, 2)).toMatchObject([
    { pid: project, lineage: resource },
    {
      base_version_id: resource,
      expected_revision: 2,
      document: {
        content: [
          { type: "paragraph", content: [{ type: "text", text: "码头" }] },
          { type: "paragraph", content: [{ type: "text", text: "黄昏。" }] },
        ],
      },
    },
  ]);
});

it("从分集大纲跳到指定正文，精读只携带选中的正式分集", async () => {
  const { ScriptWorkflow } = await import("@/app/short-drama/script-workflow");
  const a = "第1集\n外景 港口 日\n小明：船来了。\n",
    b = "第2集\n内景 车站 夜\n小云：再见。";
  const proceed = jest.fn();
  const reference = jest.fn<(text: string) => boolean>(() => true);
  const counts = jest.fn();
  const review = jest.fn<(id: string, restore: () => boolean) => void>();
  const episodes = [
    {
      id: project,
      seq_no: 1,
      span_start: 0,
      span_end: a.length,
      title: "第1集",
    },
    {
      id: resource,
      seq_no: 2,
      span_start: a.length,
      span_end: a.length + b.length,
      title: "第2集",
    },
  ];
  api.episodeText.mockResolvedValue({
    script_version_id: resource,
    span_start: 0,
    span_end: a.length + b.length,
    text: a + b,
    content_hash: "same",
  });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ScriptWorkflow
        owner="owner"
        version={resource}
        projectID={project}
        episodes={episodes}
        proceed={proceed}
        onSceneCounts={counts}
        onReference={reference}
        onReview={review}
      />
    </SWRConfig>,
  );
  expect(await screen.findByText(/小云：再见。/)).toBeTruthy();
  expect(screen.getByText(/小明：船来了。/)).toBeTruthy();
  expect(counts).toHaveBeenCalledWith(
    new Map([
      [project, 1],
      [resource, 1],
    ]),
  );
  fireEvent.click(screen.getByRole("button", { name: "引用第 2 集" }));
  expect(reference).toHaveBeenLastCalledWith("第 2 集");
  const text = screen.getByText(/小云：再见。/).firstChild!;
  const selection = document.getSelection()!;
  function select(start: Node, end: Node) {
    const range = document.createRange();
    range.setStart(
      start,
      start === text ? start.textContent!.indexOf("小云") : 0,
    );
    range.setEnd(end, end.textContent!.length);
    selection.removeAllRanges();
    selection.addRange(range);
    fireEvent(document, new Event("selectionchange"));
  }
  select(screen.getByText(/小明：船来了。/).firstChild!, text);
  expect(screen.queryByRole("button", { name: "引用原文" })).toBeNull();
  select(text, text);
  // Progress and transcript updates scroll the neighbouring assistant.
  const otherPanel = document.createElement("div");
  document.body.appendChild(otherPanel);
  fireEvent.scroll(otherPanel);
  otherPanel.remove();
  fireEvent(window, new Event("resize"));
  expect(screen.getByRole("button", { name: "引用原文" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  fireEvent(window, new Event("resize"));
  expect(screen.queryByRole("button", { name: "引用原文" })).toBeNull();
  select(text, text);
  fireEvent.scroll(text.parentElement!);
  expect(screen.queryByRole("button", { name: "引用原文" })).toBeNull();
  select(text, text);
  fireEvent.click(await screen.findByRole("button", { name: "引用原文" }));
  expect(reference).toHaveBeenLastCalledWith("第 2 集原文「小云：再见。」");
  expect(selection.isCollapsed).toBe(true);
  const menu = screen.getByRole("button", { name: "第 2 集操作" });
  fireEvent.keyDown(menu, { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "出场核对" }));
  expect(review).toHaveBeenCalledWith(resource, expect.any(Function));
  act(() => {
    expect(review.mock.calls[0]![1]()).toBe(true);
  });
  expect(document.activeElement).toBe(menu);
  expect(proceed).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("跳转分集")).toBeNull();
  fireEvent.mouseDown(screen.getByRole("tab", { name: "分集大纲" }), {
    button: 0,
  });
  const second = await screen.findByRole("button", { name: /第 2 集/ });
  fireEvent.click(second);
  expect(screen.getByText("小云：再见。")).toBeTruthy();
  expect(screen.queryByText("小明：船来了。")).toBeNull();
  const only = screen.getByText("小云：再见。").firstChild!;
  select(only, only);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("button", { name: "引用原文" })).toBeNull();
  expect(reference).toHaveBeenCalledTimes(2);
  selection.removeAllRanges();
  fireEvent.click(screen.getByRole("button", { name: "出场核对" }));
  expect(review.mock.calls.map(([id]) => id)).toEqual([resource, resource]);
  // A stale menu must not send focus to a different episode.
  expect(review.mock.calls[0]![1]()).toBe(false);
  act(() => {
    expect(review.mock.calls[1]![1]()).toBe(true);
  });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "出场核对" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "精读本集" }));
  expect(proceed).toHaveBeenCalledWith(episodes[1], "agent");
});

it("十集分组不混入其他分集，正文翻页后返回当前分组", async () => {
  const { ScriptWorkflow } = await import("@/app/short-drama/script-workflow");
  const items = Array.from({ length: 12 }, (_, i) => ({
    id: String(i + 1),
    seq_no: i + 1,
    span_start: i * 2,
    span_end: i * 2 + 2,
    title: "第" + (i + 1) + "集",
  }));
  api.episodeText.mockResolvedValue({
    script_version_id: resource,
    span_start: 0,
    span_end: 24,
    text: "正文".repeat(12),
    content_hash: "same",
  });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ScriptWorkflow
        owner="owner"
        version={resource}
        projectID={project}
        episodes={items}
      />
    </SWRConfig>,
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "分集大纲" }), {
    button: 0,
  });
  fireEvent.click(await screen.findByRole("button", { name: "11–12" }));
  expect(screen.queryByRole("button", { name: /第 1 集/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /第 11 集/ }));
  fireEvent.click(screen.getByRole("button", { name: "下一集" }));
  expect((screen.getByLabelText("跳转分集") as HTMLSelectElement).value).toBe(
    "11",
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "分集大纲" }), {
    button: 0,
  });
  expect(
    screen.getByRole("button", { name: "11–12" }).getAttribute("aria-pressed"),
  ).toBe("true");
});

it("分集目录平铺全部分集，点击使用正式分集 ID", async () => {
  const { ScriptEpisodeDirectory } =
    await import("@/app/short-drama/script-episode-directory");
  const { SidebarProvider } = await import("@/components/ui/sidebar");
  const select = jest.fn();
  const episodes = Array.from({ length: 12 }, (_, i) => ({
    id: String(i + 1),
    seq_no: i + 1,
    title: i === 10 ? "## EPISODE 11" : "第" + (i + 1) + "集 归航",
  }));
  const view = (id: string) => (
    <SidebarProvider>
      <ul>
        <ScriptEpisodeDirectory
          episodes={episodes}
          select={select}
          current={id}
          sceneCounts={new Map([["2", 3]])}
        />
      </ul>
    </SidebarProvider>
  );
  const { rerender } = render(view("11"));
  const current = screen.getByRole("button", { name: "第 11 集" });
  expect(current.textContent).toBe("第 11 集");
  expect(screen.getByText("3 场")).toBeTruthy();
  expect(current.title).toContain("EPISODE 11");
  expect(
    screen
      .getByRole("button", { name: "第 11 集" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(screen.queryByRole("button", { name: /第 1–10 集/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /第 2 集 *归航/ }));
  expect(select).toHaveBeenCalledWith("2");
  rerender(view("2"));
  expect(
    screen
      .getByRole("button", { name: /第 2 集 *归航/ })
      .getAttribute("aria-current"),
  ).toBe("page");
});

it("目录跳转只展开目标分集，保留已收起的其他集和原始 Markdown 行", async () => {
  const { ScriptWorkflow } = await import("@/app/short-drama/script-workflow");
  const a =
    "## EPISODE 1\n\n### INT. LIBRARY – DAY\n\n**VIOLET**\nStay with me.\n";
  const b =
    "## EPISODE 2 · 归航\n\n### EXT. PORT – NIGHT\n\n**JANE**\n\nLet's go.";
  const episodes = [
    {
      id: project,
      seq_no: 1,
      title: "## EPISODE 1",
      span_start: 0,
      span_end: a.length,
    },
    {
      id: resource,
      seq_no: 2,
      title: "## EPISODE 2 · 归航",
      span_start: a.length,
      span_end: a.length + b.length,
    },
  ];
  api.episodeText.mockResolvedValue({
    script_version_id: resource,
    span_start: 0,
    span_end: a.length + b.length,
    text: a + b,
    content_hash: "same",
  });
  const cache = new Map();
  const view = (id: string, jump: number) => (
    <SWRConfig value={{ provider: () => cache }}>
      <ScriptWorkflow
        owner="owner"
        projectID={project}
        version={resource}
        episodes={episodes}
        initialID={id}
        navigation={jump}
      />
    </SWRConfig>
  );
  const { rerender } = render(view(project, 0));
  const first = await screen.findByRole("button", { name: "第 1 集" });
  expect(screen.queryByText(/EPISODE 1/)).toBeNull();
  expect(
    screen.getByRole("heading", { name: "INT. LIBRARY – DAY" }),
  ).toBeTruthy();
  expect(screen.getByText("VIOLET").tagName).toBe("STRONG");
  const second = screen.getByRole("button", { name: "第 2 集 · 归航" });
  fireEvent.click(screen.getByRole("button", { name: /收起全部/ }));
  rerender(view(resource, 1));
  expect(first.getAttribute("aria-expanded")).toBe("false");
  expect(second.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Let's go.")).toBeTruthy();
  fireEvent.click(second);
  rerender(view(resource, 2));
  expect(second.getAttribute("aria-expanded")).toBe("true");
  expect(api.episodeText).toHaveBeenCalledTimes(1);
});

it("长剧只排版读到的正文，跳到末集立即给出场头，保留原文搜索", () => {
  const episodes = Array.from({ length: 60 }, (_, index) => ({
    id: String(index + 1),
    seq_no: index + 1,
  }));
  const book = episodes.map((_, i) => ({
    lines: [
      "### EXT. STREET " + (i + 1) + " – DAY",
      "",
      "Line " + (i + 1) + " begins.",
    ],
  }));
  const view = (startAt: number) => (
    <ScriptEpisodeReader
      book={book}
      startAt={startAt}
      navigation={startAt}
      owner="owner"
      projectID={project}
      version={resource}
      episodes={episodes}
    />
  );
  const { rerender, container } = render(view(0));
  expect(
    container.querySelectorAll('article[aria-label="剧本阅读"]'),
  ).toHaveLength(1);
  expect(container.textContent).toContain("Line 60 begins.");
  rerender(view(59));
  expect(
    screen.getByRole("heading", { name: "EXT. STREET 60 – DAY" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: "EXT. STREET 1 – DAY" }),
  ).toBeTruthy();
  expect(
    container.querySelectorAll('article[aria-label="剧本阅读"]'),
  ).toHaveLength(2);
  expect(api.episodeText).not.toHaveBeenCalled();
});

function renderSplit(confirmed: boolean, refresh = jest.fn(async () => {})) {
  const row = {
    id: "ep",
    project_id: project,
    script_version_id: resource,
    split_set_id: "split",
    span_start: 0,
    span_end: 4,
  };
  api.split.mockResolvedValue({
    version_id: resource,
    head: {
      split_revision: 11,
      confirmed_split_set_id: confirmed ? "split" : undefined,
    },
    episodes: [row],
    candidate: { id: "candidate", version_id: resource, boundaries: [row] },
  });
  api.episodeText.mockResolvedValue({
    script_version_id: resource,
    span_start: 0,
    span_end: 4,
    text: "回到车站",
    content_hash: "h",
  });
  const proceed = jest.fn(),
    close = jest.fn();
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ScriptAnalysisDialog
        pid={project}
        vid={resource}
        owner="test-owner"
        head={{ project_id: project, revision: 7, draft_version_id: resource }}
        writable
        close={close}
        refresh={refresh}
        proceed={proceed}
      />
    </SWRConfig>,
  );
  return { close, proceed, refresh };
}
it("确认分集只保存边界，仍由作者决定采用版本", async () => {
  const { close, proceed, refresh } = renderSplit(false);
  fireEvent.click(await screen.findByRole("button", { name: "确认分集" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(api.confirmSplit).toHaveBeenCalledTimes(1);
  expect(api.adopt).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(proceed).not.toHaveBeenCalled();
});
it("采用成功并刷新后直接回正文，不替作者进入制作或发起精读", async () => {
  const { close, proceed, refresh } = renderSplit(true);
  const adopt = await screen.findByRole("button", { name: "采用剧本" });
  expect(screen.getByText(/解析资产时再选择范围/)).toBeTruthy();
  fireEvent.click(adopt);
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(api.adopt).toHaveBeenCalledWith(
    { pid: project, vid: resource },
    {
      ack_invalidate: false,
      expected_revision: 7,
      expected_split_revision: 11,
    },
    expect.anything(),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(proceed).not.toHaveBeenCalled();
});
it("采用回执不确定时原地保留核对和重试，恢复后使用相同幂等键返回正文", async () => {
  api.adopt
    .mockRejectedValueOnce(new Error("lost response"))
    .mockResolvedValueOnce({});
  const { close, proceed } = renderSplit(true);
  fireEvent.click(await screen.findByRole("button", { name: "采用剧本" }));
  const retry = await screen.findByRole("button", { name: "重试原操作" });
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(api.adopt.mock.calls[1]?.[2]?.headers).toEqual(
    api.adopt.mock.calls[0]?.[2]?.headers,
  );
  expect(proceed).not.toHaveBeenCalled();
});
