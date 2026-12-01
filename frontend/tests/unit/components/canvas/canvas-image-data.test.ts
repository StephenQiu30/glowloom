import {
  cropCanvasImage,
  decodeCanvasImage,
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
  await expect(decodeCanvasImage("broken")).rejects.toThrow("图片无法解码");
});

it("缺少 Canvas 2D 时各入口拒绝输出", () => {
  const image = new Image(800, 400);
  jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  expect(() => cropCanvasImage(image, wholeImage)).toThrow(
    "浏览器无法处理图片",
  );
  expect(() => splitCanvasImage(image, { columns: 2, rows: 1 })).toThrow(
    "浏览器无法处理图片",
  );
  expect(() =>
    upscaleCanvasImage(image, { targetLongEdge: 2048, algorithm: "high" }),
  ).toThrow("浏览器无法处理图片");
});
