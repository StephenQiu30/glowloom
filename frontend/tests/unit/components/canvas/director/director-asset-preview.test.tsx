import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import {
  resetTestMocks,
  mockFn,
  restoreGlobals,
  stubGlobal,
} from "../../../../test-mocks";

const mocks = (() => ({ preview: mockFn(), render: mockFn() }))();

jest.doMock("@/api/media", () => ({ getMediaPreview: mocks.preview }));

jest.doMock(
  "@/components/canvas-editor/director/director-asset-preview-renderer.ts",
  () => ({
    renderDirectorAssetThumbnail: mocks.render,
  }),
);

const { DirectorProjectAssetPreview } =
  require("@/components/canvas-editor/director/director-asset-preview.tsx") as typeof import("@/components/canvas-editor/director/director-asset-preview.tsx");
const { getRequestContext, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const asset = {
  id: "10000000-0000-4000-8000-000000000002",
  project_id: "10000000-0000-4000-8000-000000000001",
  kind: "model",
  revision: 1,
  file_name: "模型",
};
const receipt = () => ({
  asset,
  url: "https://example.test/model.glb",
  expires_at: new Date(Date.now() + 60000).toISOString(),
});
beforeEach(() => {
  setCreationScope("current");
  mocks.preview.mockResolvedValue(receipt());
  mocks.render.mockResolvedValue("data:image/png;base64,AA==");
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  resetTestMocks();
  restoreGlobals();
});
it("renders the authorized GLB as an image rather than assigning a GLB URL to an img", async () => {
  render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={asset}
    />,
  );
  const image = await screen.findByRole("img");
  expect(image.getAttribute("src")).toContain("data:image/png");
  expect(mocks.render).toHaveBeenCalledWith(
    "https://example.test/model.glb",
    expect.any(AbortSignal),
  );
});
it("rejects an expired or changed receipt before loading model bytes and allows retry", async () => {
  mocks.preview.mockResolvedValueOnce({
    ...receipt(),
    asset: { ...asset, revision: 2 },
  });
  render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={asset}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "重试预览" }));
  await screen.findByRole("img");
  expect(mocks.render).toHaveBeenCalledTimes(1);
});
it("aborts an in-flight thumbnail render and ignores its late result", async () => {
  let resolve!: (value: string) => void;
  mocks.render.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  const { unmount } = render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={asset}
    />,
  );
  await waitFor(() => expect(mocks.render).toHaveBeenCalled());
  const signal = mocks.render.mock.calls[0][1];
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => resolve("data:image/png;base64,AA=="));
  expect(screen.queryByRole("img")).toBeNull();
});

it("a scope switch aborts the worker reading the old thumbnail", async () => {
  setCreationScope(asset.project_id);
  const thumbnail = Promise.withResolvers<string>();
  mocks.render.mockReturnValueOnce(thumbnail.promise);
  render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={asset}
    />,
  );
  await waitFor(() => expect(mocks.render).toHaveBeenCalledTimes(1));
  const signal = mocks.render.mock.calls[0][1];
  await act(async () => {
    setCreationScope(asset.id);
    thumbnail.resolve("data:image/png;base64,AA==");
  });
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole("img")).toBeNull();
});

it("现场图片在空间退休时同步解除旧媒体源", async () => {
  setCreationScope("current");
  const background = { ...asset, kind: "image", file_name: "背景" };
  mocks.preview.mockResolvedValue({
    ...receipt(),
    asset: background,
    url: "https://example.test/background.png",
  });
  render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={background}
    />,
  );
  const image = await screen.findByRole("img", { name: "背景" });
  act(() => {
    setCreationScope("next");
    expect(image.getAttribute("src")).toBeNull();
  });
  expect(screen.queryByRole("img", { name: "背景" })).toBeNull();
  expect(mocks.render).not.toHaveBeenCalled();
});

it("并发缩略图共享签名读取，最后一项关闭才释放读取", async () => {
  const background = { ...asset, kind: "image", file_name: "背景" };
  const preview = (
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={background}
    />
  );
  const grant = Promise.withResolvers<ReturnType<typeof receipt>>();
  mocks.preview.mockReturnValue(grant.promise);
  const first = render(preview);
  const second = render(preview);
  await waitFor(() => expect(mocks.preview).toHaveBeenCalledTimes(1));
  const signal = mocks.preview.mock.calls[0][1].signal as AbortSignal;
  await act(async () =>
    grant.resolve({
      ...receipt(),
      asset: background,
      url: "https://example.test/background.png",
    }),
  );
  const [left, right] = await screen.findAllByRole("img", { name: "背景" });
  expect(left.getAttribute("src")).toBe(right.getAttribute("src"));
  expect(mocks.preview).toHaveBeenCalledTimes(1);
  first.unmount();
  expect(signal.aborted).toBe(false);
  expect(left.getAttribute("src")).toBeNull();
  second.unmount();
  expect(signal.aborted).toBe(true);
  expect(right.getAttribute("src")).toBeNull();
});

it("GLB 渲染失败后重试会读取新签名", async () => {
  const retryURL = "https://example.test/fresh-model.glb";
  mocks.preview
    .mockResolvedValueOnce(receipt())
    .mockResolvedValueOnce({ ...receipt(), url: retryURL });
  mocks.render.mockRejectedValueOnce(new Error("素材读取失败"));
  render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={asset}
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: "重试预览" }));
  await screen.findByRole("img");
  expect(mocks.preview).toHaveBeenCalledTimes(2);
  expect(mocks.render.mock.calls[1][0]).toBe(retryURL);
});

it("缩略图离开观察范围即释放，返回时向当前授权申请新签名", async () => {
  let setVisible!: (visible: boolean) => void;
  stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        setVisible = (isIntersecting) =>
          callback(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {}
      disconnect() {}
    },
  );
  const background = { ...asset, kind: "image", file_name: "背景" };
  const oldURL = "https://example.test/old.png";
  const newURL = "https://example.test/current.png";
  mocks.preview
    .mockResolvedValueOnce({ ...receipt(), asset: background, url: oldURL })
    .mockResolvedValueOnce({ ...receipt(), asset: background, url: newURL });
  render(
    <DirectorProjectAssetPreview
      context={getRequestContext()}
      projectID={asset.project_id}
      asset={background}
    />,
  );
  expect(mocks.preview).not.toHaveBeenCalled();
  act(() => setVisible(true));
  const first = await screen.findByRole("img", { name: "背景" });
  expect(first.getAttribute("src")).toBe(oldURL);
  const signal = mocks.preview.mock.calls[0][1].signal as AbortSignal;
  act(() => setVisible(false));
  expect(first.getAttribute("src")).toBeNull();
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole("img", { name: "背景" })).toBeNull();
  act(() => setVisible(true));
  expect(
    (await screen.findByRole("img", { name: "背景" })).getAttribute("src"),
  ).toBe(newURL);
});
