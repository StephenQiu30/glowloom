import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../../test-mocks";

const mocks = (() => ({ list: mockFn(), preview: mockFn() }))();

jest.doMock("@/api/media", () => ({
  listMediaLibrary: mocks.list,
  getMediaPreview: mocks.preview,
}));

jest.doMock(
  "@/components/canvas-editor/director/director-asset-preview.tsx",
  () => ({
    DirectorProjectAssetPreview: () => <span>真实预览入口</span>,
  }),
);

const { DirectorProjectAssets } =
  require("@/components/canvas-editor/director/director-project-assets.tsx") as typeof import("@/components/canvas-editor/director/director-project-assets.tsx");
const { getRequestContext, setCreationScope, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

const projectID = "10000000-0000-4000-8000-000000000001";
const asset = {
  id: "10000000-0000-4000-8000-000000000002",
  project_id: projectID,
  kind: "model",
  revision: 1,
  file_name: "场景模型.glb",
};
function page(items = [asset], index = 1, total = items.length) {
  return {
    current_actor_id: projectID,
    current_org_id: projectID,
    library_id: projectID,
    revision: 1,
    scope: { kind: "project", project_id: projectID },
    page: index,
    page_size: 20,
    total,
    items: items.map((media) => ({
      id: media.id,
      asset_id: media.id,
      kind: "model",
      catalog_state: "active",
      media,
    })),
  };
}
function mount() {
  const place = mockFn();
  const props = {
    projectID,
    context: getRequestContext(),
    previewsVisible: true,
    kind: "model" as const,
    objectKind: "actor" as const,
    search: "",
    beginSelection: mockFn(() => place),
  };
  return { ...render(<DirectorProjectAssets {...props} />), props, place };
}
function receipt(current = asset) {
  return {
    asset: current,
    url: "https://example.invalid/model.glb",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}
beforeEach(() => {
  mocks.list.mockResolvedValue(page());
  mocks.preview.mockResolvedValue(receipt());
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  resetTestMocks();
});
it("loads project-scoped media and verifies the current receipt before handing off placement", async () => {
  const { props, place } = mount();
  expect(screen.getByRole("status").textContent).toContain("加载");
  fireEvent.click(await screen.findByRole("button", { name: /场景模型/ }));
  await waitFor(() => expect(place).toHaveBeenCalledWith(asset));
  expect(props.beginSelection).toHaveBeenCalledWith(
    "model",
    "actor",
    expect.any(AbortController),
  );
  expect(mocks.list.mock.calls[0][0]).toMatchObject({
    scope: "project",
    project_id: projectID,
    kind: "model",
    page: 1,
    page_size: 20,
  });
});
it("shows empty and failed states and retries without inventing local assets", async () => {
  mocks.list
    .mockRejectedValueOnce(new Error("网络暂不可用"))
    .mockResolvedValue(page([]));
  mount();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "网络暂不可用",
  );
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(
    await screen.findByText("暂无模型，可导入本地模型或从项目选择。"),
  ).toBeTruthy();
});
it("素材读取异常显示可恢复的中文提示，重试时撤下旧报错", async () => {
  const retried = Promise.withResolvers<ReturnType<typeof page>>();
  mocks.list
    .mockRejectedValueOnce(new RequestError("request_unconfirmed"))
    .mockReturnValueOnce(retried.promise);
  mount();
  expect((await screen.findByRole("alert")).textContent).toContain(
    "素材读取超时或连接中断，请重试",
  );
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => retried.resolve(page([])));
  expect(
    await screen.findByText("暂无模型，可导入本地模型或从项目选择。"),
  ).toBeTruthy();
});

it("deduplicates later pages and preserves the server page progression", async () => {
  mocks.list.mockResolvedValueOnce(page([asset], 1, 41)).mockResolvedValueOnce(
    page(
      [
        asset,
        {
          ...asset,
          id: "10000000-0000-4000-8000-000000000003",
          file_name: "第二模型",
        },
      ],
      2,
      41,
    ),
  );
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
  await screen.findByRole("button", { name: /第二模型/ });
  expect(screen.getAllByText("真实预览入口")).toHaveLength(2);
  expect(mocks.list.mock.calls[1][0].page).toBe(2);
});
it("收起只卸载预览，保留加载后的列表及页码", async () => {
  mocks.list.mockResolvedValueOnce(page([asset], 1, 41)).mockResolvedValueOnce(
    page(
      [
        {
          ...asset,
          id: "10000000-0000-4000-8000-000000000003",
          file_name: "第二模型",
        },
      ],
      2,
      41,
    ),
  );
  const { props, rerender } = mount();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
  await screen.findByRole("button", { name: /第二模型/ });
  expect(screen.getAllByText("真实预览入口")).toHaveLength(2);

  rerender(<DirectorProjectAssets {...props} previewsVisible={false} />);
  expect(screen.queryByText("真实预览入口")).toBeNull();
  rerender(<DirectorProjectAssets {...props} />);

  expect(screen.getAllByText("真实预览入口")).toHaveLength(2);
  expect(screen.getByRole("button", { name: /第二模型/ })).toBeTruthy();
  expect(mocks.list).toHaveBeenCalledTimes(2);
});
it("a list retry does not cancel an independent asset selection", async () => {
  const more = Promise.withResolvers<unknown>();
  const preview = Promise.withResolvers<unknown>();
  mocks.list
    .mockResolvedValueOnce(page([asset], 1, 41))
    .mockReturnValueOnce(more.promise);
  mocks.preview.mockReturnValueOnce(preview.promise);
  const { place } = mount();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
  fireEvent.click(screen.getByRole("button", { name: /场景模型/ }));
  const signal = mocks.preview.mock.calls[0][1].signal;
  await act(async () => more.reject(new Error("翻页暂时失败")));
  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(3));
  expect(signal.aborted).toBe(false);
  await act(async () => preview.resolve(receipt()));
  expect(place).toHaveBeenCalledTimes(1);
});
it("rejects changed asset revisions before placement", async () => {
  mocks.preview.mockResolvedValue(receipt({ ...asset, revision: 2 }));
  const { place } = mount();
  fireEvent.click(await screen.findByRole("button", { name: /场景模型/ }));
  await screen.findByRole("alert");
  expect(place).not.toHaveBeenCalled();
});
it("aborts and discards a late selection receipt after unmount", async () => {
  let resolve!: (value: unknown) => void;
  mocks.preview.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { unmount, place } = mount();
  fireEvent.click(await screen.findByRole("button", { name: /场景模型/ }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalled());
  const signal = mocks.preview.mock.calls[0][1].signal;
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ asset }));
  expect(place).not.toHaveBeenCalled();
});
it("ignores a response after account or organization scope changes", async () => {
  let resolve!: (value: unknown) => void;
  mocks.preview.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { place } = mount();
  fireEvent.click(await screen.findByRole("button", { name: /场景模型/ }));
  await waitFor(() => expect(mocks.preview).toHaveBeenCalled());
  const signal = mocks.preview.mock.calls[0][1].signal;
  setCreationScope(asset.id);
  await act(async () => resolve({ asset }));
  expect(signal.aborted).toBe(true);
  expect(place).not.toHaveBeenCalled();
});

it("does not dispatch a queued or newly keyed search from the retired library", async () => {
  jest.useFakeTimers();
  try {
    setCreationScope(projectID);
    const { props, rerender } = mount();
    await act(async () => jest.advanceTimersByTimeAsync(0));
    rerender(<DirectorProjectAssets {...props} search="待执行" />);
    await act(async () => {
      setCreationScope(asset.id);
      await jest.advanceTimersByTimeAsync(200);
    });
    rerender(<DirectorProjectAssets {...props} search="切换后" />);
    await act(async () => jest.advanceTimersByTimeAsync(200));
    expect(mocks.list).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
