import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, mockedFunction } from "../../test-mocks";

jest.doMock("@/api/models", () => ({ listProjectModels: mockFn() }));

const { listProjectModels } =
  require("@/api/models") as typeof import("@/api/models");
const { findProjectModelVersion, readProjectModelCatalog } =
  require("@/lib/project-model-catalog") as typeof import("@/lib/project-model-catalog");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const { request: requestCanvas } =
  require("@/components/canvas/runtime/lib/request") as typeof import("@/components/canvas/runtime/lib/request");

const list = mockedFunction(listProjectModels);
const query = { project_id: "project", capability: "image.generate" };

afterEach(() => {
  list.mockReset();
  setCreationScope(null);
});

it("stops at the matching version without requesting another page", async () => {
  list
    .mockResolvedValueOnce({ items: [{ id: "other" }], next_cursor: "next" })
    .mockResolvedValueOnce({
      items: [{ id: "model", current_version: { id: "version" } }],
      next_cursor: "unused",
    });
  await expect(
    findProjectModelVersion(query, "version"),
  ).resolves.toMatchObject({
    id: "model",
  });
  expect(list).toHaveBeenCalledTimes(2);
});

it("rejects a repeating full catalog and ends version lookup without a match", async () => {
  list.mockResolvedValue({ items: [], next_cursor: "repeat" });
  await expect(readProjectModelCatalog(query)).rejects.toMatchObject({
    reason: "repeated_cursor",
  });
  expect(list).toHaveBeenCalledTimes(2);
  list.mockClear();
  await expect(
    findProjectModelVersion(query, "missing"),
  ).resolves.toBeUndefined();
  expect(list).toHaveBeenCalledTimes(2);
});

it("rejects the accumulated catalog when the scope changes during a later page", async () => {
  setCreationScope("old");
  list
    .mockResolvedValueOnce({ items: [{ id: "old" }], next_cursor: "next" })
    .mockImplementationOnce(async () => {
      setCreationScope("new");
      return { items: [{ id: "stale" }], next_cursor: null };
    });
  await expect(readProjectModelCatalog(query)).rejects.toMatchObject({
    code: "identity_or_scope_changed",
  });
  expect(list).toHaveBeenCalledTimes(2);
});

it("derives the continuation from the response even when passed wider query and transport objects", async () => {
  const widerQuery = { ...query, cursor: "override" };
  const signal = new AbortController().signal;
  const widerTransport = { signal, params: { cursor: "override" } };
  list
    .mockResolvedValueOnce({ items: [], next_cursor: "actual" })
    .mockResolvedValueOnce({ items: [], next_cursor: null });
  await expect(
    readProjectModelCatalog(widerQuery, widerTransport),
  ).resolves.toEqual([]);
  expect(list.mock.calls).toEqual([
    [query, { signal }],
    [{ ...query, cursor: "actual" }, { signal }],
  ]);
});

it("includes later Canvas models and keeps the first definition of each parameter", async () => {
  const project_id = "00000000-0000-4000-8000-000000000001";
  const options = { params: { project_id, modality: "image", limit: 1 } };
  const first = {
    items: [
      {
        id: "first",
        available: true,
        current_version: {
          id: "first-release",
          param_schema: [
            { field: "width", name: "legacy", label: "First width" },
          ],
        },
      },
      {
        id: "disabled",
        available: false,
        current_version: {
          id: "disabled-release",
          param_schema: [{ field: "excluded" }],
        },
      },
    ],
    next_cursor: "next",
  };
  const last = {
    items: [
      {
        id: "second",
        available: true,
        current_version: {
          id: "second-release",
          param_schema: [{ key: "width" }, { name: "height" }],
        },
      },
    ],
    next_cursor: null,
  };
  list.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  await expect(
    requestCanvas("/generation/models/image", options),
  ).resolves.toMatchObject({
    data: [{ modelId: "first-release" }, { modelId: "second-release" }],
  });
  list.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  await expect(
    requestCanvas("/generation/options", options),
  ).resolves.toMatchObject({
    data: {
      parameters: [{ key: "width", label: "First width" }, { key: "height" }],
    },
  });
  expect(list).toHaveBeenLastCalledWith(
    { project_id, capability: "image.generate", limit: 200, cursor: "next" },
    {},
  );
  list.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  await expect(
    requestCanvas("/generation/options", {
      params: { ...options.params, release_id: "second-release" },
    }),
  ).resolves.toMatchObject({
    data: {
      parameters: [{ key: "width", label: "width" }, { key: "height" }],
    },
  });
});
