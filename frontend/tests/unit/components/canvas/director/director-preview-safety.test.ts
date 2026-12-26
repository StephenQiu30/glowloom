import { DirectorScene } from "@/components/canvas/director/director-scene";
import type { DirectorVideoOptions } from "@/components/canvas-editor/director/director-video-output.ts";

import { expect, it, jest } from "@jest/globals";
import * as THREE from "three";

it("rejects still and video output while a temporary animation preview is active", async () => {
  const engine = Object.create(DirectorScene.prototype) as DirectorScene;
  engine.setPreviewObject("actor-being-previewed");
  await expect(engine.capture()).rejects.toThrow("请先结束动作预览");
  await expect(
    engine.exportVideo(
      {} as DirectorVideoOptions,
      new AbortController().signal,
      () => {},
    ),
  ).rejects.toThrow("请先结束动作预览");
  engine.setPreviewObject(null);
  await expect(engine.capture()).rejects.toThrow("机位尚未就绪");
});

it.each([false, true])(
  "离屏拍摄沿用取景器曝光，读帧结束后释放资源并恢复现场（读帧失败 %s）",
  (fail) => {
    const engine = Object.create(DirectorScene.prototype) as DirectorScene;
    const camera = new THREE.PerspectiveCamera(45, 1.5);
    const original = new THREE.WebGLRenderTarget(1, 1);
    const scene = new THREE.Scene();
    const helpers = new THREE.Group();
    const gizmo = new THREE.Group();
    const pixelData = new Uint8ClampedArray(8);
    const canvas = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({
        createImageData: () => ({ data: pixelData }),
        putImageData: jest.fn(),
      } as unknown as CanvasRenderingContext2D);
    const buffers: THREE.WebGLRenderTarget[] = [];
    const disposed = new Set<THREE.WebGLRenderTarget>();
    const passes: THREE.RawShaderMaterial[] = [];
    const renderer = {
      extensions: { has: () => true },
      getContext: () => ({ isContextLost: () => false }),
      getRenderTarget: () => original,
      getViewport: () => new THREE.Vector4(0, 0, 300, 200),
      getScissor: () => new THREE.Vector4(),
      getScissorTest: () => true,
      setViewport: jest.fn(),
      setScissor: jest.fn(),
      setScissorTest: jest.fn(),
      setRenderTarget: jest.fn((target: THREE.WebGLRenderTarget) => {
        if (target === original) return;
        buffers.push(target);
        target.addEventListener("dispose", () => disposed.add(target));
      }),
      outputColorSpace: THREE.SRGBColorSpace,
      toneMapping: THREE.ACESFilmicToneMapping,
      toneMappingExposure: 1.35,
      clear: jest.fn(),
      render: (object: THREE.Object3D) => {
        if (object !== scene)
          passes.push(
            (object as THREE.Mesh).material as THREE.RawShaderMaterial,
          );
      },
      readRenderTargetPixels: (
        target: THREE.WebGLRenderTarget,
        _x: number,
        _y: number,
        _w: number,
        _h: number,
        bytes: Uint8Array,
      ) => {
        expect(target).toBe(buffers[1]);
        if (fail) throw new Error("读帧失败");
        bytes.set([1, 2, 3, 4, 5, 6, 7, 8]);
      },
    };
    Object.assign(engine, {
      model: {},
      renderer,
      scene,
      cameras: new Map([["主机位", camera]]),
      helpers,
      gizmo: { getHelper: () => gizmo },
    });
    try {
      const render = () => engine.renderOutputFrame("主机位", 1, 2, true);
      if (fail) expect(render).toThrow("读帧失败");
      else {
        expect(render().height).toBe(2);
        expect([...pixelData]).toEqual([5, 6, 7, 8, 1, 2, 3, 4]);
      }
      expect(passes).toHaveLength(1);
      expect(passes[0].uniforms.toneMappingExposure.value).toBe(1.35);
      expect(passes[0].defines).toMatchObject({
        ACES_FILMIC_TONE_MAPPING: "",
        SRGB_TRANSFER: "",
      });
      expect(buffers[0].texture.type).toBe(THREE.HalfFloatType);
      expect(buffers[1].texture.type).toBe(THREE.UnsignedByteType);
      expect(disposed.size).toBe(2);
      expect(renderer.setRenderTarget.mock.lastCall?.[0] === original).toBe(
        true,
      );
      expect(renderer.setScissorTest).toHaveBeenLastCalledWith(true);
      expect(camera.aspect).toBe(1.5);
      expect(helpers.visible && gizmo.visible).toBe(true);
      expect(scene.overrideMaterial).toBeNull();
    } finally {
      canvas.mockRestore();
      original.dispose();
    }
  },
);
