import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, type Cache } from "swr";
import type { CanvasResourceReference } from "@/components/canvas-editor/lib/canvas-resource-references";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../test-mocks";

const readGrant = (() => mockFn())();

jest.doMock("@/components/canvas/lib/canvas-file-preview", () => ({
  readCanvasFilePreviewGrant: readGrant,
}));

const { useCanvasReferencePreviews } =
  require("@/components/canvas-editor/hooks/use-canvas-reference-previews") as typeof import("@/components/canvas-editor/hooks/use-canvas-reference-previews");
const { CanvasMediaContext } =
  require("@/components/canvas-editor/lib/canvas-media-context") as typeof import("@/components/canvas-editor/lib/canvas-media-context");
const { CANVAS_FILE_PREVIEW_CONCURRENCY } =
  require("@/components/canvas-editor/constants/canvas-file-previews") as typeof import("@/components/canvas-editor/constants/canvas-file-previews");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const scopeID = "preview-space";
const references: CanvasResourceReference[] = Array.from(
  { length: CANVAS_FILE_PREVIEW_CONCURRENCY + 1 },
  (_, index) => ({
    id: `ref-${index}`,
    nodeId: `node-${index}`,
    kind: "image",
    label: `Reference ${index}`,
    title: `Image ${index}`,
    active: true,
    file: {
      fileId: `file-${index}`,
      version: "1",
      purpose: "CONTENT",
      referenceKey: `binding-${index}`,
    },
  }),
);

function PreviewProbe({ items }: { items: CanvasResourceReference[] }) {
  const { references: previews } = useCanvasReferencePreviews(items);
  return (
    <output data-testid="preview">
      {previews
        .map(({ previewUrl }) => previewUrl)
        .filter(Boolean)
        .join(",")}
    </output>
  );
}

function fixture(cache: Cache, projectId?: string, items = references) {
  return (
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
      <CanvasMediaContext.Provider
        value={{
          canvasId: "canvas",
          bindingRevision: 1,
          projectId,
          scopeId: scopeID,
        }}
      >
        <PreviewProbe items={items} />
      </CanvasMediaContext.Provider>
    </SWRConfig>
  );
}

beforeEach(() => {
  readGrant.mockReset();
  setCreationScope(scopeID);
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
});

it("cancels outstanding grants and does not start another batch or recache after exit", async () => {
  const cache: Cache = new Map();
  const firstBatch = Promise.withResolvers<{
    url: string;
    expiresAt: number;
  }>();
  readGrant.mockReturnValue(firstBatch.promise);
  const view = render(fixture(cache, "first"));
  await waitFor(() =>
    expect(readGrant).toHaveBeenCalledTimes(CANVAS_FILE_PREVIEW_CONCURRENCY),
  );
  const oldKey = [...cache.keys()].find((key) =>
    key.includes("canvas-reference-previews"),
  )!;
  expect(cache.get(oldKey)).toBeDefined();

  view.unmount();
  await act(async () =>
    firstBatch.resolve({
      url: "/retired-preview",
      expiresAt: Date.now() + 1000,
    }),
  );

  expect(readGrant).toHaveBeenCalledTimes(CANVAS_FILE_PREVIEW_CONCURRENCY);
  expect(cache.get(oldKey)).toBeUndefined();
  for (const [, , signal] of readGrant.mock.calls)
    expect(signal?.aborted).toBe(true);
});

it("treats the project grant as a new identity when the canvas and reference stay the same", async () => {
  const cache: Cache = new Map();
  const item = references.slice(0, 1);
  readGrant.mockResolvedValueOnce({
    url: "/old-preview",
    expiresAt: Date.now() + 1000,
  });
  readGrant.mockResolvedValueOnce({
    url: "/new-preview",
    expiresAt: Date.now() + 1000,
  });
  const view = render(fixture(cache, "first", item));
  await screen.findByText("/old-preview");
  const oldKey = [...cache.keys()].find((key) =>
    key.includes("canvas-reference-previews"),
  )!;

  view.rerender(fixture(cache, "second", item));
  expect(screen.queryByText("/old-preview")).toBeNull();
  await screen.findByText("/new-preview");
  expect(readGrant).toHaveBeenCalledTimes(2);
  expect(readGrant.mock.calls[1][1]).toMatchObject({ projectId: "second" });
  expect(cache.get(oldKey)).toBeUndefined();
});

it("keeps a mounted preview from reading until its original space is active again", async () => {
  const cache: Cache = new Map();
  const old = Promise.withResolvers<{ url: string; expiresAt: number }>();
  readGrant.mockReturnValueOnce(old.promise).mockResolvedValueOnce({
    url: "/active-space-preview",
    expiresAt: Date.now() + 1000,
  });
  render(fixture(cache, "first", references.slice(0, 1)));
  await waitFor(() => expect(readGrant).toHaveBeenCalledTimes(1));
  const signal: AbortSignal = readGrant.mock.calls[0][2];
  act(() => {
    setCreationScope("other-space");
    expect(signal.aborted).toBe(true);
  });
  await act(async () =>
    old.resolve({
      url: "/retired-space-preview",
      expiresAt: Date.now() + 1000,
    }),
  );
  expect(readGrant).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("/retired-space-preview")).toBeNull();

  act(() => setCreationScope(scopeID));
  await screen.findByText("/active-space-preview");
  expect(readGrant).toHaveBeenCalledTimes(2);
});

it("coalesces project asset reads while keeping individual canvas bindings distinct", async () => {
  const first = references[0];
  const second = {
    ...references[1],
    file: { ...first.file!, referenceKey: references[1].file!.referenceKey },
  };
  readGrant.mockImplementation(async (_file, grantContext) => ({
    url: grantContext.projectId
      ? "/project-preview"
      : `/preview-${grantContext.nodeId}`,
    expiresAt: Date.now() + 1000,
  }));
  const cache: Cache = new Map();
  const view = render(fixture(cache, "first", [first, second]));
  await screen.findByText("/project-preview,/project-preview");
  expect(readGrant).toHaveBeenCalledTimes(1);

  view.rerender(fixture(cache, undefined, [first, second]));
  await screen.findByText(`/preview-${first.nodeId},/preview-${second.nodeId}`);
  expect(
    readGrant.mock.calls.slice(1).map(([, ctx]) => ctx.referenceKey),
  ).toEqual([first.file!.referenceKey, second.file.referenceKey]);
});

it("retires the original request when the same project asset is rebound", async () => {
  const cache: Cache = new Map();
  const previous = Promise.withResolvers<{ url: string; expiresAt: number }>();
  const first = references[0];
  const rebound = {
    ...first,
    nodeId: "replacement-node",
    file: { ...first.file!, referenceKey: "replacement-binding" },
  };
  readGrant.mockReturnValueOnce(previous.promise).mockResolvedValueOnce({
    url: "/rebound-preview",
    expiresAt: Date.now() + 1000,
  });
  const view = render(fixture(cache, "first", [first]));
  await waitFor(() => expect(readGrant).toHaveBeenCalledTimes(1));
  const signal: AbortSignal = readGrant.mock.calls[0][2];
  const oldKey = [...cache.keys()].find((key) =>
    key.includes("canvas-reference-previews"),
  )!;

  act(() => {
    previous.resolve({ url: "/retired-binding", expiresAt: Date.now() + 1000 });
    view.rerender(fixture(cache, "first", [rebound]));
  });
  await screen.findByText("/rebound-preview");
  expect(readGrant).toHaveBeenCalledTimes(2);
  expect(readGrant.mock.calls[1][1]).toMatchObject({
    nodeId: "replacement-node",
    referenceKey: "replacement-binding",
  });
  expect(signal.aborted).toBe(true);
  expect(cache.get(oldKey)).toBeUndefined();
  expect(screen.queryByText("/retired-binding")).toBeNull();
});
