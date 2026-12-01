import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const mocks = (() => ({
  list: mockFn(),
}))();

jest.doMock("@/api/models", () => ({ listProjectModels: mocks.list }));

const { setCreationScope, setCSRFToken } =
  require("@/lib/request") as typeof import("@/lib/request");
const { readCanvasAudioModelCatalog } =
  require("@/components/canvas/lib/canvas-audio-model-catalog") as typeof import("@/components/canvas/lib/canvas-audio-model-catalog");

const identity = { projectID: "project", scopeID: "scope" };
beforeEach(() => {
  mocks.list.mockReset();
  setCSRFToken("catalog-fixture-session");
  setCreationScope(identity.scopeID);
});
afterEach(() => setCSRFToken(null));
it("reads every formal audio catalog page in stable order with project identity and cancellation", async () => {
  mocks.list
    .mockResolvedValueOnce({ items: [{ id: "one" }], next_cursor: "next" })
    .mockResolvedValueOnce({ items: [{ id: "two" }], next_cursor: null });
  const signal = new AbortController().signal;
  expect(await readCanvasAudioModelCatalog(identity, signal)).toEqual({
    ...identity,
    status: "ready",
    models: [{ id: "one" }, { id: "two" }],
  });
  expect(mocks.list).toHaveBeenNthCalledWith(
    1,
    { project_id: "project", capability: "audio.generate", limit: 100 },
    { signal },
  );
  expect(mocks.list).toHaveBeenNthCalledWith(
    2,
    {
      project_id: "project",
      capability: "audio.generate",
      limit: 100,
      cursor: "next",
    },
    { signal },
  );
});
it("does not publish a partially read registry or repeated cursor", async () => {
  mocks.list.mockResolvedValue({ items: [], next_cursor: "same" });
  await expect(readCanvasAudioModelCatalog(identity)).rejects.toThrow();
  expect(mocks.list).toHaveBeenCalledTimes(2);
  mocks.list
    .mockReset()
    .mockResolvedValueOnce({ items: [], next_cursor: "next" })
    .mockRejectedValueOnce(new Error("offline"));
  await expect(readCanvasAudioModelCatalog(identity)).rejects.toThrow(
    "offline",
  );
});
it.each([
  ["scope switch", () => setCreationScope("other")],
  [
    "scope round trip",
    () => {
      setCreationScope("other");
      setCreationScope(identity.scopeID);
    },
  ],
  [
    "session replacement",
    () => {
      setCSRFToken("replacement-proof");
      setCreationScope(identity.scopeID);
    },
  ],
] as const)(
  "rejects stale responses after %s",
  async (_label, changeContext) => {
    mocks.list.mockImplementation(async () => {
      changeContext();
      return { items: [] };
    });
    await expect(readCanvasAudioModelCatalog(identity)).rejects.toThrow();
  },
);
it("rejects a wrong scope before reading, malformed receipt, and caller cancellation", async () => {
  setCreationScope("other");
  await expect(readCanvasAudioModelCatalog(identity)).rejects.toThrow();
  expect(mocks.list).not.toHaveBeenCalled();
  setCreationScope(identity.scopeID);
  mocks.list.mockResolvedValue({});
  await expect(readCanvasAudioModelCatalog(identity)).rejects.toThrow();
  mocks.list.mockResolvedValue({ items: [], next_cursor: 1 });
  await expect(readCanvasAudioModelCatalog(identity)).rejects.toThrow(
    "音频模型目录返回无效",
  );
  const controller = new AbortController();
  controller.abort();
  mocks.list.mockClear();
  await expect(
    readCanvasAudioModelCatalog(identity, controller.signal),
  ).rejects.toThrow();
  expect(mocks.list).not.toHaveBeenCalled();
});
