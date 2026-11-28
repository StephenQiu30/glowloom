import { afterEach, expect, it, vi } from "vitest";
import { listProjectModels } from "@/api/models";
import {
  findProjectModelVersion,
  readProjectModelCatalog,
} from "@/lib/project-model-catalog";
import { setCreationScope } from "@/lib/request";
import { request as requestCanvas } from "@/components/canvas/runtime/lib/request";

vi.mock("@/api/models", () => ({ listProjectModels: vi.fn() }));

const list = vi.mocked(listProjectModels);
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
        current_version: {
          param_schema: [{ name: "width", label: "First width" }],
        },
      },
    ],
    next_cursor: "next",
  };
  const last = {
    items: [
      {
        id: "second",
        current_version: {
          param_schema: [{ name: "width" }, { name: "height" }],
        },
      },
    ],
    next_cursor: null,
  };
  list.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
  await expect(
    requestCanvas("/generation/models/image", options),
  ).resolves.toMatchObject({
    data: [{ modelId: "first" }, { modelId: "second" }],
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
});
