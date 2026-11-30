import { afterEach, expect, it, vi } from "vitest";
import {
  cropDataUrl,
  resolveUpscaleSize,
  splitDataUrl,
  upscaleDataUrl,
} from "@/components/canvas-editor/lib/canvas-image-data.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("本地像素调整保持图片比例", () => {
  expect(resolveUpscaleSize(800, 400, 2048)).toEqual({
    width: 2048,
    height: 1024,
  });
});

it("无法解码的图片明确失败", async () => {
  vi.stubGlobal(
    "Image",
    class {
      onerror?: () => void;
      set src(_source: string) {
        this.onerror?.();
      }
    },
  );
  await expect(cropDataUrl("broken")).rejects.toThrow("图片无法解码");
});

it("缺少 Canvas 2D 时各入口拒绝输出", async () => {
  vi.stubGlobal(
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
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await expect(cropDataUrl("fixture")).rejects.toThrow("浏览器无法处理图片");
  await expect(
    splitDataUrl("fixture", { columns: 2, rows: 1 }),
  ).rejects.toThrow("浏览器无法处理图片");
  await expect(
    upscaleDataUrl("fixture", { targetLongEdge: 2048, algorithm: "high" }),
  ).rejects.toThrow("浏览器无法处理图片");
});
