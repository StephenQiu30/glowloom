import { render, screen, fireEvent } from "@testing-library/react";
import { CanvasMediaContext } from "@/components/canvas-editor/lib/canvas-media-context";
import { CanvasNodeContextMenu } from "@/components/canvas-editor/controls/canvas-context-menu.tsx";

import { describe, it, expect } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

function props() {
  return {
    menu: { type: "node" as const, nodeId: "a", x: 20, y: 30 },
    canCaptureVideoFrame: false,
    canUndo: true,
    canRedo: false,
    onClose: mockFn(),
    onCopy: mockFn(),
    onPaste: mockFn(),
    onUndo: mockFn(),
    onRedo: mockFn(),
    onCreate: mockFn(),
    onCaptureVideoFrame: mockFn(),
    onDuplicate: mockFn(),
    onDelete: mockFn(),
  };
}
describe("canvas context actions", () => {
  it("copies without invoking duplicate and exposes history availability", () => {
    const p = props();
    render(<CanvasNodeContextMenu {...p} />);
    expect(screen.getByRole("menuitem", { name: /^复制副本/ })).toBeTruthy();
    expect(
      screen
        .getByRole("menuitem", { name: /^重做/ })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("menuitem", { name: /^复制\s*⌘C/ }));
    expect(p.onCopy).toHaveBeenCalledTimes(1);
    expect(p.onDuplicate).not.toHaveBeenCalled();
  });
  it("offers creation and paste on the blank canvas without node actions", () => {
    const p = props();
    render(
      <CanvasNodeContextMenu {...p} menu={{ type: "canvas", x: 40, y: 50 }} />,
    );
    expect(screen.getByRole("menuitem", { name: "新建节点" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^删除/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /^粘贴/ }));
    expect(p.onPaste).toHaveBeenCalledTimes(1);
  });
  it("blocks mutations while frozen and leaves readable copy available", () => {
    const p = props();
    render(<CanvasNodeContextMenu {...p} frozen />);
    for (const name of [/^复制副本/, /^粘贴/, /^撤销/, /^删除/]) {
      const item = screen.getByRole("menuitem", { name });
      expect(item.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(item);
    }
    expect(p.onDuplicate).not.toHaveBeenCalled();
    expect(p.onDelete).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("menuitem", { name: /^复制\s*⌘C/ })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });
  it("only exposes preview actions to a viewer or archived team", () => {
    const p = props();
    render(
      <CanvasMediaContext.Provider
        value={{
          canvasId: "canvas",
          bindingRevision: "1",
          scopeId: "team",
          previewOnly: true,
        }}
      >
        <CanvasNodeContextMenu
          {...p}
          frozen
          canDownload
          onDownload={mockFn()}
          onTransfer={mockFn()}
          onViewReferences={mockFn()}
        />
      </CanvasMediaContext.Provider>,
    );
    for (const name of [/^复制\s*⌘C/, /^下载/, /^保存到其他画布/]) {
      expect(screen.queryByRole("menuitem", { name })).toBeNull();
    }
    expect(screen.getByRole("menuitem", { name: "查看引用节点" })).toBeTruthy();
  });
  it("keeps file downloads available in read-only mode only for a downloadable selection", () => {
    const p = props();
    const download = mockFn();
    const menu = render(
      <CanvasNodeContextMenu
        {...p}
        frozen
        canDownload={false}
        onDownload={download}
      />,
    );
    const item = screen.getByRole("menuitem", { name: "下载" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(download).not.toHaveBeenCalled();

    menu.rerender(
      <CanvasNodeContextMenu {...p} frozen canDownload onDownload={download} />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "下载" }));
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("opens the current node’s referencing assets from a read-only canvas", () => {
    const p = props();
    const view = mockFn();
    render(<CanvasNodeContextMenu {...p} frozen onViewReferences={view} />);
    fireEvent.click(screen.getByRole("menuitem", { name: "查看引用节点" }));
    expect(view).toHaveBeenCalledWith(p.menu.nodeId);
    expect(p.onCopy).not.toHaveBeenCalled();
  });
});
