import {
  cropCanvasImage,
  resolveUpscaleSize,
  splitCanvasImage,
  upscaleCanvasImage,
} from "@/components/canvas-editor/lib/canvas-image-data.ts";

import { afterEach, expect, it, jest } from "@jest/globals";

import { restoreGlobals, stubGlobal } from "../../../test-mocks";

const wholeImage = { x: 0, y: 0, width: 1, height: 1 };

afterEach(() => {
  restoreGlobals();
  jest.restoreAllMocks();
});

it("本地像素调整保持图片比例", () => {
  expect(resolveUpscaleSize(800, 400, 2048)).toEqual({
    width: 2048,
    height: 1024,
  });
});

it("无法解码的图片明确失败", async () => {
  stubGlobal(
    "Image",
    class {
      onerror?: () => void;
      set src(_source: string) {
        this.onerror?.();
      }
    },
  );
  await expect(cropCanvasImage("broken", wholeImage)).rejects.toThrow(
    "图片无法解码",
  );
});

it("缺少 Canvas 2D 时各入口拒绝输出", async () => {
  stubGlobal(
    "Image",
    class {
      width = 800;
      height = 400;
      onload?: () => void;
      set src(_source: string) {
        this.onload?.();
      }
    },
  );
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await expect(cropCanvasImage("fixture", wholeImage)).rejects.toThrow(
    "浏览器无法处理图片",
  );
  await expect(
    splitCanvasImage("fixture", { columns: 2, rows: 1 }),
  ).rejects.toThrow("浏览器无法处理图片");
  await expect(
    upscaleCanvasImage("fixture", { targetLongEdge: 2048, algorithm: "high" }),
  ).rejects.toThrow("浏览器无法处理图片");
});
