import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { SWRConfig } from "swr";
import { mockFn } from "../../../test-mocks";
const read = mockFn();
jest.doMock("@/api/bible", () => ({ listBibleEntries: read }));
const { ProductionStart } =
  require("@/app/short-drama/production-start") as typeof import("@/app/short-drama/production-start");

afterEach(() => {
  cleanup();
  read.mockReset();
});
function start() {
  const onLibrary = jest.fn(),
    onBook = jest.fn();
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ProductionStart
        owner="test"
        projectID="p"
        onLibrary={onLibrary}
        onBook={onBook}
      />
    </SWRConfig>,
  );
  return { onLibrary, onBook };
}

it("空画布按本项目确认版本分页计数，查看分类和关闭都不会启动解析", async () => {
  const head = {
    project_id: "p",
    kind: "character",
    confirmed_version_id: "v1",
    current_version_id: "v1",
  };
  read.mockImplementation(
    async ({ kind, cursor }: { kind: string; cursor?: string }) =>
      kind !== "character"
        ? { entries: [] }
        : cursor
          ? { entries: [{ head: { ...head, id: "c2" } }] }
          : {
              entries: [
                { head: { ...head, id: "c1" } },
                { head: { ...head, id: "c1" } },
                { head: { ...head, id: "other", project_id: "other" } },
                { head: { ...head, id: "draft", current_version_id: "v2" } },
                { head: { ...head, id: "removed", deleted: true } },
                { head: { ...head, id: "old", redirect_id: "c2" } },
              ],
              next_cursor: "page2",
            },
  );
  const { onLibrary, onBook } = start();
  expect(screen.queryByText("全剧拆解")).toBeNull();
  const character = await screen.findByRole("button", { name: "角色 2" });
  expect(read).toHaveBeenCalledTimes(4);
  expect(screen.queryByText("场景 0")).toBeNull();
  expect(onLibrary).not.toHaveBeenCalled();
  fireEvent.click(character);
  expect(onLibrary).toHaveBeenCalledWith("character");
  fireEvent.click(screen.getByRole("button", { name: "关闭资产引导" }));
  expect(screen.queryByText("从资产库开始制作")).toBeNull();
  expect(onBook).not.toHaveBeenCalled();
});
it("已读到空库才提供拆解入口，仅打开助手", async () => {
  read.mockResolvedValue({ entries: [] });
  const { onLibrary, onBook } = start();
  const button = await screen.findByRole("button", { name: "全剧拆解" });
  expect(onBook).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(onBook).toHaveBeenCalledTimes(1);
  expect(onLibrary).not.toHaveBeenCalled();
});
it("加载失败允许重读，不用错误的空计数诱导重新拆解", async () => {
  read.mockRejectedValue(new Error("offline"));
  const { onBook } = start();
  const retry = await screen.findByRole("button", { name: "重新加载" });
  expect(screen.queryByText("全剧拆解")).toBeNull();
  read.mockResolvedValue({ entries: [] });
  fireEvent.click(retry);
  expect(await screen.findByRole("button", { name: "全剧拆解" })).toBeTruthy();
  expect(onBook).not.toHaveBeenCalled();
});

it("同名不同类的节点按项目身份区分，未启用时不拉取，读取中不回退到角色", async () => {
  const { useProductionNodeKinds } =
    require("@/components/projects/use-production-entries") as typeof import("@/components/projects/use-production-entries");
  function View({ active }: { active: boolean }) {
    const types = useProductionNodeKinds("owner", "p", active);
    return (
      <span>
        {types === null
          ? "待核对"
          : !types
            ? "未启用"
            : [
                types.get("room"),
                types.get("key"),
                types.get("guest") ?? "普通主体",
              ].join("/")}
      </span>
    );
  }
  read.mockImplementation(async ({ kind }: { kind: string }) => ({
    entries: [
      {
        name: "NODE",
        head: {
          kind,
          id: kind === "prop" ? "key" : kind === "location" ? "room" : "role",
          project_id: "p",
        },
      },
      { name: "NODE", head: { kind, id: "guest", project_id: "q" } },
    ],
  }));
  const provider = () => new Map();
  const show = (active: boolean) => (
    <SWRConfig value={{ provider }}>
      <View active={active} />
    </SWRConfig>
  );
  const v = render(show(false));
  expect(read).not.toHaveBeenCalled();
  v.rerender(show(true));
  expect(screen.getByText("待核对")).toBeTruthy();
  expect(await screen.findByText("location/prop/普通主体")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
});
