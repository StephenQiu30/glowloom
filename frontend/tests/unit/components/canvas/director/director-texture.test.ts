import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { loadDirectorTexture } from "@/components/canvas/director/director-scene";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("贴图传输继承视口信号，中止后不创建本地解码地址", async () => {
  const bytes = Promise.withResolvers<Blob>();
  const fetch = vi.fn().mockResolvedValue({
    ok: true,
    blob: () => bytes.promise,
  });
  vi.stubGlobal("fetch", fetch);
  const decode = vi.spyOn(THREE.TextureLoader.prototype, "loadAsync");
  const create = vi.spyOn(URL, "createObjectURL");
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
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, blob: async () => bytes }),
    );
    const texture = new THREE.Texture(document.createElement("img"));
    const dispose = vi.spyOn(texture, "dispose");
    const pending = Promise.withResolvers<typeof texture>();
    const decode = vi
      .spyOn(THREE.TextureLoader.prototype, "loadAsync")
      .mockReturnValue(pending.promise);
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:local-image");
    const revoke = vi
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
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:local-image");
    expect(dispose).toHaveBeenCalledTimes(retired ? 1 : 0);
  },
);
