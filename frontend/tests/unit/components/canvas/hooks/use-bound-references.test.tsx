import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction, useFakeClock } from "../../../../test-mocks";

jest.doMock("@/api/media", () => ({ getMediaPreview: mockFn() }));

const { getMediaPreview } =
  require("@/api/media") as typeof import("@/api/media");
const { CanvasMediaContext } =
  require("@/components/canvas-editor/lib/canvas-media-context") as typeof import("@/components/canvas-editor/lib/canvas-media-context");
const { useBoundReferences } =
  require("@/components/canvas/hooks/use-bound-references") as typeof import("@/components/canvas/hooks/use-bound-references");
const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const scopeId = "text-space";
const projectId = "text-project";

function wrapper({ children }: { children: ReactNode }) {
  return (
    <CanvasMediaContext
      value={{
        scopeId,
        projectId,
        canvasId: "text-canvas",
        bindingRevision: 1,
      }}
    >
      {children}
    </CanvasMediaContext>
  );
}

function node(sourceId: string, bindingGeneration = 1): CanvasNodeData {
  return {
    id: "text-node",
    type: "text",
    title: "文本",
    position: { x: 0, y: 0 },
    width: 240,
    height: 160,
    serviceData: {
      config: {
        composer: {
          references: [
            {
              id: "fixed-mention",
              mediaKind: "image",
              bindingGeneration,
              source: { kind: "media", sourceId, sourceVersion: "1" },
            },
          ],
          labelState: {
            allocations: {
              "fixed-mention": { labelKind: "image", ordinal: 1 },
            },
          },
        },
      },
    },
  };
}

function preview(assetId: string, suffix = assetId): API.Preview {
  return {
    asset: { id: assetId, project_id: projectId, revision: 1 },
    url: `https://preview.example/${suffix}`,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };
}

beforeEach(() => {
  mockedFunction(getMediaPreview).mockReset();
  setCreationScope(scopeId);
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  jest.useRealTimers();
  setCreationScope(null);
});

it("withdraws the previous image when the stable mention is rebound", async () => {
  const replacement = Promise.withResolvers<API.Preview>();
  mockedFunction(getMediaPreview)
    .mockResolvedValueOnce(preview("original"))
    .mockReturnValueOnce(replacement.promise);
  const { result, rerender } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await waitFor(() =>
    expect(result.current[0].previewUrl).toBe(preview("original").url),
  );

  rerender(node("replacement", 2));
  expect(result.current[0]).toMatchObject({
    id: "fixed-mention",
    label: "图片1",
  });
  expect(result.current[0].previewUrl).toBeUndefined();
  await waitFor(() => expect(getMediaPreview).toHaveBeenCalledTimes(2));
  await act(async () => replacement.resolve(preview("replacement")));
  expect(result.current[0].previewUrl).toBe(preview("replacement").url);
});

it("keeps the current read when the source identity survives graph reprojection", async () => {
  const grant = Promise.withResolvers<API.Preview>();
  mockedFunction(getMediaPreview).mockReturnValue(grant.promise);
  const { result, rerender } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await waitFor(() => expect(getMediaPreview).toHaveBeenCalledTimes(1));
  const signal = mockedFunction(getMediaPreview).mock.calls[0][1]?.signal;
  rerender({ ...node("original"), title: "文本改名" });
  expect(signal?.aborted).toBe(false);
  await act(async () => grant.resolve(preview("original")));
  expect(getMediaPreview).toHaveBeenCalledTimes(1);
  expect(result.current[0].previewUrl).toBe(preview("original").url);
});

it("rejects late grants while the mounted canvas belongs to a retired space", async () => {
  const old = Promise.withResolvers<API.Preview>();
  mockedFunction(getMediaPreview)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(preview("original", "returned"));
  const { result } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await waitFor(() => expect(getMediaPreview).toHaveBeenCalledTimes(1));
  const signal = mockedFunction(getMediaPreview).mock.calls[0][1]?.signal;
  act(() => {
    setCreationScope("another-space");
    expect(signal?.aborted).toBe(true);
  });
  await act(async () => old.resolve(preview("original", "retired")));
  expect(result.current[0].previewUrl).toBeUndefined();
  expect(getMediaPreview).toHaveBeenCalledTimes(1);

  act(() => setCreationScope(scopeId));
  await waitFor(() =>
    expect(result.current[0].previewUrl).toBe(
      preview("original", "returned").url,
    ),
  );
});

it("publishes ready previews independently without duplicate StrictMode reads", async () => {
  const later = Promise.withResolvers<API.Preview>();
  const text = node("first");
  text.serviceData!.config!.composer!.references!.push({
    id: "second-mention",
    bindingGeneration: 1,
    mediaKind: "image",
    source: { kind: "media", sourceId: "second", sourceVersion: "1" },
  });
  mockedFunction(getMediaPreview).mockImplementation(({ asset_id }) =>
    asset_id === "first" ? Promise.resolve(preview("first")) : later.promise,
  );
  const { result } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: text,
    reactStrictMode: true,
  });
  await waitFor(() =>
    expect(result.current[0].previewUrl).toBe(preview("first").url),
  );
  expect(result.current[1].previewUrl).toBeUndefined();
  expect(getMediaPreview).toHaveBeenCalledTimes(2);

  await act(async () => later.resolve(preview("second")));
  expect(result.current.map(({ previewUrl }) => previewUrl)).toEqual([
    preview("first").url,
    preview("second").url,
  ]);
});

it("rejects a preview receipt issued for a different project", async () => {
  const response = Promise.withResolvers<API.Preview>();
  mockedFunction(getMediaPreview).mockReturnValueOnce(response.promise);
  const { result } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await waitFor(() => expect(getMediaPreview).toHaveBeenCalledTimes(1));
  const grant = preview("original");
  await act(async () =>
    response.resolve({
      ...grant,
      asset: { ...grant.asset, project_id: "other-project" },
    }),
  );
  expect(result.current[0].previewUrl).toBeUndefined();
});

it("retires expired preview URLs and renews only while the binding is mounted", async () => {
  useFakeClock(["Date", "setTimeout", "clearTimeout"]);
  const renewal = Promise.withResolvers<API.Preview>();
  const initial = {
    ...preview("original"),
    expires_at: new Date(Date.now() + 1000).toISOString(),
  };
  mockedFunction(getMediaPreview)
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(renewal.promise);
  const { result, unmount } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await act(async () => {});
  expect(result.current[0].previewUrl).toBe(initial.url);

  await act(async () => jest.advanceTimersByTimeAsync(500));
  expect(result.current[0].previewUrl).toBe(initial.url);
  expect(getMediaPreview).toHaveBeenCalledTimes(2);
  const fresh = preview("original", "renewed");
  await act(async () => renewal.resolve(fresh));
  expect(result.current[0].previewUrl).toBe(fresh.url);
  await act(async () => jest.advanceTimersByTimeAsync(500));
  expect(result.current[0].previewUrl).toBe(fresh.url);

  unmount();
  await act(async () => jest.advanceTimersByTimeAsync(60_000));
  expect(getMediaPreview).toHaveBeenCalledTimes(2);
});

it("removes an expired preview when offline and retries it after reconnect", async () => {
  useFakeClock(["Date", "setTimeout", "clearTimeout"]);
  const online = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const initial = {
    ...preview("original"),
    expires_at: new Date(Date.now() + 1000).toISOString(),
  };
  const restored = preview("original", "reconnected");
  mockedFunction(getMediaPreview)
    .mockResolvedValueOnce(initial)
    .mockRejectedValueOnce(new RequestError("request_unconfirmed"))
    .mockResolvedValueOnce(restored);
  const { result } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await act(async () => {});
  expect(result.current[0].previewUrl).toBe(initial.url);
  await act(async () => jest.advanceTimersByTimeAsync(500));
  expect(result.current[0].previewUrl).toBe(initial.url);
  await act(async () => jest.advanceTimersByTimeAsync(500));
  expect(result.current[0].previewUrl).toBeUndefined();
  expect(getMediaPreview).toHaveBeenCalledTimes(2);

  online.mockReturnValue(true);
  await act(async () => window.dispatchEvent(new Event("online")));
  expect(result.current[0].previewUrl).toBe(restored.url);
  expect(getMediaPreview).toHaveBeenCalledTimes(3);
});

it("withdraws the active URL when renewal explicitly denies access", async () => {
  useFakeClock(["Date", "setTimeout", "clearTimeout"]);
  const initial = {
    ...preview("original"),
    expires_at: new Date(Date.now() + 1000).toISOString(),
  };
  mockedFunction(getMediaPreview)
    .mockResolvedValueOnce(initial)
    .mockRejectedValueOnce(new RequestError("not_found", 404));
  const { result } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: node("original"),
  });
  await act(async () => {});
  expect(result.current[0].previewUrl).toBe(initial.url);

  await act(async () => jest.advanceTimersByTimeAsync(500));
  expect(Date.parse(initial.expires_at)).toBeGreaterThan(Date.now());
  expect(result.current[0].previewUrl).toBeUndefined();
  await act(async () => jest.advanceTimersByTimeAsync(1000));
  expect(getMediaPreview).toHaveBeenCalledTimes(2);
});

it("keeps non-image mention labels without asking for unused preview grants", async () => {
  const text = node("voice");
  text.serviceData!.config!.composer!.references![0].mediaKind = "audio";
  text.serviceData!.config!.composer!.labelState!.allocations![
    "fixed-mention"
  ].labelKind = "audio";
  const { result } = renderHook(useBoundReferences, {
    wrapper,
    initialProps: text,
  });
  await act(async () => {});
  expect(result.current[0]).toMatchObject({
    id: "fixed-mention",
    label: "音频1",
  });
  expect(result.current[0].previewUrl).toBeUndefined();
  expect(getMediaPreview).not.toHaveBeenCalled();
});
