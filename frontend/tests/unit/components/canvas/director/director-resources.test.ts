import * as THREE from "three";
import { DirectorResources } from "@/components/canvas-editor/director/director-resources.ts";

import { expect, it, jest } from "@jest/globals";
import { mockFn } from "../../../../test-mocks";

it("两个显示共用模板读取，最后一位取消时结束请求并释放迟到模板", async () => {
  const resources = new DirectorResources();
  const pending = Promise.withResolvers<THREE.Object3D>();
  const loader = jest.fn<(signal: AbortSignal) => Promise<THREE.Object3D>>(
    () => pending.promise,
  );
  const first = new AbortController();
  const last = new AbortController();
  const left = resources
    .load("model/asset", loader, first.signal)
    .catch((error: unknown) => error);
  const right = resources
    .load("model/asset", loader, last.signal)
    .catch((error: unknown) => error);
  await Promise.resolve();
  expect(loader).toHaveBeenCalledTimes(1);
  const transfer = loader.mock.calls[0][0];
  first.abort();
  expect(transfer.aborted).toBe(false);
  last.abort();
  await Promise.resolve();
  await Promise.resolve();
  expect(transfer.aborted).toBe(true);
  const geometry = new THREE.BoxGeometry(1, 1, 1);
  const dispose = jest.spyOn(geometry, "dispose");
  pending.resolve(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial()));
  expect(await left).toMatchObject({ name: "AbortError" });
  expect(await right).toMatchObject({ name: "AbortError" });
  await Promise.resolve();
  expect(dispose).toHaveBeenCalledTimes(1);
  resources.dispose();
});

it.each(["lines", "points"] as const)(
  "合法 GLB %s 的显示副本独立持有几何和材质",
  async (kind) => {
    const resources = new DirectorResources();
    const geometry = new THREE.BufferGeometry();
    const template =
      kind === "lines"
        ? new THREE.LineSegments(geometry, new THREE.LineBasicMaterial())
        : new THREE.Points(geometry, new THREE.PointsMaterial());
    const loader = mockFn(async () => template);
    const signal = new AbortController().signal;
    const [a, b] = await Promise.all([
      resources.load("geometry", loader, signal),
      resources.load("geometry", loader, signal),
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
    const first = a as typeof template;
    const second = b as typeof template;
    expect(first.geometry).not.toBe(template.geometry);
    expect(first.geometry).not.toBe(second.geometry);
    expect(first.material).not.toBe(template.material);
    expect(first.material).not.toBe(second.material);
    const dispose = jest.spyOn(geometry, "dispose");
    resources.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  },
);
