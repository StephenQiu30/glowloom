import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { SubjectFilter } from "@/components/subjects/unified-toolbar";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { resetTestMocks, mockFn } from "../../../test-mocks";

const api = (() => ({ list: mockFn() }))();

jest.doMock("@/api/subjects", () => ({ listSubjects: api.list }));

const { useSubjectList } =
  require("@/components/subjects/use-subject-list") as typeof import("@/components/subjects/use-subject-list");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const actorID = "11111111-1111-4111-8111-111111111111";
const scopeID = "22222222-2222-4222-8222-222222222222";
const all: SubjectFilter = {
  favorite: false,
  order: "updated_desc",
  from: "",
  through: "",
};
const favorites: SubjectFilter = { ...all, favorite: true };

function batch(page: number, favorite = false) {
  return {
    current_actor_id: actorID,
    current_scope_id: scopeID,
    next_cursor: page === 1 && !favorite ? "next" : null,
    items: [
      {
        id: `33333333-3333-4333-8333-${String(favorite ? 3 : page).padStart(12, "0")}`,
        owner_scope_id: scopeID,
        revision: 1,
        version_id: "44444444-4444-4444-8444-444444444444",
        name: favorite ? "收藏主体" : `第${page}批主体`,
        description: "",
        primary: {
          binding_id: "55555555-5555-4555-8555-555555555555",
          asset_id: "66666666-6666-4666-8666-666666666666",
          asset_revision: 1,
          kind: "image",
          mime_type: "image/png",
          file_name: "主体.png",
        },
        references: [],
        favorite,
        created_at: "2026-10-28T00:00:00Z",
        updated_at: "2026-10-28T00:00:00Z",
      },
    ],
    capabilities: { intelligent_voice: { available: false } },
  };
}

beforeEach(() => setCreationScope(scopeID));
afterEach(() => {
  cleanup();
  setCreationScope(null);
  resetTestMocks();
});

it("原空间退休时中止游标读取，旧结果与操作不得在新上下文继续", async () => {
  const pending = Promise.withResolvers<unknown>();
  api.list.mockResolvedValueOnce(batch(1)).mockReturnValueOnce(pending.promise);
  const { result } = renderHook(() =>
    useSubjectList(actorID, scopeID, "", all),
  );
  await waitFor(() => expect(result.current.hasMore).toBe(true));
  act(() => result.current.loadMore());
  const { retry, refresh } = result.current;
  const signal = api.list.mock.calls[1][1].signal as AbortSignal;
  await act(async () => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
    retry();
    refresh();
    pending.resolve(batch(2));
  });
  expect(result.current.page).toBeUndefined();
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("过渡期挂载的主体列表等待匹配的范围，退休后同空间回切也不复用", async () => {
  setCreationScope(null);
  api.list.mockResolvedValue(batch(1));
  const { result } = renderHook(() =>
    useSubjectList(actorID, scopeID, "", all),
  );
  act(() => result.current.retry());
  expect(api.list).not.toHaveBeenCalled();
  act(() => setCreationScope(actorID));
  expect(api.list).not.toHaveBeenCalled();
  act(() => setCreationScope(scopeID));
  await waitFor(() => expect(result.current.page?.items).toHaveLength(1));
  act(() => {
    setCreationScope(null);
    setCreationScope(scopeID);
  });
  expect(result.current.page).toBeUndefined();
  expect(api.list).toHaveBeenCalledTimes(1);
});

it("已加载第二批后切收藏再返回，从第一批重读且不混入旧批次", async () => {
  api.list.mockImplementation(async ({ cursor, favorite }) =>
    batch(cursor ? 2 : 1, !!favorite),
  );
  const { result, rerender } = renderHook(
    ({ filter }) => useSubjectList(actorID, scopeID, "", filter),
    { initialProps: { filter: all } },
  );
  await waitFor(() => expect(result.current.page?.items.length).toBe(1));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.page?.items.length).toBe(2));
  expect(result.current.page?.items.map((item) => item.name)).toEqual([
    "第1批主体",
    "第2批主体",
  ]);

  rerender({ filter: favorites });
  expect(result.current.page).toBeUndefined();
  await waitFor(() =>
    expect(result.current.page?.items[0].name).toBe("收藏主体"),
  );
  rerender({ filter: all });
  expect(result.current.page).toBeUndefined();
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(4));
  await waitFor(() =>
    expect(result.current.page?.items.map((item) => item.name)).toEqual([
      "第1批主体",
    ]),
  );
  expect(
    api.list.mock.calls.map(([query]) => [
      query.favorite ?? false,
      query.cursor,
    ]),
  ).toEqual([
    [false, undefined],
    [false, "next"],
    [true, undefined],
    [false, undefined],
  ]);
  expect(result.current.page?.next_cursor).toBe("next");
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.page?.items.length).toBe(2));
  expect(result.current.page?.items.map((item) => item.name)).toEqual([
    "第1批主体",
    "第2批主体",
  ]);
});

it("收藏请求尚未完成就返回时也从第一批重读，丢弃迟到的收藏回执", async () => {
  let resolveFavorite!: (value: unknown) => void;
  api.list.mockImplementation(({ cursor, favorite }) =>
    favorite
      ? new Promise((resolve) => {
          resolveFavorite = resolve;
        })
      : Promise.resolve(batch(cursor ? 2 : 1)),
  );
  const { result, rerender } = renderHook(
    ({ filter }) => useSubjectList(actorID, scopeID, "", filter),
    { initialProps: { filter: all } },
  );
  await waitFor(() => expect(result.current.page?.items.length).toBe(1));
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.page?.items.length).toBe(2));
  rerender({ filter: favorites });
  const favoriteSignal = api.list.mock.calls[2][1].signal;
  rerender({ filter: all });
  expect(favoriteSignal.aborted).toBe(true);
  await waitFor(() => expect(result.current.page?.items.length).toBe(1));
  await act(async () => resolveFavorite(batch(1, true)));
  expect(result.current.page?.items.map((item) => item.name)).toEqual([
    "第1批主体",
  ]);
  expect(api.list.mock.calls.at(-1)![0]).toMatchObject({
    favorite: undefined,
    cursor: undefined,
    limit: 20,
  });
  expect(result.current.error).toBeUndefined();
});

it("切换主体类型向服务端提交类型，从第一批重读并取消旧请求", async () => {
  api.list.mockImplementation(async ({ cursor }) => batch(cursor ? 2 : 1));
  const { result, rerender } = renderHook(
    ({ filter }) => useSubjectList(actorID, scopeID, "", filter),
    { initialProps: { filter: all } },
  );
  await waitFor(() => expect(result.current.page?.items.length).toBe(1));
  const oldSignal = api.list.mock.calls[0][1].signal as AbortSignal;
  act(() => result.current.loadMore());
  await waitFor(() => expect(result.current.page?.items.length).toBe(2));
  rerender({ filter: { ...all, type: "product" } });
  expect(result.current.page).toBeUndefined();
  await waitFor(() =>
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "product", cursor: undefined }),
      expect.anything(),
    ),
  );
  expect(oldSignal.aborted).toBe(true);
});
