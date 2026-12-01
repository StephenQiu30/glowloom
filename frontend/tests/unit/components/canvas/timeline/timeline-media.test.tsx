import { act, cleanup, renderHook } from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const fake = (() => ({ get: mockFn() }))();

jest.doMock("@/api/media", () => ({ getMediaPreview: fake.get }));

const { useTimelineMedia } =
  require("@/components/canvas/timeline/use-timeline-media") as typeof import("@/components/canvas/timeline/use-timeline-media");
const { RequestError, setCreationScope, setCSRFToken } =
  require("@/lib/request") as typeof import("@/lib/request");

const project = "11111111-1111-4111-8111-111111111111";
const asset = "22222222-2222-4222-8222-222222222222";
const receipt = (url = "https://media.example/one.png") => ({
  asset: { id: asset, project_id: project, kind: "image", status: "ready" },
  url,
  expires_at: new Date(Date.now() + 100000).toISOString(),
});
beforeEach(() => {
  jest.useFakeTimers();
  fake.get.mockReset();
  setCreationScope("opening-space");
});
afterEach(() => {
  cleanup();
  setCSRFToken(null);
  setCreationScope(null);
  jest.useRealTimers();
});
it("refreshes before expiration and clears failed media until an explicit retry succeeds", async () => {
  fake.get
    .mockResolvedValueOnce(receipt())
    .mockRejectedValueOnce(new Error("revoked"));
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify([asset])),
  );
  await act(async () => {});
  expect(view.result.current.media[asset].url).toContain("one.png");
  await act(async () => {
    await jest.advanceTimersByTimeAsync(90000);
  });
  expect(fake.get).toHaveBeenCalledTimes(2);
  expect(view.result.current.media[asset]).toBeUndefined();
  expect(view.result.current.error).toBe("素材读取失败，请重试。");
  fake.get.mockResolvedValueOnce(receipt("https://media.example/new.png"));
  await act(async () => {
    view.result.current.retry();
  });
  expect(view.result.current.media[asset].url).toContain("new.png");
  expect(view.result.current.error).toBe("");
});
it.each(["space", "session"] as const)(
  "%s 退休同步取消原读取，旧实例无法重发，新实例按当前授权读取",
  async (retirement) => {
    const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
    fake.get.mockReturnValueOnce(pending.promise).mockResolvedValue(receipt());
    const view = renderHook(
      ({ owner }) => useTimelineMedia(project, owner, JSON.stringify([asset])),
      { initialProps: { owner: "canvas/node" } },
    );
    await act(async () => {});
    const signal = fake.get.mock.calls[0][1].signal as AbortSignal;
    act(() => {
      if (retirement === "space") setCreationScope("second");
      else {
        setCSRFToken("next-session");
        setCreationScope("second");
      }
      expect(signal.aborted).toBe(true);
    });
    await act(async () => pending.resolve(receipt()));
    await act(async () => view.result.current.retry());
    expect(fake.get).toHaveBeenCalledTimes(1);
    expect(view.result.current.media).toEqual({});
    expect(view.result.current.error).toBe("");

    view.rerender({ owner: "new-canvas/node" });
    await act(async () => {});
    expect(fake.get).toHaveBeenCalledTimes(2);
    expect(view.result.current.media[asset].url).toContain("one.png");
  },
);
it("removes old assets immediately when the requested set changes and cleans up refresh timers", async () => {
  fake.get.mockResolvedValue(receipt());
  const view = renderHook(
    ({ ids }) => useTimelineMedia(project, "canvas/node", ids),
    { initialProps: { ids: JSON.stringify([asset]) } },
  );
  await act(async () => {});
  view.rerender({ ids: "[]" });
  expect(view.result.current.media).toEqual({});
  await act(async () => {});
  view.unmount();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200000);
  });
  expect(fake.get).toHaveBeenCalledTimes(1);
});
it("stops exposing an expired URL when its refresh has not returned", async () => {
  fake.get
    .mockResolvedValueOnce(receipt())
    .mockReturnValueOnce(new Promise(() => {}));
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify([asset])),
  );
  await act(async () => {});
  const source = view.result.current.media[asset];
  await act(async () => {
    await jest.advanceTimersByTimeAsync(90000);
  });
  expect(source.signal?.aborted).toBe(false);
  expect(fake.get).toHaveBeenCalledTimes(2);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10000);
  });
  expect(source.signal?.aborted).toBe(true);
  expect(view.result.current.media).toEqual({});
  expect(view.result.current.error).toContain("过期");
});

it("退休时丢弃等待并发名额的旧素材，即使传输忽略中止", async () => {
  const ids = Array.from({ length: 12 }, (_, index) => `asset-${index}`);
  const pending = Promise.withResolvers<ReturnType<typeof receipt>>();
  fake.get.mockReturnValue(pending.promise);
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify(ids)),
  );
  await act(async () => {});
  expect(fake.get).toHaveBeenCalledTimes(6);
  act(() => setCreationScope("other-space"));
  expect(
    fake.get.mock.calls.every(([, options]) => options.signal.aborted),
  ).toBe(true);
  await act(async () => pending.resolve(receipt()));
  await act(async () => {
    view.result.current.retry();
    await jest.advanceTimersByTimeAsync(120000);
  });
  expect(fake.get).toHaveBeenCalledTimes(6);
  expect(view.result.current.media).toEqual({});
  expect(view.result.current.errors).toEqual({});
});

it("isolates a failed asset while retaining successful preview media", async () => {
  const failed = "33333333-3333-4333-8333-333333333333";
  fake.get.mockImplementation(({ asset_id }: { asset_id: string }) =>
    asset_id === asset
      ? Promise.resolve(receipt())
      : Promise.reject(new Error("missing")),
  );
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify([asset, failed])),
  );
  await act(async () => {});
  expect(view.result.current.media[asset].url).toContain("one.png");
  expect(view.result.current.media[failed]).toBeUndefined();
  expect(view.result.current.errors[failed]).toBe("素材读取失败，请重试。");
});

it("never retains an expired URL when an explicit retry is still pending", async () => {
  fake.get
    .mockResolvedValueOnce(receipt())
    .mockReturnValueOnce(new Promise(() => {}));
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify([asset])),
  );
  await act(async () => {});
  expect(view.result.current.media[asset]).toBeDefined();
  await act(async () => {
    view.result.current.retry();
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100000);
  });
  expect(view.result.current.media[asset]).toBeUndefined();
});

it("retries only the requested failed asset without interrupting healthy playback", async () => {
  const failed = "33333333-3333-4333-8333-333333333333";
  let recovered = false;
  fake.get.mockImplementation(({ asset_id }: { asset_id: string }) => {
    if (asset_id === asset) return Promise.resolve(receipt());
    if (!recovered) return Promise.reject(new Error("missing"));
    return Promise.resolve({
      ...receipt("https://media.example/recovered.png"),
      asset: { ...receipt().asset, id: failed },
    });
  });
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify([asset, failed])),
  );
  await act(async () => {});
  const healthy = view.result.current.media[asset];
  recovered = true;
  await act(async () => {
    view.result.current.retry(failed);
  });
  expect(view.result.current.media[asset]).toBe(healthy);
  expect(view.result.current.media[failed].url).toContain("recovered.png");
  expect(
    fake.get.mock.calls.filter(([input]) => input.asset_id === asset),
  ).toHaveLength(1);
  expect(view.result.current.error).toBe("");
});

it("keeps overlapping asset retries and timed refreshes within six concurrent requests", async () => {
  const ids = Array.from(
    { length: 10 },
    (_, index) => `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
  );
  const pending: Array<() => void> = [];
  let active = 0,
    maximum = 0;
  fake.get.mockImplementation(({ asset_id }: { asset_id: string }) => {
    active++;
    maximum = Math.max(maximum, active);
    return new Promise((resolve) =>
      pending.push(() => {
        active--;
        resolve({ ...receipt(), asset: { ...receipt().asset, id: asset_id } });
      }),
    );
  });
  const view = renderHook(() =>
    useTimelineMedia(project, "canvas/node", JSON.stringify(ids)),
  );
  await act(async () => {});
  expect(active).toBe(6);
  await act(async () => {
    for (const id of ids) view.result.current.retry(id);
  });
  expect(active).toBe(6);
  while (pending.length)
    await act(async () => {
      pending.splice(0).forEach((done) => done());
    });
  expect(maximum).toBe(6);
  expect(Object.keys(view.result.current.media)).toHaveLength(10);
});
it("translates repeated service failures without exposing internal codes or hiding healthy media", async () => {
  const failedA = "33333333-3333-4333-8333-333333333333";
  const failedB = "44444444-4444-4444-8444-444444444444";
  fake.get.mockImplementation(({ asset_id }: { asset_id: string }) =>
    asset_id === asset
      ? Promise.resolve(receipt())
      : Promise.reject(new RequestError("dependency_unavailable", 503)),
  );
  const view = renderHook(() =>
    useTimelineMedia(
      project,
      "canvas/node",
      JSON.stringify([asset, failedA, failedB]),
    ),
  );
  await act(async () => {});
  expect(view.result.current.media[asset].url).toContain("one.png");
  expect(Object.keys(view.result.current.errors)).toHaveLength(2);
  expect(view.result.current.error).toBe("素材服务暂时不可用，请稍后重试。");
});

it("素材集合恢复或退出全屏时，不重新显示已退休的同键回执", async () => {
  const replacement = Promise.withResolvers<ReturnType<typeof receipt>>();
  fake.get
    .mockResolvedValueOnce(receipt())
    .mockReturnValue(replacement.promise);
  const ids = JSON.stringify([asset]);
  const view = renderHook(
    ({ clips, enabled }) =>
      useTimelineMedia(project, "canvas/node", clips, enabled),
    { initialProps: { clips: ids, enabled: true } },
  );
  await act(async () => {});
  const original = view.result.current.media[asset];
  expect(original.url).toContain("one.png");
  view.rerender({ clips: "[]", enabled: true });
  view.rerender({ clips: ids, enabled: true });
  expect(original.signal?.aborted).toBe(true);
  expect(view.result.current.media).toEqual({});
  await act(async () => {});
  view.rerender({ clips: ids, enabled: false });
  expect(fake.get.mock.calls[1][1].signal.aborted).toBe(true);
  view.rerender({ clips: ids, enabled: true });
  expect(view.result.current.media).toEqual({});
  await act(async () =>
    replacement.resolve(receipt("https://media.example/new.png")),
  );
  expect(view.result.current.media[asset].url).toContain("new.png");
  expect(fake.get).toHaveBeenCalledTimes(3);
});
