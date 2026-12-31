import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { mockFn } from "../../../test-mocks";
const read = mockFn();
jest.doMock("@/api/bible", () => ({ getBibleEntry: read }));
const { AssetDetail } =
  require("@/app/short-drama/production-asset-detail") as typeof import("@/app/short-drama/production-asset-detail");
const entry = {
  name: "Robin",
  head: {
    id: "role",
    project_id: "project",
    kind: "character",
    current_version_id: "v1",
    revision: 1,
  },
} as API.Summary;
const current = {
  id: "v1",
  character: {
    looks: [
      { id: "first", name: "默认造型" },
      {
        id: "second",
        name: "Red jacket",
        description: "At the station.",
        applies_to: [{ episode_id: "episode" }],
      },
    ],
  },
};
afterEach(() => {
  cleanup();
  read.mockReset();
});
function mount() {
  const sheet = mockFn();
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssetDetail
        owner="actor"
        pid="project"
        kind="character"
        entry={entry}
        lookID="second"
        episodes={[{ id: "episode", seq_no: 4 }]}
        close={() => {}}
        onSheet={sheet}
      />
    </SWRConfig>,
  );
  return sheet;
}
it("展开造型只展示所选版本的原句和适用集数，打开后才可进入三视图", async () => {
  read.mockResolvedValue({ head: entry.head, current });
  const sheet = mount();
  expect(await screen.findByText("At the station.")).toBeTruthy();
  expect(screen.getByText(/第 4 集/)).toBeTruthy();
  expect(screen.queryByText("默认造型")).toBeNull();
  expect(sheet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "角色三视图" }));
  expect(sheet).toHaveBeenCalledTimes(1);
});
it("详情版本改变时不展示旧造型，也不允许继续生成", async () => {
  read.mockResolvedValue({
    head: entry.head,
    current: { ...current, id: "v2" },
  });
  mount();
  expect(await screen.findByText(/设定已变化/)).toBeTruthy();
  expect(screen.queryByText("At the station.")).toBeNull();
  expect(screen.queryByRole("button", { name: "角色三视图" })).toBeNull();
});

it("打开角色仅预览，选择造型后再显式进入对应三视图或画布", async () => {
  read.mockResolvedValue({ head: entry.head, current });
  const open = mockFn();
  const sheet = mockFn();
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssetDetail
        owner="actor"
        pid="project"
        kind="character"
        entry={entry}
        episodes={[{ id: "episode", seq_no: 4 }]}
        close={() => {}}
        onSheet={sheet}
        openCanvas={open}
      />
    </SWRConfig>,
  );
  expect(await screen.findByText("Red jacket")).toBeTruthy();
  expect(screen.getByRole("button", { name: "在画布中打开角色" })).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  expect(sheet).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: "为「Red jacket」准备三视图" }),
  );
  expect(sheet).toHaveBeenCalledWith("second");
  expect(open).not.toHaveBeenCalled();
});
