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
} from "../../../test-mocks";

const api = (() => ({
  bound: mockFn(),
  library: mockFn(),
  source: mockFn(),
}))();

jest.doMock("@/api/subjects", () => ({
  getSubjectMedia: api.bound,
  previewSubjectSource: api.source,
}));

jest.doMock("@/api/media", () => ({ previewLibraryMediaAsset: api.library }));

const { UnifiedSubjectMedia } =
  require("@/components/subjects/unified-media") as typeof import("@/components/subjects/unified-media");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const makeURL = mockFn(() => "blob:subject-preview"),
  revokeURL = mockFn();
beforeEach(() => {
  resetTestMocks();
  setCreationScope("space-a");
  stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = makeURL;
      static revokeObjectURL = revokeURL;
    },
  );
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
  restoreGlobals();
  jest.restoreAllMocks();
});
it("已绑定预览通过主体版本授权接口读取，并释放本地ObjectURL", async () => {
  api.bound.mockResolvedValue(new Blob(["bytes"], { type: "image/png" }));
  const media = {
    asset_id: "asset",
    asset_revision: 1,
    kind: "image" as const,
    file_name: "主参考.png",
    mime_type: "image/png",
    bound: { subjectID: "subject", versionID: "version", bindingID: "binding" },
  };
  const view = render(
    <UnifiedSubjectMedia scopeID="space-a" media={media} label="主参考图" />,
  );
  await screen.findByRole("img", { name: "主参考图" });
  expect(api.bound).toHaveBeenCalledWith(
    { id: "subject", version: "version", binding: "binding" },
    expect.objectContaining({ responseType: "blob" }),
  );
  expect(api.library).not.toHaveBeenCalled();
  view.unmount();
  expect(revokeURL).toHaveBeenCalledWith("blob:subject-preview");
});
it("卸载后到达的响应不创建遗留的ObjectURL", async () => {
  let resolve!: (value: Blob) => void;
  api.bound.mockImplementation(
    () =>
      new Promise<Blob>((r) => {
        resolve = r;
      }),
  );
  const view = render(
    <UnifiedSubjectMedia
      scopeID="space-a"
      media={{
        asset_id: "asset",
        asset_revision: 1,
        kind: "audio",
        file_name: "音色.wav",
        mime_type: "audio/wav",
        bound: {
          subjectID: "subject",
          versionID: "version",
          bindingID: "voice",
        },
      }}
      label="音色"
    />,
  );
  view.unmount();
  await act(async () => {
    resolve(new Blob(["bytes"]));
  });
  expect(makeURL).not.toHaveBeenCalled();
});

it("空间失效立刻释放预览，复用组件时新授权不借用旧地址", async () => {
  setCreationScope("space-a");
  const next = Promise.withResolvers<Blob>();
  api.bound
    .mockResolvedValueOnce(new Blob(["bytes"]))
    .mockReturnValueOnce(next.promise);
  const media = {
    asset_id: "asset",
    asset_revision: 1,
    kind: "image" as const,
    bound: { subjectID: "subject", versionID: "version", bindingID: "binding" },
  };
  const view = render(
    <UnifiedSubjectMedia
      scopeID="space-a"
      media={media}
      label="空间私有参考"
    />,
  );
  await screen.findByRole("img", { name: "空间私有参考" });
  act(() => {
    setCreationScope(null);
    expect(api.bound.mock.calls[0][1].signal.aborted).toBe(true);
    expect(revokeURL).toHaveBeenCalledTimes(1);
    expect(revokeURL).toHaveBeenCalledWith("blob:subject-preview");
  });
  expect(screen.queryByRole("img", { name: "空间私有参考" })).toBeNull();
  expect(api.bound).toHaveBeenCalledTimes(1);
  act(() => setCreationScope("space-b"));
  render(
    <UnifiedSubjectMedia scopeID="space-a" media={media} label="旧空间参考" />,
  );
  expect(api.bound).toHaveBeenCalledTimes(1);
  view.rerender(
    <UnifiedSubjectMedia
      scopeID="space-b"
      media={media}
      label="空间私有参考"
    />,
  );
  expect(screen.queryByRole("img", { name: "空间私有参考" })).toBeNull();
  await act(async () => next.reject(new Error("forbidden")));
  await screen.findByText("预览暂不可用");
  expect(api.bound).toHaveBeenCalledTimes(2);
  expect(revokeURL).toHaveBeenCalledTimes(1);
});

it("待保存来源使用主体来源预览接口，不调用受个人空间限制的旧预览", async () => {
  api.source.mockResolvedValue({
    asset: { id: "asset" },
    expires_at: new Date(Date.now() + 60000).toISOString(),
    url: "https://example.test/source-preview.png",
  });
  render(
    <UnifiedSubjectMedia
      scopeID="space-a"
      media={{
        asset_id: "asset",
        asset_revision: 7,
        kind: "image",
        file_name: "图.png",
        mime_type: "image/png",
        library_item_id: "item",
        library_source: "subject",
      }}
      label="来源主图"
    />,
  );
  const image = await screen.findByRole("img", { name: "来源主图" });
  expect(image.getAttribute("src")).toBe(
    "https://example.test/source-preview.png",
  );
  expect(api.source).toHaveBeenCalledWith(
    { item_id: "item" },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(api.library).not.toHaveBeenCalled();
  expect(api.bound).not.toHaveBeenCalled();
});

it("音色以真实播放/暂停按钮呈现，并跟随播放结束恢复", async () => {
  api.bound.mockResolvedValue(new Blob(["bytes"], { type: "audio/wav" }));
  const play = jest
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockImplementation(function (this: HTMLMediaElement) {
      fireEvent.play(this);
      return Promise.resolve();
    });
  const pause = jest
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(function (this: HTMLMediaElement) {
      fireEvent.pause(this);
    });
  const view = render(
    <UnifiedSubjectMedia
      scopeID="space-a"
      media={{
        asset_id: "asset",
        asset_revision: 1,
        kind: "audio",
        file_name: "音色.wav",
        mime_type: "audio/wav",
        bound: {
          subjectID: "subject",
          versionID: "version",
          bindingID: "voice",
        },
      }}
      label="上传音色1"
      interactive
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "播放 上传音色1" }),
  );
  expect(play).toHaveBeenCalledTimes(1);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "暂停 上传音色1" }),
    ).toHaveProperty("disabled", false),
  );
  fireEvent.click(screen.getByRole("button", { name: "暂停 上传音色1" }));
  expect(pause).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "播放 上传音色1" }));
  fireEvent.ended(view.container.querySelector("audio")!);
  expect(screen.getByRole("button", { name: "播放 上传音色1" })).toBeTruthy();
  expect(view.container.querySelector("audio")!.controls).toBe(false);
});
