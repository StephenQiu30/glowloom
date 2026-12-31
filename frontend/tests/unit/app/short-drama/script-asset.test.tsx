import { expect, it, jest, afterEach } from "@jest/globals";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
jest.doMock("@/app/short-drama/script-episode-reader", () => ({
  EpisodeBody: ({ episode }: { episode: API.Episode }) => <p>{episode.id}</p>,
}));
const { ScriptAsset } =
  require("@/app/short-drama/script-asset") as typeof import("@/app/short-drama/script-asset");
afterEach(cleanup);
it("画布一次仅读一集，保留实际集号并从相同分集打开原文", () => {
  const open = jest.fn();
  render(
    <ScriptAsset
      title="航班"
      episodes={[
        { id: "one", seq_no: 1, title: "## EPISODE 1" },
        { id: "three", seq_no: 3, title: "## EPISODE 3 风暴" },
      ]}
      scope={["owner", "p", "v"]}
      adopted
      open={open}
      close={() => {}}
    />,
  );
  expect(screen.getByText("one")).toBeTruthy();
  expect(screen.getByText(/第 1 集.*EPISODE 1/)).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "three" },
  });
  expect(screen.queryByText("one")).toBeNull();
  expect(screen.getByText(/第 3 集.*风暴/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开剧本原文" }));
  expect(open).toHaveBeenCalledWith("three");
});

it("没有正式分集时保留草稿入口，不读取旧版分集", () => {
  const open = jest.fn();
  render(
    <ScriptAsset
      title="航班"
      episodes={[]}
      scope={["owner", "p", "draft"]}
      adopted={false}
      open={open}
      close={() => {}}
    />,
  );
  expect(screen.getByText(/剧本草稿/)).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "打开剧本原文" }));
  expect(open).toHaveBeenCalledWith(undefined);
});
it("画布目录能搜索项目剧本，选择后收起目录并显示预览", () => {
  const { AssetTree } =
    require("@/app/short-drama/asset-tree") as typeof import("@/app/short-drama/asset-tree");
  const show = jest.fn();
  render(
    <AssetTree
      locked={false}
      focus={() => {}}
      script={{ title: "航班", show }}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "打开资产库" }));
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "车站" } });
  expect(screen.queryByText(/航班/)).toBeNull();
  fireEvent.change(search, { target: { value: "航班" } });
  fireEvent.click(screen.getByRole("button", { name: /剧本 · 航班/ }));
  expect(show).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("searchbox")).toBeNull();
});
