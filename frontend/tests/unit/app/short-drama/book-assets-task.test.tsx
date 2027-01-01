import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { StrictMode, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { mockFn } from "../../../test-mocks";
import type {
  BookInput,
  BookTask,
  EpisodeResult,
} from "@/app/short-drama/book-assets";
const inspect = mockFn();
const analyze = mockFn();
const catalog = mockFn();
const library = mockFn();
const script = mockFn();
const refresh = mockFn();
const focusCanvas = mockFn();
const plan = mockFn();
const summaries = mockFn();
const insert = mockFn();
jest.doMock("@/api/agent", () => ({
  ...jest.requireActual<typeof import("@/api/agent")>("@/api/agent"),
  getAgentEpisodeProduction: plan,
}));
jest.doMock("@/api/bible", () => ({
  ...jest.requireActual<typeof import("@/api/bible")>("@/api/bible"),
  listBibleEntries: summaries,
  openLibraryAsset: insert,
}));
jest.doMock("@/components/billing/use-credit-wallet", () => ({
  useRefreshCreditWallet: () => refresh,
}));
jest.doMock("@/components/projects/use-refresh-definitions", () => ({
  useRefreshDefinitions: () => refresh,
}));
jest.doMock("@/lib/project-model-catalog", () => ({
  readProjectModelCatalog: catalog,
}));
jest.doMock("@/components/generation/model-picker", () => ({
  ModelPicker: ({
    models,
    onSelect,
  }: {
    models: API.ModelResponse[];
    onSelect: (m: API.ModelResponse) => void;
  }) => (
    <button disabled={!models[0]} onClick={() => onSelect(models[0]!)}>
      选择解析模型
    </button>
  ),
}));
jest.doMock("@/app/short-drama/book-assets", () => ({
  ...jest.requireActual<typeof import("@/app/short-drama/book-assets")>(
    "@/app/short-drama/book-assets",
  ),
  inspectBookTasks: inspect,
  analyzeBook: analyze,
}));
const { BookAssetsTask } =
  require("@/app/short-drama/book-assets-task") as typeof import("@/app/short-drama/book-assets-task");
const id = () => crypto.randomUUID();
const data = {
  pid: id(),
  canvas: id(),
  version: id(),
  owner: "creator",
  digest: "a".repeat(64),
  episodes: [{ id: id(), seq_no: 1 }],
  onScript: script,
  onLibrary: library,
  onProduced: focusCanvas,
};
const result: BookTask = {
  no: 1,
  canvas: data.canvas,
  sid: id(),
  rid: id(),
  cards: 2,
  currentReferences: 1,
  status: "已有引用",
  references: [{ entry_id: id(), kind: "character", version_id: id() }],
  review: [{ node: id(), kind: "prop", title: "腕表", reason: "道具归属" }],
};
function Panel({
  host = null,
  version = data.version,
}: {
  host?: HTMLElement | null;
  version?: string;
}) {
  const [open, setOpen] = useState(true);
  return (
    <BookAssetsTask
      {...data}
      version={version}
      open={open}
      onOpenChange={setOpen}
      inspector={host}
    />
  );
}
function mount(host?: HTMLElement, version?: string) {
  return render(
    <StrictMode>
      <SWRConfig
        value={{
          provider: () => new Map(),
          dedupingInterval: 0,
          shouldRetryOnError: false,
        }}
      >
        <Panel host={host} version={version} />
      </SWRConfig>
    </StrictMode>,
  );
}
const button = (name: RegExp | string) => screen.getByRole("button", { name });
beforeEach(() => {
  inspect.mockResolvedValue([]);
  catalog.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  jest.resetAllMocks();
});
it("未采用剧本时只展示去剧本的操作，不派发任务", () => {
  mount(undefined, "");
  fireEvent.click(button("前往剧本"));
  expect(script).toHaveBeenCalledTimes(1);
  expect(inspect).not.toHaveBeenCalled();
  expect(catalog).not.toHaveBeenCalled();
  expect(analyze).not.toHaveBeenCalled();
});
it("只读恢复，检查通过后仍需明确选模型；收起、展开都不重复派发", async () => {
  catalog.mockResolvedValue([
    {
      key: "planner",
      current_version: { id: id(), modes: ["text_to_text"] },
      current_price: { id: id() },
      capability: "text.generate",
      available: true,
      mode_availability: [{ mode: "text_to_text", available: true }],
    },
  ]);
  let finish!: () => void;
  analyze.mockImplementation(
    (input: BookInput, _: unknown, report: (rows: EpisodeResult[]) => void) =>
      new Promise<void>((resolve) => {
        input.activity?.({ kind: "verify", no: 1, count: 2 });
        finish = () => {
          report([
            { ...result, created: 1, linked: 1, review: result.review! },
          ]);
          resolve();
        };
      }),
  );
  mount();
  const start = await screen.findByRole("button", { name: "解析并开始制作" });
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(analyze).not.toHaveBeenCalled();
  expect((start as HTMLButtonElement).disabled).toBe(true);
  await waitFor(() =>
    expect((button("选择解析模型") as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(button("选择解析模型"));
  fireEvent.click(start);
  expect(analyze).toHaveBeenCalledTimes(1);
  const input = analyze.mock.calls[0]![0] as BookInput;
  expect(input.model).toBe("planner");
  expect(input.productionEpisodes).toEqual(new Set([data.episodes[0]!.id]));
  fireEvent.click(button("收起任务，返回对话"));
  expect(input.signal.aborted).toBe(false);
  fireEvent.click(button(/全剧拆解 ·/));
  expect(button("暂停派发")).toBeTruthy();
  expect(screen.getByText(/核对第 1 集的 2 项候选/)).toBeTruthy();
  expect(screen.queryByRole("group", { name: "已关联资产" })).toBeNull();
  await act(async () => finish());
  expect(button("角色 1")).toBeTruthy();
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(analyze).toHaveBeenCalledTimes(1);
  expect(input.signal.aborted).toBe(false);
});
it("恢复回执只提供不调用模型的补充关联，按要求展开详情和查看原文", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  try {
    inspect.mockResolvedValue([result]);
    mount(host);
    const trigger = await screen.findByRole("button", { name: /任务明细/ });
    expect(screen.queryByText("腕表")).toBeNull();
    expect(screen.queryByText("选择解析模型")).toBeNull();
    expect(catalog).not.toHaveBeenCalled();
    expect(analyze).not.toHaveBeenCalled();
    trigger.focus();
    fireEvent.click(trigger);
    const close = within(host).getByRole("button", { name: "收起明细" });
    expect(document.activeElement).toBe(close);
    expect(
      screen.queryByRole("button", { name: "核对「腕表」设定" }),
    ).toBeNull();
    fireEvent.click(button(/腕表.*道具归属/));
    expect(button("核对「腕表」设定")).toBeTruthy();
    fireEvent.keyDown(close, { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
    expect(within(host).queryByRole("region")).toBeNull();
    fireEvent.click(button("角色 1"));
    expect(library).toHaveBeenCalledWith("character");
    fireEvent.click(button("补充入库与关联"));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(analyze.mock.calls[0]![0]).toMatchObject({
      model: "",
      archiveRuns: new Map([[1, result.rid]]),
    });
  } finally {
    host.remove();
  }
});
it("读取不完整时阻止新解析，并允许重读", async () => {
  inspect.mockRejectedValueOnce(new Error("provider text"));
  mount();
  const retry = await screen.findByRole("button", { name: "核对已有任务" });
  expect(screen.queryByText(/provider text/)).toBeNull();
  expect(screen.queryByText("解析并开始制作")).toBeNull();
  fireEvent.click(retry);
  expect(
    await screen.findByRole("button", { name: "解析并开始制作" }),
  ).toBeTruthy();
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(analyze).not.toHaveBeenCalled();
});

it("引用存在但尚未核实全套候选，不能展示已核清或已结束的标题", async () => {
  inspect.mockResolvedValue([{ ...result, review: undefined }]);
  mount();
  expect(await screen.findByText(/1 集卡片未核实/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "资产已关联" })).toBeNull();
  expect(button("补充入库与关联")).toBeTruthy();
  expect(catalog).not.toHaveBeenCalled();
  expect(analyze).not.toHaveBeenCalled();
});

it("范围切换只改待确认内容，发送使用原稿完整边界及选中的分集 ID", async () => {
  const episodes = Array.from({ length: 60 }, (_, i) => ({
    id: id(),
    seq_no: i + 1,
    span_start: i * 110,
    span_end: i * 110 + 110,
  }));
  catalog.mockResolvedValue([
    {
      key: "planner",
      current_version: { id: id(), modes: ["text_to_text"] },
      current_price: { id: id() },
      capability: "text.generate",
      available: true,
      mode_availability: [{ mode: "text_to_text", available: true }],
    },
  ]);
  analyze.mockResolvedValue(undefined);
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <BookAssetsTask
        {...data}
        episodes={episodes}
        inspector={null}
        open
        onOpenChange={() => {}}
      />
    </SWRConfig>,
  );
  const g = await screen.findByRole("radiogroup", { name: "解析范围" });
  expect(g.querySelectorAll('[data-slot="field-description"]')).toHaveLength(3);
  fireEvent.click(
    screen.getByText("选择起始集和结束集，只解析这个范围内的分集。"),
  );
  expect(
    screen
      .getByRole("radio", { name: "指定范围" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "全部 60 集" }));
  expect(
    screen
      .getByRole("radio", { name: "全部 60 集" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  const choose = () => screen.getByRole("checkbox", { name: "解析后开始制作" });
  expect(choose().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(choose());
  expect(choose().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(screen.getByRole("radio", { name: "仅第 1 集" }));
  expect(choose().getAttribute("aria-checked")).toBe("false");
  expect((button("解析第 1 集并入库") as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("radio", { name: "指定范围" }));
  fireEvent.change(screen.getByLabelText("解析起始集"), {
    target: { value: "9" },
  });
  fireEvent.change(screen.getByLabelText("解析结束集"), {
    target: { value: "19" },
  });
  expect(screen.getByText(/共 11 集/)).toBeTruthy();
  await waitFor(() =>
    expect((button("选择解析模型") as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(button("选择解析模型"));
  expect(analyze).not.toHaveBeenCalled();
  fireEvent.click(choose());
  fireEvent.click(button("解析第 9–19 集并开始制作"));
  await waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
  const scope = analyze.mock.calls[0]![0] as BookInput;
  expect(scope.episodes).toEqual(episodes);
  expect(scope.selectedEpisodes).toEqual(
    episodes.slice(8, 19).map((e) => e.id),
  );
  expect(scope.productionEpisodes).toEqual(new Set(scope.selectedEpisodes));
  expect(scope.model).toBe("planner");
});

function prepareProduction() {
  const ref = result.references![0]!;
  const prop = { kind: "prop", entry_id: id(), version_id: id() };
  const refs = [ref, prop];
  const linked = {
    episode_id: data.episodes[0]!.id,
    canvas_id: data.canvas,
    scenes: [{}],
    definitions: refs,
  };
  const entries = refs.map((r) => ({
    head: {
      kind: r.kind,
      id: r.entry_id,
      current_version_id: r.version_id,
      confirmed_version_id: r.version_id,
      revision: 3,
      project_id: data.pid,
    },
  }));
  inspect.mockResolvedValue([
    { ...result, currentReferences: 2, references: [...refs, ref] },
  ]);
  plan.mockResolvedValue(linked);
  summaries.mockImplementation(({ kind }: { kind: string }) => ({
    entries: entries.filter((e) => e.head.kind === kind),
  }));
  return { ref, prop, linked, entries };
}
it("只有明确开始制作的分集可在关联后加入画布。未选、越界与补关联均不写入", async () => {
  const { ref, prop, linked } = prepareProduction();
  const { placeParsedAssets } =
    require("@/app/short-drama/book-assets") as typeof import("@/app/short-drama/book-assets");
  const input = {
    pid: data.pid,
    canvas: data.canvas,
    signal: new AbortController().signal,
    productionEpisodes: new Set([linked.episode_id]),
  };
  await placeParsedAssets(
    { ...input, productionEpisodes: undefined },
    linked.episode_id,
    [ref],
  );
  await placeParsedAssets(input, id(), [ref]);
  await placeParsedAssets(
    { ...input, archiveRuns: new Map([[1, id()]]) },
    linked.episode_id,
    [ref],
  );
  expect(plan).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
  insert.mockResolvedValueOnce({
    ...ref,
    revision: 3,
    canvas_ids: [data.canvas],
  });
  await placeParsedAssets(input, linked.episode_id, [ref, ref]);
  expect(insert).toHaveBeenCalledTimes(1);
  expect(insert.mock.calls[0]?.[0]).toMatchObject({ id: ref.entry_id });
  plan.mockResolvedValueOnce({ ...linked, definitions: [ref] });
  await expect(
    placeParsedAssets(input, linked.episode_id, [ref, prop]),
  ).rejects.toThrow("分集已关联");
  expect(insert).toHaveBeenCalledTimes(1);
});
it("核对不自动写入，按集制作只将已关联的版本去重加入画布", async () => {
  const { ref, prop } = prepareProduction();
  const target = id();
  insert
    .mockResolvedValueOnce({ ...ref, revision: 3, canvas_ids: [target] })
    .mockResolvedValueOnce({ ...prop, revision: 3, canvas_ids: [target] });
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "开始制作" }));
  expect(screen.getByRole("combobox", { name: "制作分集" })).toBeTruthy();
  expect(insert).not.toHaveBeenCalled();
  expect(plan).not.toHaveBeenCalled();
  const join = button("将 2 项加入画布");
  fireEvent.click(join);
  fireEvent.click(join);
  fireEvent.click(await screen.findByRole("button", { name: "查看画布" }));
  expect(focusCanvas).toHaveBeenCalledWith(target);
  expect(insert).toHaveBeenCalledTimes(2);
  expect(plan).toHaveBeenCalledTimes(1);
  expect(insert).toHaveBeenNthCalledWith(
    1,
    { pid: data.pid, kind: "character", id: ref.entry_id },
    { canvas_id: data.canvas, expected_revision: 3 },
    expect.anything(),
  );
  expect(analyze).not.toHaveBeenCalled();
});
it("分集需要复核、关联被替换或最后一项改版时，整组都不应开始写入", async () => {
  const { linked, entries } = prepareProduction();
  plan
    .mockResolvedValueOnce({ ...linked, needs_review: true })
    .mockResolvedValueOnce({
      ...linked,
      definitions: linked.definitions.slice(0, 1),
    });
  entries[1]!.head.current_version_id = id();
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "开始制作" }));
  for (let i = 1; i <= 3; i++) {
    fireEvent.click(button("将 2 项加入画布"));
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(i));
    await screen.findByText(/分集或资产已变化/);
    expect(insert).not.toHaveBeenCalled();
  }
  expect(analyze).not.toHaveBeenCalled();
});

it("读取剧本和分集期间、暂时不可用时都不能提示用户重新采用或派发", () => {
  const retry = mockFn();
  const panel = (loading: boolean) => (
    <BookAssetsTask
      {...data}
      open
      onOpenChange={() => {}}
      inspector={null}
      sourceRead={loading ? "loading" : retry}
    />
  );
  const screenView = render(panel(true));
  expect(screen.getByText("正在读取剧本与分集…")).toBeTruthy();
  expect(screen.queryByText(/请先采用剧本/)).toBeNull();
  screenView.rerender(panel(false));
  expect(screen.queryByText(/请先采用剧本/)).toBeNull();
  fireEvent.click(button("重新读取剧本与分集"));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(inspect).not.toHaveBeenCalled();
  expect(catalog).not.toHaveBeenCalled();
  expect(analyze).not.toHaveBeenCalled();
});
