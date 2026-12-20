import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../../test-mocks";

const preview = (() => mockFn())();

jest.doMock("@/components/canvas/lib/canvas-file-preview", () => ({
  readCanvasFilePreviewGrant: preview,
}));

jest.doMock(
  "@/components/canvas/runtime/components/feedback/error-notification",
  () => ({ notifyError: mockFn() }),
);

const { useCanvasFilePreviews } =
  require("@/components/canvas/hooks/use-canvas-file-previews") as typeof import("@/components/canvas/hooks/use-canvas-file-previews");
const { retainCanvasMediaPreviews } =
  require("@/components/canvas-editor/lib/canvas-media-continuity") as typeof import("@/components/canvas-editor/lib/canvas-media-continuity");

afterEach(() => {
  cleanup();
  resetTestMocks();
});
const node = () =>
  ({
    id: "result",
    type: "video",
    title: "成片",
    metadata: { status: "idle", content: "" },
    documentData: {
      fileReferences: [
        {
          referenceKey: "asset",
          fileId: "asset",
          version: "1",
          purpose: "CONTENT",
        },
      ],
    },
  }) as CanvasNodeData;
function Harness() {
  const [nodes, setNodes] = useState([node()]);
  useCanvasFilePreviews(nodes, true, setNodes, {
    projectId: "project",
    canvasId: "canvas",
    bindingRevision: 1,
  });
  return (
    <>
      <p>{nodes[0].metadata?.status}</p>
      <output>{nodes[0].metadata?.content}</output>
      <button onClick={() => setNodes([node()])}>重新投影</button>
    </>
  );
}
it("marks an authorized restored preview ready and preserves that status after graph reprojection", async () => {
  preview.mockResolvedValue({
    url: "https://media.example/confirmed.mp4",
    expiresAt: Date.now() + 60000,
  });
  render(<Harness />);
  await screen.findByText("success");
  expect(screen.queryByText("idle")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新投影" }));
  await screen.findByText("success");
  expect(preview).toHaveBeenCalledTimes(1);
  expect(screen.getByText("https://media.example/confirmed.mp4")).toBeTruthy();
});
it("首次同步其他节点时保持已解码卡片，远端业务变化必须采用新对象", async () => {
  preview.mockResolvedValue({
    url: "/confirmed.mp4",
    expiresAt: Date.now() + 60000,
  });
  const source = node();
  const { result } = renderHook(() => {
    const [nodes, setNodes] = useState([source]);
    useCanvasFilePreviews(nodes, true, setNodes, {
      projectId: "project",
      canvasId: "canvas",
      bindingRevision: 1,
    });
    return nodes;
  });
  await waitFor(() =>
    expect(result.current[0].metadata?.content).toBe("/confirmed.mp4"),
  );
  expect(retainCanvasMediaPreviews(result.current, [source])[0]).toBe(
    result.current[0],
  );
  const changed = retainCanvasMediaPreviews(result.current, [
    { ...source, title: "远端标题" },
  ])[0];
  expect(changed).not.toBe(result.current[0]);
  expect(changed.title).toBe("远端标题");
});
it("does not claim readiness when the authorization preview failed", async () => {
  preview.mockRejectedValue(new Error("unavailable"));
  render(<Harness />);
  await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
  expect(screen.getByText("idle")).toBeTruthy();
  expect(screen.queryByText("success")).toBeNull();
});
it("网络恢复期间不会被旧计时器重复申请同一授权", async () => {
  jest.useFakeTimers();
  try {
    preview
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementation(() => new Promise(() => {}));
    render(<Harness />);
    await act(() => jest.advanceTimersByTimeAsync(0));
    fireEvent(window, new Event("online"));
    expect(preview).toHaveBeenCalledTimes(2);
    await act(() => jest.advanceTimersByTimeAsync(11000));
    fireEvent(window, new Event("online"));
    expect(preview).toHaveBeenCalledTimes(2);
  } finally {
    jest.useRealTimers();
  }
});
it("重新打开画布按固定版本恢复整组图片且不重复获取", async () => {
  preview.mockImplementation(async (ref: { fileId: string }) => ({
    url: "/media/" + ref.fileId,
    expiresAt: Date.now() + 60000,
  }));
  function Gallery() {
    const [items, setItems] = useState([
      {
        ...node(),
        type: "image",
        documentData: {
          ...node().documentData!,
          fileReferences: ["a", "b"].map((id) => ({
            referenceKey: id,
            fileId: id,
            version: "1",
            purpose: "CONTENT",
          })),
        },
      },
    ] as CanvasNodeData[]);
    useCanvasFilePreviews(items, true, setItems, {
      projectId: "project",
      canvasId: "canvas",
      bindingRevision: 1,
    });
    return (
      <output>
        {items[0].metadata?.images?.map((x) => x.content).join(",")}
      </output>
    );
  }
  render(<Gallery />);
  await screen.findByText("/media/a,/media/b");
  expect(preview).toHaveBeenCalledTimes(2);
});

it("首次读取 503 后联网恢复只补取同一素材", async () => {
  preview
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockResolvedValueOnce({
      url: "https://media.example/restored.mp4",
      expiresAt: Date.now() + 60000,
    });
  render(<Harness />);
  await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
  fireEvent(window, new Event("online"));
  expect(
    await screen.findByText("https://media.example/restored.mp4"),
  ).toBeTruthy();
  expect(preview).toHaveBeenCalledTimes(2);
});

it("删除节点取消授权请求，撤销后重新申请，离页再次取消", () => {
  const signals: AbortSignal[] = [];
  preview.mockImplementation(
    (_ref: unknown, _context: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise(() => {});
    },
  );
  function Canvas({ visible }: { visible: boolean }) {
    useCanvasFilePreviews(visible ? [node()] : [], true, () => {});
    return null;
  }
  const view = render(<Canvas visible />);
  view.rerender(<Canvas visible={false} />);
  expect(signals[0]?.aborted).toBe(true);
  view.rerender(<Canvas visible />);
  expect(signals[1]?.aborted).toBe(false);
  view.unmount();
  expect(signals[1]?.aborted).toBe(true);
});

it("迅速移出又进入视口时，迟到的旧响应不会覆盖新授权或取消新请求", async () => {
  const signals: AbortSignal[] = [];
  const finish: ((value: { url: string; expiresAt: number }) => void)[] = [];
  preview.mockImplementation(
    (_ref: unknown, _context: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise((resolve) => finish.push(resolve));
    },
  );
  function Viewport({ visible }: { visible: boolean }) {
    const [rows, setRows] = useState([node()]);
    useCanvasFilePreviews(visible ? rows : [], true, setRows);
    return <div>{rows[0].metadata?.content || "空"}</div>;
  }
  const view = render(<Viewport visible />);
  view.rerender(<Viewport visible={false} />);
  view.rerender(<Viewport visible />);
  const grant = (path: string) => ({
    url: "https://media.example/" + path,
    expiresAt: Date.now() + 60000,
  });
  await act(async () => finish[0](grant("stale")));
  expect(screen.getByText("空")).toBeTruthy();
  view.rerender(<Viewport visible={false} />);
  expect(signals[1].aborted).toBe(true);
  view.rerender(<Viewport visible />);
  await act(async () => finish[2](grant("fresh")));
  await screen.findByText("https://media.example/fresh");
  await act(async () => finish[1](grant("late")));
  expect(screen.getByText("https://media.example/fresh")).toBeTruthy();
  expect(preview).toHaveBeenCalledTimes(3);
});
