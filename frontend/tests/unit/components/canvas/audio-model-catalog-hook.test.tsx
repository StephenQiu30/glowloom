import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { SWRConfig, type Cache } from "swr";
import type { ReactNode } from "react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const mocks = (() => ({
  read: mockFn(),
}))();

jest.doMock("@/components/canvas/lib/canvas-audio-model-catalog", () => ({
  readCanvasAudioModelCatalog: mocks.read,
}));

const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const { useCanvasAudioModelCatalog } =
  require("@/components/canvas/hooks/use-canvas-audio-model-catalog") as typeof import("@/components/canvas/hooks/use-canvas-audio-model-catalog");

afterEach(() => {
  cleanup();
  setCreationScope(null);
});
const identity = { projectID: "p", scopeID: "s" };
function wrapper({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {children}
    </SWRConfig>
  );
}
beforeEach(() => {
  mocks.read.mockReset();
  setCreationScope(identity.scopeID);
});
it("keeps loading/error unavailable and publishes only the current scoped result", async () => {
  mocks.read
    .mockResolvedValueOnce({ ...identity, status: "ready", models: [] })
    .mockRejectedValueOnce(new Error("offline"));
  const { result } = renderHook(() => useCanvasAudioModelCatalog(identity), {
    wrapper,
  });
  expect(result.current.catalog.status).toBe("loading");
  await waitFor(() => expect(result.current.catalog.status).toBe("ready"));
  await act(async () => {
    await result.current.reload();
  });
  expect(result.current.catalog.status).toBe("error");
});
it("aborts a superseded scope request and ignores its late result", async () => {
  let resolveOld!: (value: unknown) => void;
  mocks.read
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockResolvedValueOnce({
      projectID: "next",
      scopeID: "s",
      status: "ready",
      models: [],
    });
  const { result, rerender, unmount } = renderHook(
    ({ projectID }) => useCanvasAudioModelCatalog({ ...identity, projectID }),
    { wrapper, initialProps: { projectID: "p" } },
  );
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
  const signal = mocks.read.mock.calls[0][1] as AbortSignal;
  rerender({ projectID: "next" });
  await waitFor(() =>
    expect(result.current.catalog).toMatchObject({
      projectID: "next",
      status: "ready",
    }),
  );
  expect(signal.aborted).toBe(true);
  await act(async () => {
    resolveOld({ ...identity, status: "ready", models: [{ id: "old" }] });
  });
  expect(result.current.catalog.projectID).toBe("next");
  unmount();
});
it("invalidates ready cached capabilities when identity generation changes", async () => {
  mocks.read
    .mockResolvedValueOnce({ ...identity, status: "ready", models: [] })
    .mockImplementationOnce(() => new Promise(() => {}));
  const { result, unmount } = renderHook(
    () => useCanvasAudioModelCatalog(identity),
    { wrapper },
  );
  await waitFor(() => expect(result.current.catalog.status).toBe("ready"));
  act(() => {
    setCreationScope(null);
    expect(mocks.read.mock.calls[0][1].aborted).toBe(true);
    setCreationScope(identity.scopeID);
  });
  await waitFor(() => expect(result.current.catalog.status).toBe("loading"));
  expect(mocks.read).toHaveBeenCalledTimes(2);
  unmount();
});

it("reentering a project loads a new catalog even while its retired request is settling", async () => {
  const old = Promise.withResolvers<unknown>();
  mocks.read
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({
      projectID: "next",
      scopeID: "s",
      status: "ready",
      models: [],
    })
    .mockResolvedValueOnce({ ...identity, status: "ready", models: [] });
  const { result, rerender } = renderHook(
    ({ projectID }) => useCanvasAudioModelCatalog({ ...identity, projectID }),
    { wrapper, initialProps: { projectID: "p" } },
  );
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
  rerender({ projectID: "next" });
  await waitFor(() => expect(result.current.catalog.status).toBe("ready"));
  rerender({ projectID: "p" });
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(3));
  expect(mocks.read.mock.calls[0][1].aborted).toBe(true);
  await act(async () => {
    old.resolve({ ...identity, status: "ready", models: [{ id: "old" }] });
  });
  expect(result.current.catalog).toEqual({
    ...identity,
    status: "ready",
    models: [],
  });
});

it("keeps the current catalog request through StrictMode effect replay", async () => {
  mocks.read.mockResolvedValue({ ...identity, status: "ready", models: [] });
  const { result } = renderHook(() => useCanvasAudioModelCatalog(identity), {
    wrapper,
    reactStrictMode: true,
  });
  await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
  expect(mocks.read.mock.calls[0][1].aborted).toBe(false);
  await waitFor(() => expect(result.current.catalog.status).toBe("ready"));
});

it.each(["project change", "unmount", "unmount with a queued result"] as const)(
  "keeps the retired SWR entry deleted after %s and late settlement",
  async (retirement) => {
    const previous = Promise.withResolvers<unknown>();
    const cache: Cache = new Map();
    const writeCache = jest.spyOn(cache, "set");
    const oldCatalog = { ...identity, status: "ready", models: [] };
    mocks.read.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({
      ...identity,
      projectID: "next",
      status: "ready",
      models: [],
    });
    const { result, rerender, unmount } = renderHook(
      ({ projectID }) => useCanvasAudioModelCatalog({ ...identity, projectID }),
      {
        wrapper: ({ children }) => (
          <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
            {children}
          </SWRConfig>
        ),
        initialProps: { projectID: "p" },
      },
    );
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    const signal: AbortSignal = mocks.read.mock.calls[0][1];
    const original = [...cache.keys()].find((key) =>
      key.includes("canvas-audio-model-catalog"),
    )!;
    expect(cache.get(original)).toBeDefined();
    if (retirement === "project change") {
      rerender({ projectID: "next" });
      await waitFor(() => expect(result.current.catalog.status).toBe("ready"));
    } else {
      if (retirement === "unmount with a queued result")
        previous.resolve(oldCatalog);
      unmount();
    }
    expect(cache.get(original)).toBeUndefined();
    await act(async () => previous.resolve(oldCatalog));
    expect(signal.aborted).toBe(true);
    expect(cache.get(original)).toBeUndefined();
    expect(writeCache).not.toHaveBeenCalledWith(
      original,
      expect.objectContaining({ data: oldCatalog }),
    );
    if (retirement === "project change")
      expect(result.current.catalog).toMatchObject({
        projectID: "next",
        status: "ready",
      });
  },
);
