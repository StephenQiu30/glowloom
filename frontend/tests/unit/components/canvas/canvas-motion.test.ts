import { afterEach, expect, it, jest } from "@jest/globals";
import { batchResultStyle } from "@/components/canvas-editor/nodes/canvas-node-batch-frame";
import {
  CANVAS_SIDE_PANEL_MOTION_MS,
  useCanvasSidePanelStore,
} from "@/components/canvas-editor/store/use-canvas-side-panel-store";
import { restoreGlobals, stubGlobal } from "../../../test-mocks";

afterEach(() => {
  useCanvasSidePanelStore.setState(useCanvasSidePanelStore.getInitialState());
  restoreGlobals();
  jest.useRealTimers();
});

it("批量结果保留左下角主卡位置，大批次不会延长入场等待", () => {
  const size = { width: 200, height: 120 };
  const result = (index: number) => batchResultStyle(size, 8, index);
  expect(result(0)).toMatchObject({
    left: 0,
    top: -138,
    "--batch-delay": "0ms",
  });
  expect(result(3)).toMatchObject({ left: 654, top: -138 });
  expect(result(4)).toMatchObject({ left: 218, top: 0 });
  expect(result(6)).toMatchObject({ left: 654, top: 0 });
  expect(batchResultStyle(size, 100, 98)["--batch-delay"]).toBe(
    result(4)["--batch-delay"],
  );
});

it("侧栏收起后可立即重开，减少动态效果时关闭不等待动画", () => {
  jest.useFakeTimers();
  const panel = useCanvasSidePanelStore.getState;
  panel().openPanel();
  panel().closePanel();
  expect(panel().panelClosing).toBe(true);
  panel().openPanel();
  jest.advanceTimersByTime(CANVAS_SIDE_PANEL_MOTION_MS);
  expect(panel()).toMatchObject({
    panelOpen: true,
    panelMounted: true,
    panelClosing: false,
  });
  stubGlobal("matchMedia", () => ({ matches: true }));
  panel().closePanel();
  expect(panel()).toMatchObject({
    panelOpen: false,
    panelMounted: false,
    panelClosing: false,
  });
  expect(jest.getTimerCount()).toBe(0);
});
