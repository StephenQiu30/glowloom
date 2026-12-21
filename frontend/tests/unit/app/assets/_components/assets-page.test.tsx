import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../../test-mocks";

const state = (() => ({
  session: null as { actor: { id: string } } | null,
  login: mockFn(),
}))();

jest.doMock("@/components/layout/page-layout", () => ({
  PageLayout: ({ children }: { children: ReactNode }) => children,
}));

jest.doMock("@/components/layout/basic-layout", () => ({
  useLoginDialog: () => state.login,
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => state.session,
}));

jest.doMock("@/lib/request", () => ({
  ...jest.requireActual<typeof import("@/lib/request")>("@/lib/request"),
  request: mockFn(),
}));

const { SpaceContext } =
  require("@/components/spaces/space-context") as typeof import("@/components/spaces/space-context");
const { ReferenceLibrary } =
  require("@/components/media/reference-library") as typeof import("@/components/media/reference-library");
const { ReferenceAssetsPage: AssetsPage } =
  require("@/app/assets/_components/assets-page") as typeof import("@/app/assets/_components/assets-page");
const { request, RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");

// Isolated transport tests. These responses never enter the running application.
const actor = "11111111-1111-4111-8111-111111111111";
const library = "22222222-2222-4222-8222-222222222222";
const emptyPage = {
  current_actor_id: actor,
  current_org_id: library,
  library_id: library,
  scope: { kind: "personal" },
  revision: 1,
  page: 1,
  page_size: 20,
  next_cursor: null,
  total: 0,
  items: [],
  folders: [],
  folder_counts: {},
};
beforeEach(() => {
  jest.clearAllMocks();
  window.history.replaceState({}, "", "/assets");
  state.session = { actor: { id: actor } };
  mockedFunction(request).mockReset().mockResolvedValue(emptyPage);
});
afterEach(cleanup);

function renderReadOnlyTeam() {
  return render(
    <SpaceContext.Provider
      value={{
        spaces: [],
        selected: {
          kind: "team",
          id: library,
          name: "工作室",
          team_id: library,
          role: "viewer",
          writable: false,
        },
        pending: false,
        error: "",
        refresh: async () => {},
        select: async () => {},
      }}
    >
      <ReferenceLibrary embedded />
    </SpaceContext.Provider>,
  );
}

it.each([
  ["creation_context_empty", 404, "暂无可查看的团队素材"],
  ["not_found", 404, "团队素材暂时无法读取"],
  ["unauthorized", 401, "团队素材暂时无法读取"],
  ["dependency_unavailable", 503, "团队素材暂时无法读取"],
] as const)(
  "只读团队区分无素材与读取失败 %s",
  async (code, status, message) => {
    mockedFunction(request).mockRejectedValueOnce(
      new RequestError(code, status),
    );
    renderReadOnlyTeam();
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "上传素材" })).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it("只读团队缺少试听副本时只重试预览，不提供原件", async () => {
  const item = {
    id: "33333333-3333-4333-8333-333333333333",
    title: "团队试听.wav",
    kind: "audio",
    favorite: false,
    updated_at: "2026-10-23T00:00:00Z",
    revision: 1,
    catalog_state: "active",
  };
  const preview = "https://media.example.test/audio_preview.mp3";
  const projectID = "44444444-4444-4444-8444-444444444444";
  const urls: string[] = [];
  let available = false;
  mockedFunction(request).mockImplementation(async (url) => {
    urls.push(url);
    if (url === "/api/creation-context")
      return {
        id: projectID,
        canvas_id: null,
        name: "工作室",
        aspect_ratio: "16:9",
        style_key: null,
        revision: 1,
        update_time: item.updated_at,
      };
    if (url === "/api/media/library")
      return {
        ...emptyPage,
        scope: { kind: "project", project_id: projectID },
        total: 1,
        items: [item],
      };
    if (!available) throw new RequestError("preview_unavailable", 409);
    return {
      asset: item,
      url: preview,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
  });
  const release = jest
    .spyOn(HTMLMediaElement.prototype, "load")
    .mockImplementation(() => {});
  try {
    const view = renderReadOnlyTeam();
    fireEvent.click(
      await screen.findByRole("button", { name: "查看 团队试听.wav" }),
    );
    await screen.findByText("预览暂不可用");
    expect(screen.queryByText("下载原件")).toBeNull();
    expect(document.querySelector("audio")).toBeNull();
    available = true;
    fireEvent.click(screen.getByRole("button", { name: "重试预览" }));
    await waitFor(() =>
      expect(document.querySelector("audio")?.src).toBe(preview),
    );
    const audio = document.querySelector("audio")!;
    expect(audio.getAttribute("controlslist")).toBe("nodownload");
    expect(screen.queryByText("下载原件")).toBeNull();
    const path = `/api/media/library/items/${item.id}/preview`;
    expect(urls).toEqual([
      "/api/creation-context",
      "/api/media/library",
      path,
      path,
    ]);
    view.unmount();
    expect(audio.hasAttribute("src")).toBe(false);
  } finally {
    release.mockRestore();
  }
});

it("在画布面板搜索参考素材并保留画布地址", async () => {
  window.history.replaceState({}, "", "/canvas?canvas_id=example");
  render(<ReferenceLibrary embedded />);
  await screen.findByText("这里还没有素材");
  const search = screen.getByRole("searchbox", { name: "搜索参考素材" });
  fireEvent.change(search, { target: { value: "素材名称" } });
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByText("没有匹配的素材");
  expect(request).toHaveBeenLastCalledWith(
    "/api/media/library",
    expect.objectContaining({
      params: expect.objectContaining({
        scope: "personal",
        search: "素材名称",
      }),
    }),
  );
  expect(window.location.pathname + window.location.search).toBe(
    "/canvas?canvas_id=example",
  );
  expect(screen.queryByRole("link", { name: "返回资产" })).toBeNull();
  const layout = screen.getByRole("button", { name: "资产显示方式" });
  fireEvent.keyDown(layout, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "列表" }));
  expect(
    screen
      .getByRole("region", { name: "参考素材" })
      .getAttribute("data-layout"),
  ).toBe("list");
});

it("reference media and folder filters restore from a bookmark and keep URL state", async () => {
  const initialFilter = {
    kind: "model",
    search: "长名称",
    favorite: true,
    trash: false,
    folder: "33333333-3333-4333-8333-333333333333",
    order: "name_asc",
    recent: true,
  };
  render(<AssetsPage initialFilter={initialFilter} />);
  await screen.findByText("没有匹配的素材");
  expect(request).toHaveBeenCalledWith(
    "/api/media/library",
    expect.objectContaining({
      params: expect.objectContaining({
        kind: "model",
        search: "长名称",
        favorite_only: true,
        folder_id: initialFilter.folder,
        order: "name_asc",
        recent_only: true,
      }),
    }),
  );
  expect(new URLSearchParams(location.search).get("reference_kind")).toBe(
    "model",
  );
  expect(new URLSearchParams(location.search).get("view")).toBe("reference");
});

it("收藏预览中的素材后保持弹窗并更新操作状态", async () => {
  const item = {
    id: "33333333-3333-4333-8333-333333333333",
    title: "预览测试",
    kind: "image",
    revision: 1,
    favorite: false,
    catalog_state: "active",
    updated_at: "2026-10-23T00:00:00Z",
  };
  let saved = false;
  mockedFunction(request).mockImplementation(async (url) => {
    if (url.endsWith("/commands")) {
      saved = true;
      return {
        ...emptyPage,
        revision: 2,
        items: [{ id: item.id, revision: 2 }],
      };
    }
    return {
      ...emptyPage,
      revision: saved ? 2 : 1,
      total: 1,
      items: [{ ...item, revision: saved ? 2 : 1, favorite: saved }],
    };
  });
  render(<AssetsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "查看 预览测试" }));
  fireEvent.click(screen.getByRole("button", { name: "收藏" }));
  await screen.findByRole("button", { name: "取消收藏" });
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("未登录参考素材保留返回资产入口，不读取私人接口", () => {
  state.session = null;
  render(<AssetsPage />);
  expect(
    screen.getByRole("link", { name: "返回资产" }).getAttribute("href"),
  ).toBe("/assets");
  expect(screen.queryByRole("tab", { name: "生成历史" })).toBeNull();
  expect(screen.getByRole("radiogroup", { name: "素材类型" })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "上传素材" }).hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "登录 / 注册" }));
  expect(state.login).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("共 0 个素材")).toBeNull();
});

it("请求成功后才显示真实空库，最近30天参数发送到生成的客户端", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  expect(request).toHaveBeenCalledWith(
    "/api/media/library",
    expect.objectContaining({
      params: expect.objectContaining({
        scope: "personal",
        kind: "image",
        limit: 20,
        cursor: undefined,
        order: "updated_desc",
      }),
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "最近30天" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/media/library",
      expect.objectContaining({
        params: expect.objectContaining({ recent_only: true }),
      }),
    ),
  );
});

it("读取失败与空库不同，重试重新访问真实接口", async () => {
  mockedFunction(request).mockRejectedValueOnce(
    new RequestError("unavailable", 503),
  );
  render(<AssetsPage />);
  await screen.findByText("无法读取素材");
  expect(screen.queryByText("这里还没有素材")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取素材" }));
  await screen.findByText("这里还没有素材");
  expect(request).toHaveBeenCalledTimes(2);
});

it("拒绝跨账号回执并在接口返回401时回到登录引导", async () => {
  mockedFunction(request).mockResolvedValueOnce({
    ...emptyPage,
    current_actor_id: library,
  });
  render(<AssetsPage />);
  await screen.findByText("无法读取素材");
  expect(screen.queryByText("这里还没有素材")).toBeNull();
  mockedFunction(request).mockRejectedValueOnce(
    new RequestError("unauthenticated", 401),
  );
  fireEvent.click(screen.getByRole("button", { name: "重试读取素材" }));
  await screen.findByText("登录查看你的素材");
  expect(screen.queryByText("共 0 个素材")).toBeNull();
});

it("参考素材不再包含误导的项目生成历史页签", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  expect(screen.getByRole("heading", { name: "参考素材" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "生成历史" })).toBeNull();
});

it("创建文件夹携带库版本和幂等键，成功后重新读取列表", async () => {
  mockedFunction(request).mockImplementation(async (url) =>
    url.endsWith("/commands") ? { ...emptyPage, revision: 2 } : emptyPage,
  );
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));
  fireEvent.change(screen.getByRole("textbox", { name: "文件夹名称" }), {
    target: { value: "品牌素材" },
  });
  fireEvent.click(screen.getByRole("button", { name: "创建文件夹" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "/api/media/library/commands",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Idempotency-Key": expect.any(String),
        }),
        data: expect.objectContaining({
          scope: { kind: "personal" },
          expected_revision: 1,
          action: "create_folder",
          folder: expect.objectContaining({ name: "品牌素材" }),
        }),
      }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    mockedFunction(request).mock.calls.filter(
      ([url]) => url === "/api/media/library",
    ),
  ).toHaveLength(2);
});

it("独立参考素材按游标续载，保留已展示素材和批量选择", async () => {
  const item = (n: number) => ({
    id: `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`,
    title: `素材 ${n}`,
    kind: "image",
    revision: 1,
    favorite: false,
    catalog_state: "active",
    updated_at: "2026-10-19T00:00:00Z",
  });
  mockedFunction(request).mockImplementation(async (url, options) => {
    if (url !== "/api/media/library") return {};
    const next = (options?.params as { cursor?: string })?.cursor === "more";
    return {
      ...emptyPage,
      total: 2,
      items: [item(next ? 2 : 1)],
      next_cursor: next ? null : "more",
    };
  });
  const original = globalThis.IntersectionObserver;
  let reachTail: (() => void) | undefined;
  globalThis.IntersectionObserver = class {
    constructor(private notify: IntersectionObserverCallback) {}
    observe(target: Element) {
      if (target.getAttribute("data-slot") === "collection-continuation")
        reachTail = () =>
          this.notify(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
  try {
    render(<AssetsPage />);
    await screen.findByRole("button", { name: "查看 素材 1" });
    expect(screen.queryByText("每页")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
    fireEvent.click(screen.getByRole("button", { name: "选择 素材 1" }));
    expect(reachTail).toBeDefined();
    act(() => reachTail?.());
    await screen.findByRole("button", { name: "选择 素材 2" });
    expect(screen.getByRole("button", { name: "选择 素材 1" })).toBeTruthy();
    expect(screen.getByText("已选择 1 项")).toBeTruthy();
    expect(request).toHaveBeenCalledWith(
      "/api/media/library",
      expect.objectContaining({
        params: expect.objectContaining({ cursor: "more", limit: 20 }),
      }),
    );
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  } finally {
    cleanup();
    globalThis.IntersectionObserver = original;
  }
});

async function toggleFavoriteFilter() {
  fireEvent.keyDown(screen.getByRole("button", { name: /筛选素材/ }), {
    key: "Enter",
  });
  fireEvent.click(
    await screen.findByRole("menuitemcheckbox", { name: "仅显示收藏" }),
  );
}

it("收藏统一从筛选菜单开启，返回保留类型和时间且不修改素材", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  fireEvent.click(screen.getByRole("radio", { name: "视频" }));
  fireEvent.click(screen.getByRole("button", { name: "最近30天" }));
  expect(screen.queryByRole("button", { name: /^收藏$/ })).toBeNull();
  await toggleFavoriteFilter();
  expect(
    screen.getByRole("button", { name: "筛选素材：收藏" }).textContent,
  ).toBe("收藏");
  await screen.findByText("暂无匹配的收藏");
  fireEvent.click(screen.getByRole("button", { name: "返回素材" }));
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/media/library",
      expect.objectContaining({
        params: expect.objectContaining({
          favorite_only: false,
          kind: "video",
          recent_only: true,
        }),
      }),
    ),
  );
  expect(screen.queryByRole("button", { name: "返回素材" })).toBeNull();
  expect(
    mockedFunction(request).mock.calls.every(
      ([url]) => !url.endsWith("/commands"),
    ),
  ).toBe(true);
});

it("收藏加载中和失败后均可返回，菜单取消后恢复筛选入口", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  let fail!: (reason: unknown) => void;
  mockedFunction(request).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  await toggleFavoriteFilter();
  expect(screen.getByRole("status", { name: "正在读取素材" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "返回素材" }).hasAttribute("disabled"),
  ).toBe(false);
  fail(new RequestError("unavailable", 503));
  await screen.findByText("无法读取素材");
  await toggleFavoriteFilter();
  await screen.findByText("这里还没有素材");
  expect(screen.getByRole("button", { name: /^筛选素材$/ }).textContent).toBe(
    "筛选",
  );
});

it("从回收站切换收藏时恢复活动素材范围", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  expect(screen.queryByRole("button", { name: /^回收站$/ })).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: /筛选素材/ }), {
    key: "Enter",
  });
  fireEvent.click(
    await screen.findByRole("menuitemcheckbox", { name: "回收站" }),
  );
  await screen.findByText("回收站为空");
  expect(
    screen.getByRole("button", { name: "筛选素材：回收站" }).textContent,
  ).toBe("回收站");
  await toggleFavoriteFilter();
  await waitFor(() =>
    expect(request).toHaveBeenLastCalledWith(
      "/api/media/library",
      expect.objectContaining({
        params: expect.objectContaining({
          favorite_only: true,
          catalog_state: "active",
        }),
      }),
    ),
  );
});

it("关闭素材预览恢复到打开它的封面按钮", async () => {
  mockedFunction(request).mockResolvedValue({
    ...emptyPage,
    total: 1,
    items: [
      {
        id: "33333333-3333-4333-8333-333333333333",
        title: "焦点素材",
        kind: "image",
        revision: 0,
        favorite: false,
        catalog_state: "active",
        updated_at: "2026-10-28T00:00:00Z",
      },
    ],
  });
  render(<AssetsPage />);
  const opener = await screen.findByRole("button", { name: "查看 焦点素材" });
  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(await screen.findByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});
it("筛选菜单不再重复批量入口，右侧操作可进入批量模式", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  const filter = screen.getByRole("button", { name: "筛选素材" });
  fireEvent.keyDown(filter, { key: "Enter" });
  const menu = await screen.findByRole("menu");
  expect(menu.textContent).not.toContain("批量操作");
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "批量操作" }));
  expect(screen.getByRole("checkbox", { name: "选择已加载素材" })).toBeTruthy();
});
it("空搜索保留关键词并可直接清除且保留其他筛选", async () => {
  render(<AssetsPage />);
  await screen.findByText("这里还没有素材");
  fireEvent.click(screen.getByRole("radio", { name: "视频" }));
  fireEvent.click(screen.getByRole("button", { name: "最近30天" }));
  fireEvent.click(screen.getByRole("button", { name: "搜索参考素材" }));
  const search = screen.getByRole("textbox", { name: "搜索参考素材" });
  fireEvent.change(search, { target: { value: "无匹配素材" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await screen.findByText("没有匹配的素材");
  expect(search).toHaveProperty("value", "无匹配素材");
  fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  await screen.findByText("这里还没有素材");
  expect(search).toHaveProperty("value", "");
  expect(request).toHaveBeenLastCalledWith(
    "/api/media/library",
    expect.objectContaining({
      params: expect.objectContaining({
        search: "",
        kind: "video",
        recent_only: true,
      }),
    }),
  );
});

it.each(["success", "retry", "reopen"])(
  "文件夹内上传归档保持文件与命令一致（%s）",
  async (mode) => {
    const folder = "44444444-4444-4444-8444-444444444444";
    const id = "33333333-3333-4333-8333-333333333333";
    const nextID = "55555555-5555-4555-8555-555555555555";
    let uploaded = false;
    let uploadedID = id;
    let attempts = 0;
    mockedFunction(request).mockImplementation(async (url) => {
      if (url.endsWith("/uploads")) {
        uploaded = true;
        return { asset: { id: uploadedID } };
      }
      if (url.endsWith("/commands")) {
        if (mode !== "success" && ++attempts === 1)
          throw new RequestError("dependency_unavailable", 503);
        return { ...emptyPage, revision: 3, items: [{ id, revision: 1 }] };
      }
      if (url.includes("/items/"))
        return { id: uploadedID, revision: 0, catalog_state: "active" };
      return {
        ...emptyPage,
        revision: uploaded ? 2 : 1,
        folders: [{ id: folder, name: "目标文件夹", revision: 1 }],
      };
    });
    render(<AssetsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "目标文件夹" }));
    await screen.findByRole("button", { name: "返回全部素材" });
    fireEvent.click(screen.getByRole("button", { name: "上传素材" }));
    fireEvent.change(screen.getByLabelText("选择素材文件"), {
      target: {
        files: [
          new File([new Uint8Array([1, 2, 3])], "测试.png", {
            type: "image/png",
          }),
        ],
      },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "上传" }));
    if (mode === "retry") {
      fireEvent.click(await screen.findByRole("button", { name: "重试归档" }));
    }
    if (mode === "reopen") {
      await screen.findByRole("button", { name: "重试归档" });
      fireEvent.click(screen.getByRole("button", { name: "关闭" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      uploadedID = nextID;
      fireEvent.click(screen.getByRole("button", { name: "上传素材" }));
      fireEvent.change(screen.getByLabelText("选择素材文件"), {
        target: {
          files: [
            new File([new Uint8Array([4, 5, 6])], "new.png", {
              type: "image/png",
            }),
          ],
        },
      });
      fireEvent.click(screen.getByRole("checkbox"));
      fireEvent.click(screen.getByRole("button", { name: "上传" }));
    }
    await screen.findByText("素材上传成功");
    const uploads = mockedFunction(request).mock.calls.filter(([url]) =>
      url.endsWith("/uploads"),
    );
    const commands = mockedFunction(request).mock.calls.filter(([url]) =>
      url.endsWith("/commands"),
    );
    expect(uploads).toHaveLength(mode === "reopen" ? 2 : 1);
    expect(commands).toHaveLength(mode === "success" ? 1 : 2);
    if (mode === "retry") expect(commands[1]).toEqual(commands[0]);
    if (mode === "reopen") {
      expect(commands[1][1]?.data).toEqual(
        expect.objectContaining({ items: [{ id: nextID, revision: 0 }] }),
      );
      expect(commands[1][1]?.headers).not.toEqual(commands[0][1]?.headers);
    }
    expect(request).toHaveBeenCalledWith(
      "/api/media/library/commands",
      expect.objectContaining({
        data: expect.objectContaining({
          action: "move_items",
          target_folder_id: folder,
          expected_revision: 2,
          items: [{ id, revision: 0 }],
        }),
      }),
    );
  },
);
