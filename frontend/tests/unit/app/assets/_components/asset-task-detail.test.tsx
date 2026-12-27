import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../../test-mocks";

const api = (() => ({ get: mockFn() }))();

jest.doMock("@/api/operations", () => ({ getOperation: api.get }));

jest.doMock("@/components/generation/rich-generation", () => ({
  RichGeneration: () => null,
}));

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: ({ kind }: { kind: string }) => (
    <span>{kind === "video" ? "视频预览已加载" : "图片预览已加载"}</span>
  ),
}));

const { TaskDetail } =
  require("@/components/generation/task-detail") as typeof import("@/components/generation/task-detail");
const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

const id = "11111111-1111-4111-8111-111111111111";
const projectID = "22222222-2222-4222-8222-222222222222";
afterEach(() => {
  cleanup();
  resetTestMocks();
});

it.each([
  ["not_sent", "生成请求未发出，预占已释放"],
  ["reservation_released", "已取消"],
])("对话中的取消任务使用已核实的派单状态 %s", async (reason, label) => {
  api.get.mockResolvedValueOnce({
    id,
    project_id: projectID,
    status: "cancelled",
    capability: "image.generate",
    mode: "text2image",
    params: { quality: "medium" },
    output_count: 1,
    outputs: [],
    billing_outcome: {
      reason,
      charge_state: "released",
      delivery_state: "unrecoverable",
      reconciliation_required: false,
      evidence_present: false,
      charged_micros: 0,
      reserved_micros: 4000000,
      released_micros: 4000000,
    },
  });
  render(
    <TaskDetail id={id} projectID={projectID} presentation="conversation" />,
  );
  expect(await screen.findByText(label)).toBeTruthy();
  expect(screen.getByText(/1 张 · 中等画质/)).toBeTruthy();
  expect(screen.queryByText(/重复提交|费用仍在核对/)).toBeNull();
});

it.each([
  {
    kind: "video",
    mode: "text2video",
    model: "Seedance",
    params: { ratio: "16:9", duration: 5, resolution: "720p" },
    summary: "Seedance · 5 秒 · 16:9 · 720p",
    preview: "视频预览已加载",
  },
  {
    kind: "image",
    mode: "text2image",
    model: "Seedream",
    params: { aspect_ratio: "3:4", resolution: "2K" },
    summary: "Seedream · 3:4 · 2K",
    preview: "图片预览已加载",
  },
])(
  "history opens $kind immediately with a concise summary",
  async ({ kind, mode, model, params, summary, preview }) => {
    const reuse = mockFn();
    const task = {
      id,
      project_id: projectID,
      status: "completed",
      capability: `${kind}.generate`,
      mode,
      model_name: model,
      params,
      inputs: [{ role: "prompt", text: "窗边的白瓷杯" }],
      outputs: [{ id, kind, media_asset_id: id, moderation_status: "passed" }],
      billing_outcome: { regenerate: "allowed" },
    };
    api.get.mockResolvedValue(task);
    render(
      <TaskDetail
        projectID={projectID}
        id={id}
        presentation="asset"
        assetActions={<span>结果管理</span>}
        onReuse={reuse}
      />,
    );
    expect(await screen.findByText(preview)).toBeTruthy();
    expect(screen.getByText("窗边的白瓷杯")).toBeTruthy();
    expect(screen.getByText(summary)).toBeTruthy();
    expect(screen.queryByText("生成参数")).toBeNull();
    expect(screen.queryByRole("button", { name: "详细信息" })).toBeNull();
    expect(screen.queryByText(/"aspect_ratio":/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新编辑" }));
    expect(reuse).toHaveBeenCalledWith(expect.objectContaining({ id }));
  },
);

it("asset detail replaces a failed first read with an inline retry and never keeps a spinner", async () => {
  api.get.mockRejectedValueOnce(new RequestError("unavailable", 503));
  api.get.mockResolvedValueOnce({
    id,
    project_id: projectID,
    status: "completed",
    inputs: [{ role: "prompt", text: "恢复的真实提示词" }],
    outputs: [],
  });
  render(<TaskDetail projectID={projectID} id={id} presentation="asset" />);
  expect(await screen.findByText("暂时无法读取生成记录")).toBeTruthy();
  expect(screen.queryByText("正在读取结果")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取详情" }));
  expect(await screen.findByText("恢复的真实提示词")).toBeTruthy();
});

it("conversation results expose a focus-managed preview and original download only for approved outputs", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: projectID,
    status: "completed",
    outputs: [
      { id, kind: "image", media_asset_id: id, moderation_status: "passed" },
      {
        id: "33333333-3333-4333-8333-333333333333",
        kind: "image",
        media_asset_id: id,
        moderation_status: "rejected",
      },
    ],
  });
  render(
    <TaskDetail
      projectID={projectID}
      id={id}
      presentation="asset"
      resultActions
    />,
  );
  const preview = await screen.findByRole("button", { name: "预览结果" });
  expect(screen.getAllByRole("button", { name: "下载原件" })).toHaveLength(1);
  fireEvent.click(preview);
  expect(await screen.findByRole("dialog", { name: "结果预览" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  api.get.mockRejectedValue(new RequestError("forbidden", 403));
  fireEvent.click(screen.getByRole("button", { name: "刷新任务" }));
  expect(await screen.findByText("此生成记录已不可访问")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "下载原件" })).toBeNull();
});

it.each([401, 403, 404])(
  "asset detail clears its private prompt and reuse action when a refresh is denied (%s)",
  async (status) => {
    const reuse = mockFn();
    api.get.mockResolvedValueOnce({
      id,
      project_id: projectID,
      status: "completed",
      inputs: [{ role: "prompt", text: "私有提示词" }],
      outputs: [],
    });
    api.get.mockRejectedValueOnce(new RequestError("forbidden", status));
    render(
      <TaskDetail
        projectID={projectID}
        id={id}
        presentation="asset"
        onReuse={reuse}
      />,
    );
    await screen.findByText("私有提示词");
    fireEvent.click(screen.getByRole("button", { name: "刷新任务" }));
    expect(await screen.findByText("此生成记录已不可访问")).toBeTruthy();
    expect(screen.queryByText("私有提示词")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "复用参数重新报价" }),
    ).toBeNull();
    expect(reuse).not.toHaveBeenCalled();
  },
);

it("a removed selected output has an explicit state and disables its result actions", async () => {
  const available = mockFn();
  api.get.mockResolvedValue({
    id,
    project_id: projectID,
    status: "completed",
    outputs: [],
  });
  render(
    <TaskDetail
      projectID={projectID}
      id={id}
      outputID={id}
      presentation="asset"
      onAvailabilityChange={available}
    />,
  );
  expect(await screen.findByText("所选结果已不可用")).toBeTruthy();
  expect(available).toHaveBeenLastCalledWith(false);
});

it("a completed structured candidate without text explains why PDF and Markdown are unavailable", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: projectID,
    status: "completed",
    capability: "text.structured",
    outputs: [{ id, kind: "json", moderation_status: "passed" }],
  });
  render(
    <TaskDetail
      projectID={projectID}
      id={id}
      outputID={id}
      presentation="asset"
    />,
  );
  expect(await screen.findByText("此结果没有可导出的正文")).toBeTruthy();
  expect(
    screen.getByText(
      "该记录未提供文档正文，无法导出PDF或Markdown。你仍可查看生成参数。",
    ),
  ).toBeTruthy();
  expect(screen.queryByText("正在读取结果")).toBeNull();
});

it("an unfinished formal candidate is shown as metadata without implying it can be downloaded", async () => {
  api.get.mockResolvedValue({
    id,
    project_id: projectID,
    status: "failed",
    capability: "image.generate",
    outputs: [
      { id, kind: "document", media_asset_id: id, moderation_status: "passed" },
    ],
  });
  render(
    <TaskDetail
      projectID={projectID}
      id={id}
      outputID={id}
      presentation="asset"
    />,
  );
  expect(
    await screen.findByText("文档结果尚未完成，暂不可下载。"),
  ).toBeTruthy();
  expect(screen.queryByText("暂时无法读取生成记录")).toBeNull();
});
