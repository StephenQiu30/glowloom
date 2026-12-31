import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const api = (() => ({
  preview: mockFn(),
  library: mockFn(),
  download: mockFn(),
}))();

jest.doMock("@/api/media", () => ({
  getMediaPreview: api.preview,
  previewLibraryMediaAsset: api.library,
  downloadDocumentAsset: api.download,
}));

const { AssetPreview } =
  require("@/components/media/asset-preview") as typeof import("@/components/media/asset-preview");
const { ProjectMediaPreview, ProjectMediaThumbnail } =
  require("@/components/media/project-media") as typeof import("@/components/media/project-media");
const { SpaceContext } =
  require("@/components/spaces/space-context") as typeof import("@/components/spaces/space-context");
const { installDevelopmentTransport } =
  require("@/lib/development-transport") as typeof import("@/lib/development-transport");
const { getRequestContext, setCreationScope, setCSRFToken } =
  require("@/lib/request") as typeof import("@/lib/request");

const url = "https://fixture.test/first";
function receipt(src = url) {
  return {
    asset: { id: "asset", project_id: "project" },
    url: src,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

function preview(kind = "audio") {
  return (
    <ProjectMediaPreview projectID="project" id="asset" kind={kind} large />
  );
}

function inSpace(id?: string, kind = "audio", writable = true) {
  return (
    <SpaceContext.Provider
      value={{
        spaces: [],
        selected: id
          ? {
              id,
              kind: "team",
              name: "团队空间",
              role: writable ? "team_owner" : "viewer",
              team_id: id,
              writable,
            }
          : null,
        pending: !id,
        error: "",
        refresh: async () => {},
        select: async () => {},
      }}
    >
      {preview(kind)}
    </SpaceContext.Provider>
  );
}

beforeEach(() => {
  setCreationScope("first");
  jest.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  setCSRFToken(null);
  setCreationScope(null);
  api.preview.mockReset();
  api.library.mockReset();
  api.download.mockReset();
  jest.restoreAllMocks();
});

it.each([
  ["image", "thumb_256"],
  ["video", "poster"],
] as const)(
  "列表的 %s 卡片进入可视区域才授权并读取 %s",
  async (kind, variant) => {
    const originalObserver = globalThis.IntersectionObserver;
    let enter: (() => void) | undefined;
    globalThis.IntersectionObserver = class {
      constructor(private notify: IntersectionObserverCallback) {}
      observe(target: Element) {
        enter = () =>
          this.notify(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof IntersectionObserver;
    const thumbnail = `https://fixture.test/${variant}.png`;
    const { expires_at } = receipt();
    api.preview.mockResolvedValue(receipt());
    api.library.mockResolvedValue({
      ...receipt(),
      asset: { id: "asset", kind, revision: 1 },
      renditions: [
        {
          kind: "thumb_640",
          url: "https://fixture.test/larger.png",
          expires_at,
        },
        { kind: variant, url: thumbnail, expires_at },
      ],
    });
    try {
      const { container } = render(
        <ProjectMediaThumbnail projectID="project" id="asset" kind={kind} />,
      );
      await act(async () => {});
      expect(enter).toBeDefined();
      expect(
        container.querySelector('[data-deferred] [data-slot="skeleton"]'),
      ).toBeTruthy();
      expect(api.library).not.toHaveBeenCalled();
      expect(container.querySelector("img, video")).toBeNull();
      expect(
        container.querySelector('span[data-slot="skeleton"]'),
      ).not.toBeNull();
      await act(async () => enter?.());
      expect(api.library).toHaveBeenCalledWith(
        { scope: "project", project_id: "project", item_id: "asset" },
        expect.anything(),
      );
      expect(container.querySelector("img")?.getAttribute("src")).toBe(
        thumbnail,
      );
      expect(container.querySelector("video")).toBeNull();
      expect(container.querySelector("[data-deferred]")).toBeNull();
      const image = container.querySelector("img")!;
      expect(container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
      fireEvent.load(image);
      await waitFor(() =>
        expect(container.querySelector('[data-slot="skeleton"]')).toBeNull(),
      );
      expect(api.preview).not.toHaveBeenCalled();

      render(preview(kind));
      await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
      const detail =
        kind === "video"
          ? screen.getByLabelText("视频素材")
          : screen.getByRole("img", { name: "素材预览" });
      expect(detail.getAttribute("src")).toBe(url);
    } finally {
      globalThis.IntersectionObserver = originalObserver;
    }
  },
);

it("素材缺少视频封面时保留占位且不读取原视频", async () => {
  api.library.mockResolvedValue({
    ...receipt(),
    asset: { id: "asset", kind: "video" },
    renditions: [],
  });
  const { container } = render(
    <ProjectMediaThumbnail projectID="project" id="asset" kind="video" />,
  );
  await screen.findByText("预览暂不可用");
  expect(container.querySelector("img, video")).toBeNull();
  expect(api.preview).not.toHaveBeenCalled();
});

it("多个项目预览共用读取，空间退休同步移除仍挂载的媒体地址", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
  api.preview.mockReturnValue(pending.promise);
  const first = render(preview());
  render(preview());
  await waitFor(() => expect(api.preview).toHaveBeenCalled());
  expect(api.preview).toHaveBeenCalledTimes(1);
  const signal = api.preview.mock.calls[0][1].signal as AbortSignal;
  await act(async () => pending.resolve(receipt()));
  const [left, right] = screen.getAllByLabelText("音频素材");
  first.unmount();
  expect(left.getAttribute("src")).toBeNull();
  expect(signal.aborted).toBe(false);
  act(() => {
    setCreationScope("second");
    expect(right.getAttribute("src")).toBeNull();
  });
  expect(signal.aborted).toBe(true);
  expect(screen.queryByLabelText("音频素材")).toBeNull();
  act(() => setCreationScope("first"));
  expect(api.preview).toHaveBeenCalledTimes(1);
});

it("会话退休拒绝仍返回的旧项目回执", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
  api.preview.mockReturnValue(pending.promise);
  render(preview("image"));
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
  act(() => setCSRFToken("next-session"));
  await act(async () => pending.resolve(receipt()));
  expect(screen.queryByRole("img", { name: "素材预览" })).toBeNull();
  expect(api.preview.mock.calls[0][1].signal.aborted).toBe(true);
});

it("局部所有者撤下媒体源，保留其他视图共用的签名", async () => {
  api.preview.mockResolvedValue(receipt());
  const context = getRequestContext();
  const dialog = new AbortController();
  render(
    <ProjectMediaPreview
      projectID="project"
      id="asset"
      kind="audio"
      owner={{ context, signal: dialog.signal }}
    />,
  );
  render(preview());
  await waitFor(() =>
    expect(screen.getAllByLabelText("音频素材")).toHaveLength(2),
  );
  const [local, sibling] = screen.getAllByLabelText("音频素材");
  expect(api.preview).toHaveBeenCalledTimes(1);
  act(() => {
    dialog.abort();
    expect(local.getAttribute("src")).toBeNull();
    expect(sibling.getAttribute("src")).toBe(url);
  });
  expect(api.preview.mock.calls[0][1].signal.aborted).toBe(false);
});

it("最后一个局部所有者退出时立即中止签名请求", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
  api.preview.mockReturnValue(pending.promise);
  const owner = new AbortController();
  render(
    <ProjectMediaPreview
      projectID="project"
      id="asset"
      kind="audio"
      owner={{ context: getRequestContext(), signal: owner.signal }}
    />,
  );
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
  act(() => {
    owner.abort();
    expect(api.preview.mock.calls[0][1].signal.aborted).toBe(true);
  });
  await act(async () => pending.resolve(receipt()));
  expect(screen.queryByLabelText("音频素材")).toBeNull();
});

it("StrictMode 首次挂载只申请一次签名，播放源仍绑定", async () => {
  api.preview.mockResolvedValue(receipt());
  render(<StrictMode>{preview()}</StrictMode>);
  const player = await screen.findByLabelText("音频素材");
  expect(player.getAttribute("src")).toBe(url);
  expect(api.preview).toHaveBeenCalledTimes(1);
});

it("首个空间绑定前不读取预览，随后切换时不重绑", async () => {
  setCreationScope(null);
  const current = "https://fixture.test/current";
  api.preview.mockResolvedValueOnce(receipt(current));
  const view = render(inSpace());
  await act(async () => {});
  expect(api.preview).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toBe("正在读取预览…");
  act(() => setCreationScope("first"));
  view.rerender(inSpace("first"));
  expect((await screen.findByLabelText("音频素材")).getAttribute("src")).toBe(
    current,
  );
  act(() => setCreationScope("second"));
  view.rerender(inSpace("second"));
  expect(screen.queryByLabelText("音频素材")).toBeNull();
  expect(api.preview).toHaveBeenCalledTimes(1);
});

it("等待匹配空间的视图不接受下一个会话的同名空间", () => {
  setCreationScope(null);
  const view = render(inSpace("first"));
  act(() => {
    setCSRFToken("new-actor");
    setCreationScope("first");
  });
  view.rerender(inSpace("first"));
  expect(screen.queryByRole("status")).toBeNull();
  expect(api.preview).not.toHaveBeenCalled();
});

it("项目视频重试时恢复上次播放位置", async () => {
  const renewed = "https://fixture.test/renewed";
  api.preview
    .mockResolvedValueOnce(receipt())
    .mockResolvedValueOnce(receipt(renewed));
  render(preview("video"));
  const player = await screen.findByLabelText<HTMLVideoElement>("视频素材");
  expect(player.getAttribute("src")).toBe(url);
  Object.defineProperty(player, "readyState", { value: 2 });
  player.currentTime = 8;
  fireEvent.timeUpdate(player);
  player.currentTime = 0;
  fireEvent.error(player);
  expect(player.getAttribute("src")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  const next = await screen.findByLabelText<HTMLVideoElement>("视频素材");
  expect(next.getAttribute("src")).toBe(renewed);
  Object.defineProperty(next, "duration", { value: 20 });
  fireEvent.loadedMetadata(next);
  expect(next.currentTime).toBe(8);
});

it("仅在已安装且匹配的开发传输中接受同源 blob 预览", async () => {
  const localURL = `blob:${window.location.origin}/preview`;
  api.preview.mockResolvedValue(receipt(localURL));
  const rejected = render(preview("image"));
  await screen.findByText("预览暂不可用");
  rejected.unmount();
  setCreationScope(null);
  const uninstall = installDevelopmentTransport({
    matches: (path) => path === window.location.pathname,
    request: async () => undefined,
  });
  try {
    render(preview("image"));
    expect(
      (await screen.findByRole("img", { name: "素材预览" })).getAttribute(
        "src",
      ),
    ).toBe(localURL);
  } finally {
    uninstall();
  }
});

it("拒绝缺少绝对地址前缀的 HTTP 预览回执", async () => {
  api.preview.mockResolvedValue(receipt("https:fixture.test/preview"));
  render(preview("image"));
  await screen.findByText("预览暂不可用");
  expect(screen.queryByRole("img", { name: "素材预览" })).toBeNull();
});

it.each(["project", "library"])(
  "同一团队权限改变时 %s 播放器立即卸载原件并重新申请试听",
  async (source) => {
    const request = source === "project" ? api.preview : api.library;
    const sample = "https://fixture.test/preview.mp3";
    request
      .mockResolvedValueOnce(receipt())
      .mockResolvedValueOnce(receipt(sample));
    const item = {
      id: "asset",
      title: "团队录音",
      kind: "audio",
      favorite: false,
      revision: 1,
      catalog_state: "active" as const,
      updated_at: "2026-12-21T00:00:00Z",
    };
    const player = (readOnly: boolean) =>
      source === "project" ? (
        inSpace("first", "audio", !readOnly)
      ) : (
        <AssetPreview
          large
          readOnly={readOnly}
          projectID="project"
          item={item}
        />
      );
    const { container, rerender } = render(player(false));
    await waitFor(() =>
      expect(container.querySelector("audio")?.getAttribute("src")).toBe(url),
    );
    const original = container.querySelector("audio")!;
    rerender(player(true));
    expect(original.getAttribute("src")).toBeNull();
    await waitFor(() =>
      expect(container.querySelector("audio")?.getAttribute("src")).toBe(
        sample,
      ),
    );
    expect(container.querySelector("audio")?.getAttribute("controlslist")).toBe(
      "nodownload",
    );
    expect(request).toHaveBeenCalledTimes(2);
  },
);

it("只读时文档无预览不提供原件，恢复可写后才显示下载", () => {
  const view = render(inSpace("first", "document", false));
  expect(screen.getByText("预览暂不可用")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "下载原件" })).toBeNull();
  expect(api.download).not.toHaveBeenCalled();
  expect(api.preview).not.toHaveBeenCalled();
  view.rerender(inSpace("first", "document"));
  expect(screen.getByRole("button", { name: "下载原件" })).toBeTruthy();
});

it.each(["audio", "video"])("只读空间 %s 只展示预览播放控件", async (kind) => {
  api.preview.mockResolvedValue(receipt());
  render(inSpace("first", kind, false));
  const player = await screen.findByLabelText(
    kind === "audio" ? "音频素材" : "视频素材",
  );
  expect(player.getAttribute("controlslist")).toBe("nodownload");
  expect(api.download).not.toHaveBeenCalled();
});

it("首个空间尚未绑定时文档不开放下载", () => {
  setCreationScope(null);
  render(preview("document"));
  expect(screen.getByText("小说文档").textContent).toBe("小说文档");
  expect(screen.queryByRole("button", { name: "下载原件" })).toBeNull();
  expect(api.download).not.toHaveBeenCalled();
});

it("文档保持原件下载入口，并在授权退休时取消下载", async () => {
  const pending = Promise.withResolvers<Blob>();
  api.download.mockReturnValue(pending.promise);
  render(preview("document"));
  fireEvent.click(screen.getByRole("button", { name: "下载原件" }));
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.download).toHaveBeenCalledWith(
    { pid: "project", asset_id: "asset" },
    { responseType: "blob", signal: expect.any(AbortSignal) },
  );
  const signal = api.download.mock.calls[0][1].signal as AbortSignal;
  const click = jest.spyOn(HTMLAnchorElement.prototype, "click");
  const save = jest.spyOn(URL, "createObjectURL");
  act(() => setCreationScope("second"));
  await act(async () => pending.resolve(new Blob(["document"])));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole("button", { name: "下载原件" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});

it("图层预览拒绝已变动的图片版本，重新选定当前版本后显示", async () => {
  const current = receipt();
  api.preview.mockResolvedValue({
    ...current,
    asset: { ...current.asset, kind: "image", revision: 3 },
  });
  const pinned = (revision: number) => (
    <ProjectMediaPreview
      projectID="project"
      id="asset"
      kind="image"
      revision={revision}
    />
  );
  const view = render(pinned(2));
  await screen.findByTitle("预览暂不可用");
  expect(screen.queryByRole("img", { name: "素材预览" })).toBeNull();
  view.rerender(pinned(3));
  expect(
    (await screen.findByRole("img", { name: "素材预览" })).getAttribute("src"),
  ).toBe(url);
});

it.each(["video", "audio"] as const)(
  "对话 %s 只使用一个 Elements 播放器，重试保留进度，切换空间立即释放预览",
  async (kind) => {
    const renewed = "https://fixture.test/renewed";
    const asset = { id: "asset", project_id: "project", kind, revision: 3 };
    api.preview
      .mockResolvedValueOnce({ ...receipt(), asset })
      .mockResolvedValueOnce({ ...receipt(renewed), asset });
    const { container } = render(
      <StrictMode>
        <ProjectMediaPreview
          projectID="project"
          id="asset"
          kind={kind}
          aspectRatio="9:16"
          large
          conversationPlayer
          revision={3}
        />
      </StrictMode>,
    );
    const selector = '[data-slot="' + kind + '-player"] ' + kind;
    await waitFor(() => expect(container.querySelector(selector)).toBeTruthy());
    expect(container.querySelectorAll("audio, video")).toHaveLength(1);
    const player = container.querySelector<HTMLMediaElement>(selector)!;
    expect(player.getAttribute("src")).toBe(url);
    if (kind === "video") {
      expect(player.controls).toBe(true);
      expect(player.parentElement!.className).toContain("aspect-[9/16]");
    } else {
      expect(
        screen.getByRole("button", { name: /播放.*音频素材/ }),
      ).toBeTruthy();
    }
    Object.defineProperty(player, "readyState", { value: 2 });
    player.currentTime = 7;
    fireEvent.timeUpdate(player);
    player.currentTime = 0;
    fireEvent.error(player);
    expect(await screen.findByText("预览暂不可用")).toBeTruthy();
    expect(player.getAttribute("src")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(container.querySelector(selector)?.getAttribute("src")).toBe(
        renewed,
      ),
    );
    const next = container.querySelector<HTMLMediaElement>(selector)!;
    Object.defineProperty(next, "duration", { value: 25 });
    fireEvent.loadedMetadata(next);
    expect(next.currentTime).toBe(7);
    act(() => setCreationScope("second"));
    expect(next.getAttribute("src")).toBeNull();
    expect(container.querySelector(selector)).toBeNull();
    expect(api.preview).toHaveBeenCalledTimes(2);
  },
);
