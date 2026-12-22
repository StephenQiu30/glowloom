import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, jest } from "@jest/globals";
import { TooltipProvider } from "@/components/ui/tooltip";
import { registerBuiltinNodes } from "@/components/canvas-editor/nodes/builtin-nodes";
import { CanvasToolbar } from "@/components/canvas-editor/controls/canvas-toolbar";
import { connectionDefinitions } from "@/components/canvas-editor/controls/canvas-creation-catalog";
import { mockFn } from "../../../../test-mocks";

beforeAll(registerBuiltinNodes);
afterEach(cleanup);

function toolbar({ compact = false, canEdit = true, selection = false } = {}) {
  const onCreateNode = jest.fn();
  const onLayout = jest.fn();
  render(
    <TooltipProvider>
      <div className="canvas-editor-host">
        <div tabIndex={-1} data-canvas-viewport data-testid="viewport" />
        <CanvasToolbar
          selectedCount={selection ? 2 : 0}
          canvasTool="select"
          canUndo={false}
          canRedo={false}
          backgroundMode="dots"
          showImageInfo={false}
          canEdit={canEdit}
          compactCreation={compact}
          layoutScope={selection ? "selection" : "canvas"}
          onLayout={onLayout}
          onCreateNode={onCreateNode}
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
      </div>
    </TooltipProvider>,
  );
  return { onCreateNode, onLayout };
}

const dock = () => within(screen.getByRole("group", { name: "画布工具栏" }));
const button = (name: string) => dock().getByRole("button", { name });

it.each([false, true])(
  "注册表统一创建顺序，紧凑模式 %s 不改变入口或重复维护列表",
  async (compact) => {
    const { onCreateNode } = toolbar({ compact });
    if (compact)
      fireEvent.click(screen.getByRole("button", { name: "添加节点" }));
    expect(
      dock()
        .getAllByRole("button")
        .map((n) => n.getAttribute("aria-label")),
    ).toEqual([
      "添加文本节点",
      "添加图片节点",
      "添加视频节点",
      "添加音频节点",
      "添加时间线节点",
      "主体",
      "3D",
      "更多",
      "自动整理",
      "从素材库添加",
      "本地上传",
    ]);
    expect(connectionDefinitions.map((n) => n.type)).toEqual([
      "text",
      "image",
      "video",
      "audio",
      "timeline",
      "subject",
      "director",
      "layer_editor",
    ]);
    fireEvent.click(button("更多"));
    const menu = within(await screen.findByRole("menu", { name: "更多" }));
    expect(menu.getAllByRole("menuitem").map((n) => n.textContent)).toEqual([
      "相机",
      "配色",
      "风格",
      "运镜",
      "图层编辑",
      "便签",
      "组",
    ]);
    fireEvent.click(menu.getByRole("menuitem", { name: "配色" }));
    expect(onCreateNode).toHaveBeenCalledWith("cinema_studio:palette");
    expect(onCreateNode).toHaveBeenCalledTimes(1);
  },
);

it("整理选区后焦点回到画布，可直接撤销，取消菜单时则留在触发按钮", async () => {
  const { onLayout } = toolbar({ selection: true });
  const trigger = button("自动整理");
  const open = () => fireEvent.keyDown(trigger, { key: "Enter" });
  open();
  const menu = await screen.findByRole("menu", { name: "自动整理" });
  expect(within(menu).getByText("整理选中节点")).toBeTruthy();
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((n) => n.textContent),
  ).toEqual(["智能布局", "宫格布局"]);
  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(onLayout).not.toHaveBeenCalled();
  open();
  fireEvent.click(await screen.findByRole("menuitem", { name: "智能布局" }));
  expect(onLayout).toHaveBeenCalledWith("smart");
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByTestId("viewport")),
  );
});

it("只读画布不允许创建、导入或整理", () => {
  toolbar({ canEdit: false });
  expect(
    dock()
      .getAllByRole("button")
      .every((b) => b.hasAttribute("disabled")),
  ).toBe(true);
});

it.each([false, true])(
  "新建后已按住卡片时，关闭菜单不能再夺回焦点，紧凑模式 %s",
  async (compact) => {
    const { onCreateNode } = toolbar({ compact });
    if (compact)
      fireEvent.click(screen.getByRole("button", { name: "添加节点" }));
    fireEvent.click(button("3D"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /导演台/ }));
    expect(onCreateNode).toHaveBeenCalledWith("director");
    const viewport = screen.getByTestId("viewport");
    viewport.focus();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.activeElement).toBe(viewport);
  },
);
