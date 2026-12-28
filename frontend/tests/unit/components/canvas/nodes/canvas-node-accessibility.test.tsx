import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../../../test-mocks";

jest.doMock("@/components/canvas/runtime/store/use-theme-store", () => ({
  useThemeStore: (select: (state: { theme: "dark" }) => unknown) =>
    select({ theme: "dark" }),
}));

const { CanvasNode } =
  require("@/components/canvas-editor/nodes/canvas-node.tsx") as typeof import("@/components/canvas-editor/nodes/canvas-node.tsx");
const { canvasNodeAccessibility } =
  require("@/components/canvas-editor/lib/canvas-node-accessibility.ts") as typeof import("@/components/canvas-editor/lib/canvas-node-accessibility.ts");

afterEach(cleanup);
const node: CanvasNodeData = {
  id: "accessible-node",
  title: "可读文本",
  type: "text",
  position: { x: 0, y: 0 },
  width: 320,
  height: 200,
  metadata: { content: "秘密正文" },
};
function props(): ComponentProps<typeof CanvasNode> {
  return {
    data: node,
    scale: 1,
    isSelected: false,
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
it("exposes an associated node summary and updates selection/read-only semantics without geometry changes", () => {
  const p = props(),
    view = render(<CanvasNode {...p} />);
  const group = screen.getByRole("group", { name: "文本节点：可读文本" });
  const description = () =>
    document.getElementById(group.getAttribute("aria-describedby")!)!
      .textContent;
  expect(description()).toContain("未选中。 可编辑。 无媒体资源。");
  expect(description()).toContain("Enter");
  expect(description()).not.toContain("秘密正文");
  const geometry = group.getAttribute("style");
  view.rerender(<CanvasNode {...p} isSelected readOnly />);
  expect(description()).toContain("已选中。 只读。");
  expect(description()).not.toContain("Enter");
  expect(screen.queryByRole("button", { name: "编辑文本节点内容" })).toBeNull();
  expect(group.getAttribute("style")).toBe(geometry);
});
it.each(["text", "image", "video", "audio"] as const)(
  "keeps %s content frameless and applies a single selection indicator",
  (type) => {
    const p = {
      ...props(),
      data: { ...node, type, metadata: {} },
      displayName: "节点 · 2",
    };
    const view = render(<CanvasNode {...p} />);
    const body = () => view.container.querySelector("[data-node-frame]")!;
    expect(body().classList.contains("border-0")).toBe(true);
    expect(body().hasAttribute("data-selection-frame")).toBe(false);
    expect(screen.getByRole("button", { name: "节点 · 2" })).toBeTruthy();
    view.rerender(<CanvasNode {...p} isSelected headingObscured />);
    expect(body().hasAttribute("data-selection-frame")).toBe(true);
    expect(
      view.container
        .querySelector(".canvas-node-heading")
        ?.hasAttribute("data-obscured"),
    ).toBe(true);
    view.rerender(<CanvasNode {...p} isSelected isConnectionTarget />);
    expect(body().hasAttribute("data-selection-frame")).toBe(false);
    expect(body().hasAttribute("data-connection-target")).toBe(true);
  },
);
it("keeps the editable hint at the top left after resize and opens the visible name without renaming the stored node", () => {
  const p = props();
  const data = {
    ...node,
    title: "文本内容",
    metadata: {},
    width: 498,
    height: 363,
  };
  const view = render(<CanvasNode {...p} data={data} displayName="文本 1" />);
  const hint = screen.getByLabelText("空文本节点");
  expect(hint.textContent).toBe("双击编辑文本");
  expect(hint.querySelector("svg")).toBeNull();
  expect(hint.classList.contains("justify-start")).toBe(true);
  expect(hint.classList.contains("items-start")).toBe(true);
  const title = screen.getByRole("button", { name: "文本 1" });
  expect(hint.closest("[data-node-frame]")?.contains(title)).toBe(false);
  fireEvent.doubleClick(title);
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "节点名称",
  });
  expect(input.value).toBe("文本 1");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(p.onTitleChange).not.toHaveBeenCalled();
  view.rerender(
    <CanvasNode {...p} data={data} displayName="文本 1" readOnly />,
  );
  expect(screen.getByLabelText("空文本节点").textContent).toBe("暂无文本");
});

it("offers the compact editor without opening a modal automatically during resize", async () => {
  const open = mockFn();
  render(
    <CanvasNode
      {...props()}
      isSelected
      showPanel
      compactPanel
      onPanelOpen={open}
      renderPanel={() => <div>生成面板</div>}
    />,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  expect(open).toHaveBeenCalledWith(node.id);
  expect((await screen.findByRole("dialog")).textContent).toContain("生成面板");
});

it("preserves the in-progress title during remote updates and shows the saved title on cancel", () => {
  const p = props();
  const view = render(<CanvasNode {...p} />);
  fireEvent.keyDown(screen.getByRole("button", { name: "可读文本" }), {
    key: "F2",
  });
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "节点名称",
  });
  fireEvent.change(input, { target: { value: "本地输入" } });
  view.rerender(<CanvasNode {...p} data={{ ...node, width: 340 }} />);
  expect(input.value).toBe("本地输入");
  view.rerender(<CanvasNode {...p} data={{ ...node, title: "同步标题" }} />);
  expect(input.value).toBe("本地输入");
  expect(p.onTitleChange).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(p.onTitleChange).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "同步标题" })).toBeTruthy();
});

it.each(["Enter", "blur"])(
  "commits a title once on %s with the original write baseline",
  (action) => {
    const p = props();
    const base = { epoch: "edit", commitSeq: "1" };
    const view = render(<CanvasNode {...p} getWriteBase={() => base} />);
    fireEvent.doubleClick(screen.getByRole("button", { name: "可读文本" }));
    const input = screen.getByRole("textbox", { name: "节点名称" });
    fireEvent.change(input, { target: { value: " 标题草稿 " } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(p.onTitleChange).not.toHaveBeenCalled();
    view.rerender(
      <CanvasNode {...p} getWriteBase={() => ({ ...base, commitSeq: "2" })} />,
    );
    if (action === "Enter") fireEvent.keyDown(input, { key: "Enter" });
    else fireEvent.blur(input);
    expect(p.onTitleChange).toHaveBeenCalledTimes(1);
    expect(p.onTitleChange).toHaveBeenCalledWith(node.id, "标题草稿", base);
  },
);

it("counts known candidate resource states but never treats a fixed source or URL as ready", () => {
  const selection = { selected: false, readOnly: false };
  const image = {
    ...node,
    type: "image",
    metadata: {
      images: [
        {
          id: "a",
          status: "success",
          content: "",
          naturalWidth: 1,
          naturalHeight: 1,
        },
        {
          id: "b",
          status: "loading",
          content: "",
          naturalWidth: 1,
          naturalHeight: 1,
        },
        {
          id: "c",
          status: "error",
          content: "",
          naturalWidth: 1,
          naturalHeight: 1,
        },
      ],
    },
  } as CanvasNodeData;
  expect(canvasNodeAccessibility(image, selection).description).toContain(
    "1 项就绪，1 项处理中，1 项失败",
  );
  expect(
    canvasNodeAccessibility(
      {
        ...node,
        type: "image",
        metadata: { content: "https://private.test/preview" },
      },
      selection,
    ).description,
  ).toContain("0 项就绪");
  expect(
    canvasNodeAccessibility(
      {
        ...node,
        type: "image",
        serviceData: { media_ref: { asset_id: "asset" } },
      },
      selection,
    ).description,
  ).toContain("1 项状态未核验");
  expect(
    canvasNodeAccessibility(
      {
        ...node,
        type: "subject",
        serviceData: {
          config: { subject: { version: 1, subject_id: "s", version_id: "v" } },
        },
      },
      selection,
    ).description,
  ).toContain("已固定主体版本；媒体状态未核验");
});
it("keeps reference selection keyboard-accessible and isolates the card editor", () => {
  const p = props();
  const select = mockFn();
  const view = render(
    <CanvasNode
      {...p}
      referenceSelectionState="available"
      onSelectReference={select}
    />,
  );
  const group = screen.getByRole("group", { name: "文本节点：可读文本" });
  expect(group.tabIndex).toBe(0);
  expect(group.querySelector("[inert]")).not.toBeNull();
  fireEvent.keyDown(group, { key: "Enter" });
  fireEvent.keyDown(group, { key: " " });
  fireEvent.keyDown(group, { key: " ", repeat: true });
  expect(select).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenCalledWith(node.id);
  view.rerender(
    <CanvasNode
      {...p}
      referenceSelectionState="disabled"
      onSelectReference={select}
    />,
  );
  expect(group.tabIndex).toBe(-1);
  fireEvent.keyDown(group, { key: "Enter" });
  expect(select).toHaveBeenCalledTimes(2);
  view.rerender(<CanvasNode {...p} />);
  expect(group.querySelector("[inert]")).toBeNull();
});

it("describes reference selection availability and only meaningful editing hints", () => {
  expect(
    canvasNodeAccessibility(node, {
      selected: true,
      readOnly: false,
      editing: true,
    }).description,
  ).toContain("正在编辑");
  expect(
    canvasNodeAccessibility(
      { ...node, type: "director", title: "导演台 1" },
      { selected: false, readOnly: false },
    ).label,
  ).toBe("导演台节点：导演台 1");
  const unavailable = canvasNodeAccessibility(node, {
    selected: false,
    readOnly: false,
    reference: "disabled",
  });
  expect(unavailable.description).toContain("不可选择为引用");
  expect(unavailable.description).not.toContain("Enter");
  expect(
    canvasNodeAccessibility(
      { ...node, type: "unknown", title: "  " },
      { selected: false, readOnly: true },
    ).label,
  ).toBe("其他节点：未命名节点");
});

it("activates visible connection handles with a keyboard click and keeps hidden ports out of tab order", () => {
  const p = props();
  const view = render(<CanvasNode {...p} isSelected />);
  fireEvent.click(screen.getByRole("button", { name: "连接输出节点" }), {
    detail: 0,
  });
  expect(p.onConnectStart).toHaveBeenCalledTimes(1);
  expect(mockedFunction(p.onConnectStart).mock.calls[0].slice(1)).toEqual([
    node.id,
    "source",
  ]);
  view.rerender(<CanvasNode {...p} />);
  expect(screen.getByRole("button", { name: "连接输出节点" }).tabIndex).toBe(
    -1,
  );
});

it("names typed stacks separately from legacy collapsed groups", () => {
  const group = {
    ...node,
    type: "group",
    title: "容器",
    serviceData: {
      config: {
        container: {
          version: 1,
          kind: "stack" as const,
          background: "none" as const,
        },
      },
    },
  };
  expect(
    canvasNodeAccessibility(group, { selected: false, readOnly: false }).label,
  ).toBe("堆叠节点：容器");
  expect(
    canvasNodeAccessibility(
      { ...group, serviceData: { config: { collapsed: true } } },
      { selected: false, readOnly: false },
    ).label,
  ).toBe("组节点：容器");
});

it("keeps a world-space hover field around each port rather than a fixed square hit box", () => {
  const view = render(<CanvasNode {...props()} scale={0.71} />);
  const button = screen.getByRole("button", { name: "连接输出节点" });
  const field = button.parentElement!;
  expect(field.style.width).toBe("60px");
  expect(field.style.height).toBe("120px");
  expect(button.style.width).toBe("20px");
  view.unmount();
});

it("keeps selected ports usable while the composer opens and yields focus to a connection gesture", async () => {
  const p = props();
  const view = render(
    <CanvasNode
      {...p}
      isSelected
      showPanel
      renderPanel={() => <input aria-label="提示词" />}
    />,
  );
  const button = screen.getByRole("button", { name: "连接输出节点" });
  const group = screen.getByRole("group", { name: "文本节点：可读文本" });
  expect(button.tabIndex).toBe(0);
  fireEvent.mouseLeave(group);
  expect(button.parentElement?.dataset.visible).toBe("true");
  fireEvent.pointerDown(button, { button: 0 });
  expect(p.onConnectStart).toHaveBeenCalledTimes(1);
  const focus = jest.spyOn(group, "focus");
  view.rerender(
    <CanvasNode
      {...p}
      isSelected
      isConnecting
      renderPanel={() => <input aria-label="提示词" />}
    />,
  );
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "提示词" })).toBeNull(),
  );
  expect(focus).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "连接输出节点" })).toBe(button);
});

it("follows new paragraphs in the same preview without selecting the node or moving the composer", () => {
  const p = props();
  const draw = (content: string, id = node.id, readOnly = false) => (
    <>
      <input aria-label="创作要求" />
      <CanvasNode
        {...p}
        data={{ ...node, id, metadata: { content } }}
        readOnly={readOnly}
      />
    </>
  );
  const view = render(draw("开场"));
  const preview = view.container.querySelector<HTMLElement>(
    "[data-canvas-wheel-scroll]",
  )!;
  Object.defineProperties(preview, {
    clientHeight: { value: 100 },
    scrollHeight: { get: () => preview.querySelectorAll("p").length * 80 },
  });
  const composer = screen.getByLabelText("创作要求");
  composer.focus();
  const next = "开场\n\n门外的声音";
  view.rerender(draw(next));
  expect(preview.scrollTop).toBeGreaterThan(0);
  expect(document.activeElement).toBe(composer);
  expect(p.onContentChange).not.toHaveBeenCalled();

  // A reader looking back through earlier paragraphs owns the scroll position.
  fireEvent.scroll(preview, { target: { scrollTop: 18 } });
  const end = next + "\n\n脚印";
  view.rerender(draw(end));
  expect(preview.scrollTop).toBe(18);
  fireEvent.scroll(preview, {
    target: { scrollTop: preview.scrollHeight - preview.clientHeight },
  });
  const before = preview.scrollTop;
  view.rerender(draw(end + "\n\n来信"));
  expect(preview.scrollTop).toBeGreaterThan(before);

  preview.scrollTop = 0;
  view.rerender(draw("另一篇文稿"));
  expect(preview.scrollTop).toBe(0);
  view.rerender(draw("另一篇文稿\n\n后文", "other"));
  expect(preview.scrollTop).toBe(0);
  view.rerender(draw("另一篇文稿\n\n后文\n\n余音", "other", true));
  expect(preview.scrollTop).toBe(0);
});
