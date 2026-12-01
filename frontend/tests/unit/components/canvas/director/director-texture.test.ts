import * as THREE from "three";
import { loadDirectorTexture } from "@/components/canvas/director/director-scene";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../../test-mocks";

afterEach(() => {
  restoreGlobals();
  jest.restoreAllMocks();
});

it("贴图传输继承视口信号，中止后不创建本地解码地址", async () => {
  const bytes = Promise.withResolvers<Blob>();
  const fetch = mockFn().mockResolvedValue({
    ok: true,
    blob: () => bytes.promise,
  });
  stubGlobal("fetch", fetch);
  const decode = jest.spyOn(THREE.TextureLoader.prototype, "loadAsync");
  const create = jest.spyOn(URL, "createObjectURL");
  const controller = new AbortController();
  const load = loadDirectorTexture(
    "https://fixture.test/image.png",
    controller.signal,
  );
  const failure = expect(load).rejects.toMatchObject({ name: "AbortError" });
  expect(fetch).toHaveBeenCalledWith("https://fixture.test/image.png", {
    signal: controller.signal,
  });
  controller.abort();
  bytes.resolve(new Blob(["image"]));
  await failure;
  expect(create).not.toHaveBeenCalled();
  expect(decode).not.toHaveBeenCalled();
});

it.each([false, true])(
  "贴图解码仅使用临时地址，退休=%s 时正确归还资源",
  async (retired) => {
    const bytes = new Blob(["image"]);
    stubGlobal(
      "fetch",
      mockFn().mockResolvedValue({ ok: true, blob: async () => bytes }),
    );
    const texture = new THREE.Texture(document.createElement("img"));
    const dispose = jest.spyOn(texture, "dispose");
    const pending = Promise.withResolvers<typeof texture>();
    const decode = jest
      .spyOn(THREE.TextureLoader.prototype, "loadAsync")
      .mockReturnValue(pending.promise);
    const create = jest
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:local-image");
    const revoke = jest
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    const controller = new AbortController();
    const load = loadDirectorTexture(
      "https://fixture.test/image.png",
      controller.signal,
    );
    const terminal = retired
      ? expect(load).rejects.toMatchObject({ name: "AbortError" })
      : expect(load).resolves.toBe(texture);
    await Promise.resolve();
    await Promise.resolve();
    expect(create).toHaveBeenCalledWith(bytes);
    expect(decode).toHaveBeenCalledWith("blob:local-image");
    if (retired) controller.abort();
    pending.resolve(texture);
    await terminal;
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:local-image");
    expect(dispose).toHaveBeenCalledTimes(retired ? 1 : 0);
  },
);
