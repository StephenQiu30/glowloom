import {
  connectionFlowBounds,
  connectionFlowMesh,
  connectionFlowViewport,
  connectionFlowTexture,
  connectionFlowWindow,
} from "@/components/canvas-editor/connections/connection-flow-model.ts";

import { expect, it } from "@jest/globals";

it("uses a shared 2600 ms phase and a length-dependent sweep with an exit gap", () => {
  const middle = connectionFlowWindow(400, 1300);
  expect(middle.progress).toBe(0.5);
  expect(middle.sweep).toBeCloseTo(220);
  expect(middle.head).toBeCloseTo(346);
  expect(middle.tail).toBeCloseTo(126);
  expect(connectionFlowWindow(400, 3900)).toEqual(
    connectionFlowWindow(400, 1300),
  );
  expect(connectionFlowWindow(100, 1300).sweep).toBe(120);
  expect(connectionFlowWindow(1000, 1300).sweep).toBe(312);
  expect(connectionFlowWindow(400, 2599).tail).toBeGreaterThan(400);
});
it("samples the curve in world units and changes geometry budget without changing the sweep", () => {
  const path = "M 0 0 C 100 0, 200 0, 300 0";
  const detailed = connectionFlowMesh(path);
  const fanout = connectionFlowMesh(path, true);
  expect(detailed.length).toBe(64 * 54);
  expect(fanout.length).toBe(16 * 54);
  expect(detailed[6]).toBe(300);
  expect(fanout[6]).toBe(300);
  expect(connectionFlowMesh("M bad").length).toBe(0);
});
it("keeps the entire core opaque, with blue endpoints and the warm internal crest", () => {
  const texture = connectionFlowTexture();
  expect([...texture.slice(0, 4)]).toEqual([0, 142, 229, 255]);
  expect([...texture.slice(-4)]).toEqual([0, 142, 229, 255]);
  const crest = Math.round(0.71 * 255) * 4;
  expect(texture[crest]).toBeGreaterThan(220);
  expect(texture[crest + 2]).toBeLessThan(35);
  for (let i = 3; i < texture.length; i += 4) expect(texture[i]).toBe(255);
});

it("bounds the sampled curve including its last endpoint and preserves the device pixel grid", () => {
  const curve = connectionFlowMesh("M 400 200 C 410 720, 420 720, 480 200");
  const bounds = connectionFlowBounds(curve);
  expect(bounds).toEqual({ left: 400, top: 200, right: 480, bottom: 590 });
  const view = {
    x: 17.2,
    y: -47.7,
    zoom: 1.125,
    width: 1200,
    height: 800,
    dpr: 1.25,
  };
  const rect = connectionFlowViewport(bounds, view)!;
  expect(rect.width).toBeLessThan(300);
  expect(rect.height).toBeLessThan(600);
  expect((view.x - rect.x) * view.dpr).toBeCloseTo(
    Math.round((view.x - rect.x) * view.dpr),
  );
  expect((view.y - rect.y) * view.dpr).toBeCloseTo(
    Math.round((view.y - rect.y) * view.dpr),
  );
  for (let index = 0; index < curve.length; index += 54) {
    for (const offset of [0, 2]) {
      const x = curve[index + offset] * view.zoom + rect.x;
      const y = curve[index + offset + 1] * view.zoom + rect.y;
      expect(x).toBeGreaterThanOrEqual(10);
      expect(x).toBeLessThanOrEqual(rect.width - 10);
      expect(y).toBeGreaterThanOrEqual(10);
      expect(y).toBeLessThanOrEqual(rect.height - 10);
    }
  }
});

it("clips both sides to the visible area and skips empty or off-screen meshes", () => {
  const view = { x: 0, y: 0, zoom: 1, width: 801, height: 556, dpr: 2 };
  const outside = connectionFlowBounds(
    connectionFlowMesh("M -90 0 C -70 0, -50 0, -30 0"),
  );
  expect(connectionFlowViewport(outside, view)).toBeNull();
  expect(
    connectionFlowViewport(connectionFlowBounds(new Float32Array()), view),
  ).toBeNull();
  const crossing = connectionFlowBounds(
    connectionFlowMesh("M -100 -60 C 0 0, 100 300, 1000 860", true),
  );
  expect(connectionFlowViewport(crossing, view)).toEqual(view);
});

it("trims only complete fragment pairs on both sides at 125 percent", () => {
  const view = { x: 8, y: 0, zoom: 1, width: 856, height: 548, dpr: 1.25 };
  const rect = connectionFlowViewport(
    { left: 220, top: 145, right: 340, bottom: 255 },
    view,
  )!;
  const top = (view.y - rect.y) * view.dpr;
  const bottom = (view.height - rect.height) * view.dpr - top;
  expect(top % 2).toBeCloseTo(0);
  expect(bottom % 2).toBeCloseTo(0);
});
