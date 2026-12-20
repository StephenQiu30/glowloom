import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

jest.doMock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (select: (state: { theme: "dark" }) => unknown) =>
    select({ theme: "dark" }),
}));

const { CanvasNode } =
  require("@/components/canvas-editor/nodes/canvas-node.tsx") as typeof import("@/components/canvas-editor/nodes/canvas-node.tsx");
const { CanvasNodeType } =
  require("@/components/canvas-editor/types/canvas.ts") as typeof import("@/components/canvas-editor/types/canvas.ts");

afterEach(cleanup);
function props(): ComponentProps<typeof CanvasNode> {
  return {
    data: {
      id: "resize-node",
      type: CanvasNodeType.Text,
      title: "尺寸验收",
      position: { x: 0, y: 0 },
      width: 320,
      height: 200,
      metadata: { content: "正文" },
    },
    scale: 1,
    isSelected: true,
    isRelated: false,
    isFocusRelated: false,
    isConnectionTarget: false,
    isConnecting: false,
    showPanel: false,
    showImageInfo: false,
    onDragPointerDown: mockFn(),
    onDragMultiClick: mockFn(),
    onHoverStart: mockFn(),
    onHoverEnd: mockFn(),
    onConnectStart: mockFn(),
    onResizePointerDown: mockFn(),
    onResize: mockFn(),
    onContentChange: mockFn(),
    onTitleChange: mockFn(),
    onContextMenu: mockFn(),
  };
}
it("仅选中可编辑节点显示八个方向缩放手柄，只读与参考选择不提供修改入口", () => {
  const p = props();
  const view = render(<CanvasNode {...p} />);
  expect(screen.getAllByRole("button", { name: /调整节点大小/ })).toHaveLength(
    8,
  );
  view.rerender(<CanvasNode {...p} isSelected={false} />);
  expect(screen.queryByRole("button", { name: /调整节点大小/ })).toBeNull();
  view.rerender(<CanvasNode {...p} readOnly />);
  expect(screen.queryByRole("button", { name: /调整节点大小/ })).toBeNull();
  view.rerender(<CanvasNode {...p} referenceSelectionState="available" />);
  expect(screen.queryByRole("button", { name: /调整节点大小/ })).toBeNull();
});
it("方向键调整节点尺寸，Shift加速，不触发画布移动", () => {
  const p = props();
  const key = mockFn();
  render(
    <div onKeyDown={key}>
      <CanvasNode {...p} />
    </div>,
  );
  const handle = screen.getByRole("button", { name: "调整节点大小：右下角" });
  fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
  expect(p.onResize).toHaveBeenCalledTimes(1);
  expect(p.onResize).toHaveBeenCalledWith("resize-node", {
    x: 0,
    y: 0,
    width: 330,
    height: 200,
  });
  expect(key).not.toHaveBeenCalled();
});

it("八个缩放热区仅右下角有可见标记，缩放画布后仍保持屏幕命中尺寸", () => {
  const p = props();
  const view = render(<CanvasNode {...p} scale={2} />);
  const handles = screen.getAllByRole("button", { name: /调整节点大小/ });
  expect(handles.filter((handle) => handle.querySelector("svg"))).toHaveLength(
    1,
  );
  const corner = screen.getByRole("button", { name: "调整节点大小：右下角" });
  const edge = screen.getByRole("button", { name: "调整节点大小：右边" });
  expect(Number.parseFloat(corner.style.width) * 2).toBe(24);
  expect(Number.parseFloat(edge.style.width) * 2).toBe(10);
  expect(edge.style.height).toBe("auto");
  view.rerender(<CanvasNode {...p} scale={0.5} />);
  expect(Number.parseFloat(corner.style.width) * 0.5).toBe(24);
  expect(Number.parseFloat(edge.style.width) * 0.5).toBe(10);
});
it("排队、运行和结束都保留播放中的同一个视频元素", () => {
  const p = props();
  const data = {
    ...p.data,
    type: CanvasNodeType.Video,
    metadata: { content: "https://media.test/clip.mp4" },
  };
  const view = render(<CanvasNode {...p} data={data} />);
  const video = view.container.querySelector("video");
  expect(video).not.toBeNull();
  for (const status of ["排队中", "正在生成", null]) {
    view.rerender(
      <CanvasNode
        {...p}
        data={data}
        operationStatus={status ? () => status : null}
      />,
    );
    expect(view.container.querySelector("video")).toBe(video);
    if (status) expect(screen.getByText(status)).toBeTruthy();
    else expect(screen.queryByText("正在生成")).toBeNull();
  }
});
it("视频键盘缩放保持比例，文本缩小不低于最小尺寸", () => {
  const p = props();
  const view = render(
    <CanvasNode
      {...p}
      data={{
        ...p.data,
        type: CanvasNodeType.Video,
        width: 320,
        height: 180,
        metadata: {},
      }}
    />,
  );
  fireEvent.keyDown(
    screen.getByRole("button", { name: "调整节点大小：右下角" }),
    {
      key: "ArrowRight",
      shiftKey: true,
    },
  );
  expect(p.onResize).toHaveBeenLastCalledWith("resize-node", {
    x: 0,
    y: 0,
    width: 330,
    height: 185.625,
  });
  view.rerender(
    <CanvasNode {...p} data={{ ...p.data, width: 220, height: 160 }} />,
  );
  fireEvent.keyDown(
    screen.getByRole("button", { name: "调整节点大小：右下角" }),
    {
      key: "ArrowLeft",
    },
  );
  expect(p.onResize).toHaveBeenCalledTimes(1);
});

it("侧边只改对应维度，Enter复位保持对边，组合输入不改尺寸", () => {
  const p = props();
  render(<CanvasNode {...p} />);
  const handle = screen.getByRole("button", { name: "调整节点大小：左边" });
  fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
  expect(p.onResize).toHaveBeenLastCalledWith("resize-node", {
    x: 10,
    y: 0,
    width: 310,
    height: 200,
  });
  fireEvent.keyDown(handle, { key: "Enter", isComposing: true });
  expect(p.onResize).toHaveBeenCalledTimes(1);
});

it("文本操作、助手焦点和引用弹层保留生成器，普通外部焦点仍关闭", () => {
  const p = props();
  const close = mockFn();
  render(
    <>
      <CanvasNode
        {...p}
        showPanel
        renderPanel={() => <div>生成器</div>}
        onPanelClose={close}
      />
      <button data-canvas-text-action>背景菜单</button>
      <div data-rich-text-floating>
        <button>全屏正文操作</button>
      </div>
      <button data-canvas-conversation-trigger aria-expanded={false}>
        与 AI 对话
      </button>
      <div id="canvas-conversation-panel">
        <input aria-label="对话创作输入" />
      </div>
      <div data-canvas-mention-menu>
        <button>文本候选</button>
      </div>
      <button>画布外部操作</button>
    </>,
  );
  fireEvent.focusIn(screen.getByRole("button", { name: "背景菜单" }));
  fireEvent.focusIn(screen.getByRole("button", { name: "全屏正文操作" }));
  fireEvent.focusIn(screen.getByLabelText("对话创作输入"));
  fireEvent.focusIn(screen.getByRole("button", { name: "文本候选" }));
  fireEvent.focusIn(screen.getByRole("button", { name: "与 AI 对话" }));
  expect(close).not.toHaveBeenCalled();
  fireEvent.focusIn(screen.getByRole("button", { name: "画布外部操作" }));
  expect(close).toHaveBeenCalledWith("resize-node");
});

it("助手内的技能按钮点击后卸载仍保留生成器，下一次外部点击正常关闭", async () => {
  function Removable({ label }: { label: string }) {
    const [present, setPresent] = useState(true);
    return present ? (
      <button onClick={() => flushSync(() => setPresent(false))}>
        <span>{label}</span>
      </button>
    ) : null;
  }
  const close = mockFn();
  render(
    <>
      <CanvasNode
        {...props()}
        showPanel
        renderPanel={() => <div>生成器</div>}
        onPanelClose={close}
      />
      <div id="canvas-conversation-panel">
        <Removable label="移除技能" />
      </div>
      <Removable label="其他操作" />
    </>,
  );
  // Radix registers the outside pointer listener after the opening press.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const press = (target: HTMLElement) => {
    fireEvent(
      target,
      new MouseEvent("pointerdown", { button: 0, bubbles: true }),
    );
    fireEvent.click(target);
    expect(target.isConnected).toBe(false);
  };
  press(screen.getByText("移除技能"));
  expect(close).not.toHaveBeenCalled();
  press(screen.getByText("其他操作"));
  expect(close).toHaveBeenCalledWith("resize-node");
});
