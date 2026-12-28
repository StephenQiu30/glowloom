import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

const api = (() => ({
  list: mockFn(),
  preview: mockFn(),
  upload: mockFn(),
  detail: mockFn(),
}))();

jest.doMock("@/api/media", () => ({
  listMediaLibrary: api.list,
  getMediaPreview: api.preview,
  getMediaLibraryItem: api.detail,
}));

jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => null,
}));

jest.doMock("@/components/media/upload-dialog", () => ({
  UploadDialog: (props: unknown) => {
    api.upload(props);
    return <div data-testid="project-upload" />;
  },
}));

const { findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { render } =
  require("../../../feedback") as typeof import("../../../feedback");
const { ProjectAssetDialog } =
  require("@/components/media/project-asset-dialog") as typeof import("@/components/media/project-asset-dialog");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const pid = "00000000-0000-4000-8000-000000000001";
const a = {
  id: "00000000-0000-4000-8000-000000000011",
  project_id: pid,
  kind: "image",
  revision: 1,
  file_name: "海边香氛.png",
};
const b = {
  ...a,
  id: "00000000-0000-4000-8000-000000000012",
  file_name: "蓝蝶.png",
};
function library(items: API.AssetSummary[], page = 1, total = items.length) {
  return {
    current_actor_id: pid,
    current_org_id: pid,
    library_id: pid,
    revision: 1,
    scope: { kind: "project", project_id: items[0]?.project_id ?? pid },
    page,
    page_size: 20,
    total,
    items: items.map((asset) => ({
      id: asset.id,
      asset_id: asset.id,
      kind: asset.kind,
      catalog_state: "active",
      media: { ...asset, project_id: undefined },
    })),
  };
}
beforeEach(() => {
  resetTestMocks();
  api.preview.mockImplementation(({ asset_id }) =>
    Promise.resolve({
      asset: asset_id === a.id ? a : b,
      url: "https://example.invalid/asset.png",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }),
  );
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  jest.useRealTimers();
});
it("对话文档选择在确认时重新核验当前项目身份和版本", async () => {
  const document = { ...a, kind: "document", file_name: "小说.txt" };
  const page = library([document]);
  page.items[0].id = b.id;
  api.list.mockResolvedValue(page);
  api.detail.mockResolvedValue({
    ...page.items[0],
    media: { ...document, project_id: undefined },
  });
  const add = mockFn();
  render(
    <ProjectAssetDialog
      projectID={pid}
      reference
      initialKind="document"
      allowDocumentSelection
      onClose={mockFn()}
      onAdd={add}
    />,
  );
  const choice = await screen.findByRole("button", {
    name: "选择素材 小说.txt",
  });
  expect(choice.hasAttribute("disabled")).toBe(false);
  expect(screen.getByText("小说文档")).toBeTruthy();
  expect(screen.queryByText("音频素材")).toBeNull();
  fireEvent.click(choice);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "添加为参考" }));
  await waitFor(() => expect(add).toHaveBeenCalledWith([document], new Map()));
  expect(api.detail).toHaveBeenCalledWith(
    { scope: "project", project_id: pid, item_id: b.id },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(api.preview).not.toHaveBeenCalled();
  add.mockClear();
  api.detail.mockResolvedValue({
    ...page.items[0],
    media: { ...document, revision: 2, project_id: undefined },
  });
  fireEvent.click(screen.getByRole("button", { name: "添加为参考" }));
  await screen.findByText("素材权限或版本已变化，请重新选择。");
  expect(add).not.toHaveBeenCalled();
});

it("普通画布文档保持只读，未开放文档选择能力时上传也不自动选择", async () => {
  const document = { ...a, kind: "document", file_name: "小说.txt" };
  api.list.mockResolvedValue(library([document]));
  const add = mockFn();
  render(
    <ProjectAssetDialog
      projectID={pid}
      initialKind="document"
      onClose={mockFn()}
      onAdd={add}
    />,
  );
  expect(
    (
      await screen.findByRole("button", { name: "选择素材 小说.txt" })
    ).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "上传素材" }));
  act(() => api.upload.mock.lastCall![0].onUploaded(document));
  expect(
    screen.getByRole("button", { name: "添加到画布" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(add).not.toHaveBeenCalled();
});
it("单选参考上传同类素材时替换原选择，异类上传不改变参考类型", async () => {
  api.list.mockResolvedValue(library([a, b]));
  const add = mockFn();
  render(
    <ProjectAssetDialog
      projectID={pid}
      reference
      initialKind="image"
      onClose={mockFn()}
      onAdd={add}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  const replacement = screen.getByRole("button", { name: "选择素材 蓝蝶.png" });
  expect(replacement.hasAttribute("disabled")).toBe(false);
  fireEvent.click(replacement);
  expect(replacement.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(
    screen.getByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "上传素材" }));
  act(() => api.upload.mock.lastCall![0].onUploaded(b));
  fireEvent.click(screen.getByRole("button", { name: "添加为参考" }));
  await waitFor(() =>
    expect(add).toHaveBeenCalledWith(
      [b],
      new Map([[b.id, "https://example.invalid/asset.png"]]),
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "上传素材" }));
  act(() => api.upload.mock.lastCall![0].onUploaded({ ...b, kind: "video" }));
  await waitFor(() => expect(api.list.mock.lastCall![0].kind).toBe("image"));
});
it("多选、搜索与分页保留已选资源身份，确认前不写入画布", async () => {
  api.list
    .mockResolvedValueOnce(library([a], 1, 41))
    .mockResolvedValueOnce(library([b], 2, 41))
    .mockResolvedValue(library([a, b]));
  const add = mockFn();
  render(<ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={add} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 蓝蝶.png" }),
  );
  fireEvent.change(screen.getByLabelText("搜索项目素材"), {
    target: { value: "蓝蝶" },
  });
  expect(
    screen.queryByRole("button", { name: "选择素材 海边香氛.png" }),
  ).toBeNull();
  expect(screen.getByText("已选择 2 个素材（最多 24 个）")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  await waitFor(() =>
    (() => {
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith([a, b], expect.any(Map));
    })(),
  );
  expect(api.list.mock.calls[1][0]).toMatchObject({
    scope: "project",
    project_id: pid,
    kind: "image",
    page: 2,
    page_size: 20,
  });
});
it("跨项目回执不进入可选素材，重新读取可恢复", async () => {
  api.list
    .mockResolvedValueOnce(library([{ ...a, project_id: a.id }]))
    .mockResolvedValueOnce(library([a]));
  render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  expect(await screen.findByRole("alert")).toHaveProperty(
    "textContent",
    expect.stringContaining("素材暂时无法读取"),
  );
  expect(
    screen.queryByRole("button", { name: "选择素材 海边香氛.png" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByRole("button", { name: "选择素材 海边香氛.png" });
});
it("关闭弹窗中止读取，迟到回执不能继续更新弹窗", async () => {
  let finish!: (v: unknown) => void;
  api.list.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(1));
  const signal = api.list.mock.calls[0][1].signal as AbortSignal;
  view.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => finish(library([a])));
  expect(screen.queryByRole("dialog")).toBeNull();
});
it("真实空列表和已加载素材搜索无结果具有不同提示", async () => {
  api.list.mockImplementation(({ search }) =>
    Promise.resolve(library(search ? [] : [a])),
  );
  render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  await screen.findByRole("button", { name: "选择素材 海边香氛.png" });
  fireEvent.change(screen.getByLabelText("搜索项目素材"), {
    target: { value: "不存在" },
  });
  expect(await screen.findByText("没有匹配的素材")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "添加到画布" }).hasAttribute("disabled"),
  ).toBe(true);
});

it("真实空分页显示空态而非回执错误", async () => {
  api.list.mockResolvedValue(library([]));
  render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  expect(await screen.findByText("当前项目暂无此类素材")).toBeTruthy();
  expect(screen.queryByText(/连接中断|结果未确认/)).toBeNull();
});

it("仅提供项目资产时，主体初始页回到可用的资产标签", async () => {
  api.list.mockResolvedValue(library([a]));
  render(
    <ProjectAssetDialog
      projectID={pid}
      initialTab="subjects"
      onClose={mockFn()}
      onAdd={mockFn()}
    />,
  );
  expect(screen.queryByRole("tab", { name: "主体" })).toBeNull();
  expect(
    screen.getByRole("tab", { name: "资产" }).getAttribute("aria-selected"),
  ).toBe("true");
  await screen.findByRole("button", { name: "选择素材 海边香氛.png" });
  expect(screen.queryByRole("tab", { name: "主体" })).toBeNull();
});

it("搜索交给完整服务端分页，不遍历或客户端过滤，选中项保留", async () => {
  api.list.mockImplementation(({ search }) =>
    Promise.resolve(search ? library([b]) : library([a], 1, 100)),
  );
  render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  fireEvent.change(screen.getByLabelText("搜索项目素材"), {
    target: { value: "蓝蝶" },
  });
  expect(
    await screen.findByRole("button", { name: "选择素材 蓝蝶.png" }),
  ).toBeTruthy();
  expect(screen.getByText("已选择 1 个素材（最多 24 个）")).toBeTruthy();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.list.mock.lastCall![0]).toMatchObject({ search: "蓝蝶", page: 1 });
  fireEvent.click(screen.getByRole("button", { name: "选择本页" }));
  expect(screen.getByText("已选择 2 个素材（最多 24 个）")).toBeTruthy();
});
it("确认核验失败保留选择且不调用添加", async () => {
  api.list.mockResolvedValue(library([a]));
  api.preview.mockRejectedValue(new Error("素材不可用"));
  const add = mockFn();
  render(<ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={add} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  expect((await findFeedback()).textContent).toContain("素材不可用");
  expect(add).not.toHaveBeenCalled();
  expect(screen.getByText("已选择 1 个素材（最多 24 个）")).toBeTruthy();
});

it("项目素材确认拒绝失效回执并停止同批其他素材读取", async () => {
  api.list.mockResolvedValue(library([a, b]));
  api.preview
    .mockResolvedValueOnce({
      asset: a,
      url: "https://example.invalid/asset.png",
      expires_at: "2000-01-01T00:00:00Z",
    })
    .mockImplementationOnce(() => new Promise(() => {}));
  const add = mockFn();
  const view = render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={add} />,
  );
  await screen.findByRole("button", { name: "选择素材 海边香氛.png" });
  fireEvent.click(screen.getByRole("button", { name: "选择本页" }));
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  try {
    expect((await findFeedback()).textContent).toContain(
      "素材权限或版本已变化，请重新选择。",
    );
    expect(api.preview.mock.calls[1][1].signal.aborted).toBe(true);
    expect(add).not.toHaveBeenCalled();
  } finally {
    view.unmount();
  }
});

it("素材核验期间切换空间，旧失败不提示也不能重新确认旧选择", async () => {
  setCreationScope(pid);
  api.list.mockResolvedValue(library([a]));
  const verification = Promise.withResolvers<unknown>();
  api.preview.mockReturnValueOnce(verification.promise);
  const add = mockFn();
  const close = mockFn();
  render(<ProjectAssetDialog projectID={pid} onClose={close} onAdd={add} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  const confirm = screen.getByRole("button", { name: "添加到画布" });
  fireEvent.click(confirm);
  await act(async () => {
    setCreationScope(b.id);
    verification.reject(new Error("旧素材不可用"));
  });
  expect(screen.queryByText("旧素材不可用")).toBeNull();
  expect(api.preview.mock.calls[0][1].signal.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(close).toHaveBeenCalledTimes(1);
  fireEvent.click(confirm);
  expect(api.preview).toHaveBeenCalledTimes(1);
  expect(add).not.toHaveBeenCalled();
});

it("项目素材弹窗退役时关闭已打开的上传表单", async () => {
  setCreationScope(pid);
  api.list.mockResolvedValue(library([]));
  const close = mockFn();
  render(
    <ProjectAssetDialog projectID={pid} onClose={close} onAdd={mockFn()} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "上传素材" }));
  expect(screen.getByTestId("project-upload")).toBeTruthy();
  await act(async () => setCreationScope(b.id));
  expect(screen.queryByTestId("project-upload")).toBeNull();
  expect(close).toHaveBeenCalledTimes(1);
});

it("项目素材等待搜索消抖时切换空间，不发送旧请求", async () => {
  jest.useFakeTimers();
  setCreationScope(pid);
  api.list.mockResolvedValue(library([a]));
  render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  await act(async () => jest.advanceTimersByTimeAsync(0));
  fireEvent.change(screen.getByLabelText("搜索项目素材"), {
    target: { value: "旧关键词" },
  });
  await act(async () => {
    setCreationScope(b.id);
    await jest.advanceTimersByTimeAsync(250);
  });
  expect(api.list).toHaveBeenCalledTimes(1);
});

it("画布替换只列出允许类型，单选新素材替换旧选择", async () => {
  api.list.mockResolvedValue(library([a, b]));
  const add = mockFn();
  render(
    <ProjectAssetDialog
      projectID={pid}
      allowedKinds={["image"]}
      selectionLimit={1}
      canvasPresentation
      onClose={mockFn()}
      onAdd={add}
    />,
  );
  expect(screen.queryByRole("radio", { name: "视频" })).toBeNull();
  fireEvent.click(
    await screen.findByRole("button", { name: "选择素材 海边香氛.png" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "选择素材 蓝蝶.png" }));
  expect(
    screen
      .getByRole("button", { name: "选择素材 海边香氛.png" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: "添加到画布" }));
  await waitFor(() =>
    (() => {
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith(
        [b],
        new Map([[b.id, "https://example.invalid/asset.png"]]),
      );
    })(),
  );
});
it("切换媒体类型清除图片多选规格并从第一页读取，切回不复活条件", async () => {
  api.list.mockResolvedValue(library([]));
  render(
    <ProjectAssetDialog projectID={pid} onClose={mockFn()} onAdd={mockFn()} />,
  );
  await screen.findByText("当前项目暂无此类素材");
  fireEvent.keyDown(screen.getByRole("button", { name: "实际分辨率" }), {
    key: "Enter",
  });
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "1K" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "2K" }));
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.keyDown(screen.getByRole("button", { name: "图片比例" }), {
    key: "Enter",
  });
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "16:9" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "1:1" }));
  await waitFor(() =>
    expect(api.list.mock.lastCall![0]).toMatchObject({
      kind: "image",
      resolutions: "1K,2K",
      ratios: "16:9,1:1",
      page: 1,
    }),
  );
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(screen.getByRole("radio", { name: "视频" }));
  await waitFor(() =>
    expect(api.list.mock.lastCall![0]).toMatchObject({
      kind: "video",
      resolutions: undefined,
      ratios: undefined,
      page: 1,
    }),
  );
  fireEvent.click(screen.getByRole("radio", { name: "图片" }));
  await waitFor(() =>
    expect(api.list.mock.lastCall![0]).toMatchObject({
      kind: "image",
      resolutions: undefined,
      ratios: undefined,
      page: 1,
    }),
  );
  fireEvent.keyDown(screen.getByRole("button", { name: "实际分辨率" }), {
    key: "Enter",
  });
  expect(
    screen
      .getByRole("menuitemcheckbox", { name: "2K" })
      .getAttribute("data-state"),
  ).toBe("unchecked");
});
