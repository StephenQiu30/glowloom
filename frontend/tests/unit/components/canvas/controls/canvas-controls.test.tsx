import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "next-themes";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const ImageIcon = jest.fn(() => null);

jest.doMock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

jest.doMock("@/components/canvas-editor/lib/node-registry.ts", () => ({
  useNodeRegistryVersion: () => 0,
  listNodeDefinitions: () => [
    { type: "text", title: "文本" },
    { type: "image", title: "图片", icon: <ImageIcon /> },
    { type: "config", title: "配置" },
  ],
}));

jest.doMock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (
    select: (state: { theme: "dark"; setTheme: () => void }) => unknown,
  ) => select({ theme: "dark", setTheme: mockFn() }),
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => null,
}));

const { render, findFeedback } =
  require("../../../../feedback") as typeof import("../../../../feedback");
const { TooltipProvider } =
  require("@/components/ui/tooltip") as typeof import("@/components/ui/tooltip");
const { CanvasTopBar } =
  require("@/components/canvas-editor/controls/canvas-top-bar.tsx") as typeof import("@/components/canvas-editor/controls/canvas-top-bar.tsx");
const { CanvasToolbar } =
  require("@/components/canvas-editor/controls/canvas-toolbar.tsx") as typeof import("@/components/canvas-editor/controls/canvas-toolbar.tsx");
const { CanvasZoomControls } =
  require("@/components/canvas-editor/controls/canvas-zoom-controls.tsx") as typeof import("@/components/canvas-editor/controls/canvas-zoom-controls.tsx");
const { CANVAS_ASSET_PANEL_ID } =
  require("@/components/canvas-editor/store/use-canvas-side-panel-store.ts") as typeof import("@/components/canvas-editor/store/use-canvas-side-panel-store.ts");

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function topBarProps() {
  return {
    title: "画布标题",
    canUndo: false,
    canRedo: false,
    onRenameProject: mockFn(),
    onHome: mockFn(),
    onProjects: mockFn(),
    onCreateProject: mockFn(),

    onImportImage: mockFn(),
    onUndo: mockFn(),
    onRedo: mockFn(),
  };
}

it("即使画布尚不能离开，也能原地打开和收起资产管理", () => {
  const props = topBarProps();
  render(<CanvasTopBar {...props} canSwitchCanvas={false} />);
  const navigation = screen.getByRole("group", { name: "画布导航" });
  const assets = screen.getByRole("button", { name: "资产管理" });
  expect(navigation.contains(assets)).toBe(true);
  expect(assets.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(assets);
  expect(assets.getAttribute("aria-expanded")).toBe("true");
  expect(assets.getAttribute("aria-controls")).toBe(CANVAS_ASSET_PANEL_ID);
  fireEvent.click(assets);
  expect(assets.getAttribute("aria-expanded")).toBe("false");
});

it("保存状态变化时保持搜索面板，定位使用最新节点与回调", async () => {
  const props = topBarProps();
  const first = mockFn();
  const latest = mockFn();
  const node = {
    id: "first",
    type: "text",
    title: "早期标题",
    position: { x: 0, y: 0 },
    width: 120,
    height: 100,
  };
  const nodes = [node];
  const { rerender } = render(
    <CanvasTopBar
      {...props}
      nodes={nodes}
      onFocusNode={first}
      saveControl="待保存"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "搜索画布" }));
  const search = screen.getByPlaceholderText("搜索节点…");
  fireEvent.change(search, { target: { value: "标题" } });
  rerender(
    <CanvasTopBar
      {...props}
      nodes={nodes}
      onFocusNode={first}
      saveControl="已保存"
    />,
  );
  expect(screen.getByDisplayValue("标题")).toBe(search);
  expect(screen.getByText("已保存")).toBeTruthy();
  rerender(
    <CanvasTopBar
      {...props}
      nodes={[{ ...node, id: "second", title: "新标题" }]}
      onFocusNode={latest}
    />,
  );
  expect(screen.queryByRole("button", { name: /定位.*早期标题/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /定位.*新标题/ }));
  await waitFor(() => expect(latest).toHaveBeenCalledWith("second"));
  expect(first).not.toHaveBeenCalled();
});

it("合并画布入口后保留撤销、配置节点和只读限制", () => {
  const create = mockFn();
  const undo = mockFn();
  const props = {
    selectedCount: 1,
    canvasTool: "select" as const,
    canUndo: true,
    canRedo: false,
    backgroundMode: "dots" as const,
    showImageInfo: false,
    onCreateNode: create,
    onUndo: undo,
    onRedo: mockFn(),
    onUpload: mockFn(),
    onBrowseAssets: mockFn(),
    onDelete: mockFn(),
    onClear: mockFn(),
    onCanvasToolChange: mockFn(),
    onBackgroundModeChange: mockFn(),
    onShowImageInfoChange: mockFn(),
  };
  const { rerender } = render(
    <TooltipProvider>
      <CanvasToolbar {...props} />
    </TooltipProvider>,
  );
  expect(screen.queryByRole("button", { name: "添加节点" })).toBeNull();
  expect(screen.queryByRole("button", { name: "画布外观" })).toBeNull();
  const renders = ImageIcon.mock.calls.length;
  expect(renders).toBeGreaterThan(0);
  rerender(
    <TooltipProvider>
      <CanvasToolbar {...props} canRedo selectedCount={2} />
    </TooltipProvider>,
  );
  expect(ImageIcon).toHaveBeenCalledTimes(renders);
  const nextCreate = mockFn();
  rerender(
    <TooltipProvider>
      <CanvasToolbar {...props} onCreateNode={nextCreate} />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "添加图片节点" }));
  expect(nextCreate).toHaveBeenCalledWith("image");
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "更多画布操作" }));
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  expect(undo).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "添加配置节点" }));
  expect(nextCreate).toHaveBeenCalledWith("config");
  fireEvent.click(screen.getByRole("button", { name: "从素材库添加" }));
  expect(props.onBrowseAssets).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("switch", { name: "图片信息" })).toBeTruthy();
  rerender(
    <TooltipProvider>
      <CanvasToolbar {...props} canEdit={false} />
    </TooltipProvider>,
  );
  expect(
    (screen.getByRole("button", { name: "添加图片节点" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("button", { name: "添加配置节点" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(
    (screen.getByRole("button", { name: "删除选中" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("缩放菜单保留吸附开关和适应画布，移除重复视图菜单", () => {
  const snap = mockFn();
  const fit = mockFn();
  render(
    <TooltipProvider>
      <CanvasZoomControls
        scale={1}
        onScaleChange={mockFn()}
        onFit={fit}
        isMiniMapOpen={false}
        onToggleMiniMap={mockFn()}
        showConnections
        onToggleConnections={mockFn()}
        snapToGrid={false}
        onToggleSnap={snap}
      />
    </TooltipProvider>,
  );
  expect(screen.queryByRole("button", { name: "视图设置" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "缩放选项，当前 100%" }));
  fireEvent.click(screen.getByRole("button", { name: "网格吸附" }));
  expect(snap).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "适应画布" }));
  expect(fit).toHaveBeenCalledTimes(1);
});

it("在原位编辑缩放并保留键盘焦点，指针按钮直接切换模式", async () => {
  const zoom = mockFn();
  const mode = mockFn();
  render(
    <TooltipProvider>
      <CanvasZoomControls
        canvasTool="select"
        onCanvasToolChange={mode}
        scale={1}
        onScaleChange={zoom}
        onFit={mockFn()}
        isMiniMapOpen={false}
        onToggleMiniMap={mockFn()}
        showConnections
        onToggleConnections={mockFn()}
        snapToGrid={false}
        onToggleSnap={mockFn()}
      />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "画布操作模式：选择" }));
  expect(mode).toHaveBeenCalledWith("pan");
  fireEvent.click(screen.getByRole("button", { name: "缩放选项，当前 100%" }));
  const input = screen.getByRole("textbox", { name: "缩放比例（百分比）" });
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input, { target: { value: "abc" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect((await findFeedback("有效")).textContent).toContain("有效");
  expect(zoom).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "138%" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(zoom).toHaveBeenCalledWith(1.38);
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("主题入口收进更多菜单，选择后持久保存并在重开时恢复", async () => {
  const { unmount } = render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
      <TooltipProvider>
        <CanvasToolbar
          header={<div>画布标题</div>}
          viewControls={<div>视图控制</div>}
          selectedCount={0}
          canvasTool="select"
          canUndo={false}
          canRedo={false}
          backgroundMode="dots"
          showImageInfo={false}
          onCreateNode={mockFn()}
          onUndo={mockFn()}
          onRedo={mockFn()}
          onUpload={mockFn()}
          onBrowseAssets={mockFn()}
          onDelete={mockFn()}
          onClear={mockFn()}
          onCanvasToolChange={mockFn()}
          onBackgroundModeChange={mockFn()}
          onShowImageInfoChange={mockFn()}
        />
      </TooltipProvider>
    </ThemeProvider>,
  );
  expect(screen.queryByRole("button", { name: "切换主题" })).toBeNull();
  const more = screen.getByRole("button", { name: "更多画布操作" });
  const layout = more.closest("[data-canvas-controls]");
  expect(layout?.contains(screen.getByText("画布标题"))).toBe(true);
  expect(layout?.contains(screen.getByText("视图控制"))).toBe(true);
  expect(
    layout?.contains(screen.getByRole("button", { name: "添加文本节点" })),
  ).toBe(true);
  fireEvent.click(more);
  const toggle = await screen.findByRole("button", { name: "切换主题" });
  fireEvent.keyDown(toggle, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "浅色" }));
  await waitFor(() =>
    expect(document.documentElement.classList.contains("light")).toBe(true),
  );
  expect(localStorage.getItem("theme")).toBe("light");
  unmount();
  render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
      <div>重开</div>
    </ThemeProvider>,
  );
  await waitFor(() =>
    expect(document.documentElement.classList.contains("light")).toBe(true),
  );
});
