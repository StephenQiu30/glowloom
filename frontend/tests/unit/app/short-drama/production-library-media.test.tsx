import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { mockFn } from "../../../test-mocks";

const list = mockFn();
jest.doMock("@/api/media", () => ({ listMediaAssets: list }));
const { useProductionLibraryMedia } =
  require("@/app/short-drama/use-production-library-media") as typeof import("@/app/short-drama/use-production-library-media");

afterEach(() => {
  cleanup();
  list.mockReset();
});

it("已保存的导演台拍摄刷新当前资产库，已有图片和不可用引用不循环刷新", async () => {
  const projectID = crypto.randomUUID();
  const image = {
    id: crypto.randomUUID(),
    kind: "image",
    project_id: projectID,
  };
  const old = { id: crypto.randomUUID(), kind: "image", project_id: projectID };
  const cache = new Map();
  list
    .mockResolvedValueOnce({ items: [old] })
    .mockResolvedValue({ items: [old, image] });
  const initial: API.NodeDTO[] = [];
  const { result, rerender } = renderHook(
    (nodes) => useProductionLibraryMedia("qa/space", projectID, true, nodes),
    {
      initialProps: initial,
      wrapper: ({ children }: { children: ReactNode }) => (
        <SWRConfig value={{ provider: () => cache }}>{children}</SWRConfig>
      ),
    },
  );
  await waitFor(() => expect(result.current.data).toEqual([old]));
  rerender([{ media_ref: { asset_id: old.id } }]);
  expect(list).toHaveBeenCalledTimes(1);
  const director: API.NodeDTO = {
    node_type: "director",
    config: {
      director: {
        workspaces: {
          static: { shots: [{ screenshots: [{ asset_id: image.id }] }] },
        },
      },
    },
  };
  rerender([director]);
  await waitFor(() => expect(result.current.data).toEqual([old, image]));
  expect(list).toHaveBeenCalledTimes(2);
  const unavailable: API.NodeDTO = {
    media_ref: { asset_id: crypto.randomUUID() },
  };
  rerender([director, unavailable]);
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  await waitFor(() => expect(result.current.isValidating).toBe(false));
  rerender([unavailable, director]);
  expect(list).toHaveBeenCalledTimes(3);
});
