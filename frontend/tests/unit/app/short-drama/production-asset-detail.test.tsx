import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { mockFn } from "../../../test-mocks";
const read = mockFn();
jest.doMock("@/api/bible", () => ({ getBibleEntry: read }));
jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: ({ id }: { id: string }) => <span>图片 {id}</span>,
}));
jest.doMock("@/components/media/project-asset-dialog", () => ({
  ProjectAssetDialog: ({
    confirmLabel,
    onAdd,
  }: {
    confirmLabel: string;
    onAdd: (items: API.AssetSummary[]) => void;
  }) => (
    <button onClick={() => onAdd([{ id: "selected-picture" }])}>
      {confirmLabel}
    </button>
  ),
}));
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

it("同一造型共用的主图和三视图只预览一次，保留两种用途与其他参考图", async () => {
  read.mockResolvedValue({
    head: entry.head,
    current: {
      ...current,
      character: {
        looks: [
          {
            ...current.character.looks[1],
            description:
              "原文造型线索 “Robin puts on a red jacket”。待核对参考图。",
            references: [
              { role: "primary", media: { asset_id: "red", revision: 1 } },
              {
                role: "turnaround_sheet",
                media: { asset_id: "red", revision: 1 },
              },
              { role: "side", media: { asset_id: "other", revision: 1 } },
            ],
          },
        ],
      },
    },
  });
  mount();
  expect(await screen.findByText("主图 · 三视图")).toBeTruthy();
  expect(screen.getAllByText("图片 red")).toHaveLength(1);
  expect(screen.getByText("图片 other")).toBeTruthy();
  expect(screen.getByText("侧面")).toBeTruthy();
  expect(
    screen.getByText(/Robin puts on a red jacket/).textContent,
  ).not.toContain("待核对");
});

it.each(["location", "prop"] as const)(
  "为 %s 准备单张设定图时保留已核对版本的原文，不自动提交",
  async (kind) => {
    const item = { ...entry, name: "Hall", head: { ...entry.head, kind } };
    read.mockResolvedValue({
      head: item.head,
      current: {
        id: "v1",
        [kind]: { name: "Hall", description: "INT. HALL – DAY。内有「公告」" },
      },
    });
    const generate = mockFn();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AssetDetail
          owner="actor"
          pid="project"
          kind={kind}
          entry={item}
          episodes={[]}
          close={() => {}}
          generate={generate}
        />
      </SWRConfig>,
    );
    const action = await screen.findByRole("button", {
      name: "准备生成设定图",
    });
    expect(generate).not.toHaveBeenCalled();
    fireEvent.click(action);
    const arg = String(generate.mock.calls[0]?.[0]);
    expect(arg).toContain(
      "请为「Hall」生成一张" +
        (kind === "location" ? "场景" : "道具") +
        "设定图",
    );
    expect(arg).toContain("INT. HALL – DAY");
    expect(arg).not.toContain("「公告」");
    expect(generate).toHaveBeenCalledTimes(1);
  },
);

it.each(["location", "prop"] as const)(
  "只展示同版本 %s 的分集参考图，图像已绑定时禁止覆盖",
  async (kind) => {
    const head = { ...entry.head, kind, confirmed_version_id: "v1" };
    read.mockResolvedValue({
      head,
      current: { id: "v1", [kind]: { name: "Hall" } },
    });
    const adopt = mockFn();
    const ref = {
      episodeID: "ep",
      kind,
      entry_id: head.id,
      version_id: "v1",
      blocked: false,
    };
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AssetDetail
          owner="user"
          pid="project"
          kind={kind}
          entry={{ head, name: "Hall" }}
          episodes={[
            { id: "ep", seq_no: 5 },
            { id: "old", seq_no: 6 },
          ]}
          close={() => {}}
          library={{
            items: [
              { ...ref, image_id: "right", image_revision: 4 },
              { ...ref, episodeID: "old", version_id: "v0", image_id: "stale" },
            ],
            adopt,
          }}
        />
      </SWRConfig>,
    );
    expect(await screen.findByText("图片 right")).toBeTruthy();
    expect(screen.queryByText("图片 stale")).toBeNull();
    expect(screen.getByText("第 5 集 · 已采用参考图")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "选择项目参考图" })).toBeNull();
    expect(adopt).not.toHaveBeenCalled();
  },
);

it("同一场景用于多集时先选集，选择已核验的项目图片后才采用", async () => {
  const head = {
    ...entry.head,
    kind: "location" as const,
    confirmed_version_id: "v1",
  };
  read.mockResolvedValue({
    head,
    current: { id: "v1", location: { name: "Hall" } },
  });
  const ref = {
    episodeID: "ep1",
    kind: "location",
    entry_id: head.id,
    version_id: "v1",
    blocked: false,
  };
  const target = { ...ref, episodeID: "ep2" };
  const adopt = mockFn();
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssetDetail
        owner="user"
        pid="project"
        kind="location"
        entry={{ head, name: "Hall" }}
        episodes={[
          { id: "ep1", seq_no: 5 },
          { id: "ep2", seq_no: 6 },
        ]}
        close={() => {}}
        library={{ items: [ref, target], adopt }}
      />
    </SWRConfig>,
  );
  const picker = await screen.findByRole("combobox", {
    name: "参考图适用分集",
  });
  expect(screen.queryByRole("button", { name: "选择项目参考图" })).toBeNull();
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "第 6 集" }));
  fireEvent.click(screen.getByRole("button", { name: "选择项目参考图" }));
  expect(adopt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "采用为第 6 集参考图" }));
  expect(adopt).toHaveBeenCalledWith(target, { id: "selected-picture" });
});

it.each([
  ["location", "场景"],
  ["prop", "道具"],
] as const)("预览 %s 不建节点，只在选定后请求打开", async (kind, label) => {
  const source = { name: "Sky", head: { ...entry.head, kind } };
  read.mockResolvedValue({
    head: source.head,
    current: { id: "v1", [kind]: { name: "Sky", description: "来自原稿" } },
  });
  const open = mockFn();
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssetDetail
        owner="actor"
        pid="project"
        kind={kind}
        entry={source}
        episodes={[]}
        close={() => {}}
        openCanvas={open}
      />
    </SWRConfig>,
  );
  expect(await screen.findByText("来自原稿")).toBeTruthy();
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "在画布中打开" + label }));
  expect(open).toHaveBeenCalledTimes(1);
});

it.each(["location", "prop"] as const)(
  "有独立提示词的 %s 从详情复用画布入口，不再另起一轮生成对话",
  async (kind) => {
    const item = { ...entry, name: "Hall", head: { ...entry.head, kind } };
    read.mockResolvedValue({
      head: item.head,
      current: {
        id: "v1",
        [kind]: {
          name: "Hall",
          description: "原文的证据",
          prompt: "全景构图与柔光",
        },
      },
    });
    const openCanvas = mockFn(),
      generate = mockFn();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <AssetDetail
          owner="actor"
          pid="project"
          kind={kind}
          entry={item}
          episodes={[]}
          close={() => {}}
          openCanvas={openCanvas}
          generate={generate}
        />
      </SWRConfig>,
    );
    expect(await screen.findByText("原文的证据")).toBeTruthy();
    expect(screen.queryByText("准备生成设定图")).toBeNull();
    expect(screen.getByText(/可在画布中编辑提示词/)).toBeTruthy();
    expect(openCanvas).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /在画布中打开/ }));
    expect(generate).not.toHaveBeenCalled();
    expect(openCanvas).toHaveBeenCalledTimes(1);
  },
);

it("引用已确认的指定造型只带入该造型，不创建画布节点或下单", async () => {
  const head = { ...entry.head, confirmed_version_id: "v1" };
  read.mockResolvedValue({ head, current });
  const reference = jest.fn<(text: string) => boolean>(() => true);
  const close = jest.fn();
  const produce = jest.fn();
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssetDetail
        owner="actor"
        pid="project"
        kind="character"
        entry={{ ...entry, head }}
        lookID="second"
        episodes={[{ id: "episode", seq_no: 4 }]}
        close={close}
        onReference={reference}
        openCanvas={produce}
        onSheet={produce}
      />
    </SWRConfig>,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "引用「Red jacket」造型" }),
  );
  expect(reference).toHaveBeenCalledWith(
    "第 4 集 · 角色「Robin」的「Red jacket」造型（At the station.）",
  );
  expect(close).toHaveBeenCalledTimes(1);
  expect(produce).not.toHaveBeenCalled();
});
it("未确认、过期设定不可作为造型引用", async () => {
  read.mockResolvedValue({ head: entry.head, current });
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssetDetail
        owner="actor"
        pid="project"
        kind="character"
        entry={entry}
        episodes={[]}
        close={() => {}}
        onReference={() => true}
      />
    </SWRConfig>,
  );
  expect(await screen.findByText("At the station.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /引用.*造型/ })).toBeNull();
});
