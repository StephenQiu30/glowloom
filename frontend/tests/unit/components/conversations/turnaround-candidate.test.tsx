import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { SWRConfig } from "swr";
import type { Task } from "@/components/generation/contracts";
import { mockFn } from "../../../test-mocks";
const read = mockFn(),
  adopt = mockFn(),
  existing = mockFn(),
  entry = mockFn();
jest.doMock("@/api/agent", () => ({
  getCharacterTurnaround: read,
  adoptCharacterTurnaround: adopt,
  bindCharacterImage: existing,
}));
jest.doMock("@/api/bible", () => ({ getBibleEntry: entry }));
jest.doMock("@/components/media/project-media", () => ({
  ProjectMediaPreview: () => <div>预览整图</div>,
}));
const { readOperationBatch } =
  require("@/components/conversations/conversation-state") as typeof import("@/components/conversations/conversation-state");
const { TurnaroundCandidate, TurnaroundResults } =
  require("@/components/conversations/turnaround-candidate") as typeof import("@/components/conversations/turnaround-candidate");
const { ThreadReceipts, usePublishReceipt } =
  require("@/components/generation/thread-receipts") as typeof import("@/components/generation/thread-receipts");
const { CharacterTurnaround, BatchTurnaround } =
  require("@/app/short-drama/character-turnaround") as typeof import("@/app/short-drama/character-turnaround");
const id = (n: number) => "50000000-0000-4000-8000-00000000000" + n;
const params = { pid: id(1), sid: id(2), rid: id(3) };
const target = {
  entry_id: id(4),
  version_id: id(5),
  expected_revision: 2,
  look_id: id(6),
};
const image = { asset_id: id(7), asset_revision: 3 };
const ready = {
  status: "candidate",
  target,
  output_id: id(8),
  operation_id: id(9),
  image,
};
const saved = { ...ready, status: "adopted", confirmed_version_id: id(2) };
const head = {
  kind: "character",
  id: target.entry_id,
  current_version_id: target.version_id,
  confirmed_version_id: target.version_id,
  revision: target.expected_revision,
  project_id: params.pid,
} as const;
const detail = {
  head,
  current: {
    id: target.version_id,
    character: {
      name: "阿禾",
      looks: [
        { name: "雨天", id: id(6) },
        { name: "夏日", id: id(9) },
      ],
    },
  },
};
function show(writable = true) {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <TurnaroundCandidate
        params={params}
        owner="actor/scope"
        target={target}
        writable={writable}
        shownOrders={[ready.operation_id]}
      />
    </SWRConfig>,
  );
}
function choose() {
  entry.mockResolvedValue(detail);
  const generate = mockFn(),
    close = mockFn();
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <CharacterTurnaround
        owner="actor/scope"
        projectID={params.pid}
        entry={{ name: "阿禾", head }}
        images={[
          {
            id: image.asset_id,
            revision: 3,
            file_name: "雨.png",
            kind: "image",
            project_id: params.pid,
          },
          {
            id: id(9),
            revision: 1,
            file_name: "越界.png",
            kind: "image",
            project_id: id(3),
          },
        ]}
        close={close}
        generate={generate}
        refresh={mockFn()}
      />
    </SWRConfig>,
  );
  return { generate, close };
}
afterEach(() => {
  cleanup();
  jest.resetAllMocks();
});
function ResultStatus({ task }: { task: Task }) {
  usePublishReceipt(task, false);
  return null;
}
function withOrder(
  status: Task["status"],
  order = ready.operation_id,
  project = params.pid,
) {
  return (
    <SWRConfig value={{ provider: () => new Map(), isVisible: () => false }}>
      <ThreadReceipts projectID={params.pid}>
        <ResultStatus task={{ id: order, project_id: project, status }} />
        <TurnaroundCandidate
          params={params}
          owner="actor/scope"
          target={target}
          writable
          shownOrders={[ready.operation_id]}
        />
      </ThreadReceipts>
    </SWRConfig>
  );
}
it("同单图片完成后即使页面在后台也回读三视图，不自动采用或重下单", async () => {
  read
    .mockResolvedValueOnce({
      status: "submitted",
      target,
      operation_id: ready.operation_id,
    })
    .mockResolvedValue(ready);
  const { rerender } = render(withOrder("submitted"));
  await screen.findByRole("region", { name: "角色三视图" });
  rerender(withOrder("completed", id(2)));
  rerender(withOrder("completed", ready.operation_id, id(3)));
  rerender(withOrder("ingesting"));
  expect(read).toHaveBeenCalledTimes(1);
  rerender(withOrder("completed"));
  await screen.findByRole("button", { name: "采用三视图" });
  rerender(withOrder("completed"));
  expect(read).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenLastCalledWith(params);
  expect(adopt).not.toHaveBeenCalled();
  expect(screen.queryByText("预览整图")).toBeNull();
});
it("终态只触发一次核对，目标版本不符不得开放采用", async () => {
  read
    .mockResolvedValueOnce({
      status: "succeeded",
      target,
      operation_id: ready.operation_id,
    })
    .mockResolvedValue({ ...ready, target: { ...target, look_id: id(9) } });
  render(withOrder("completed"));
  await screen.findByRole("alert");
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "采用三视图" })).toBeNull();
  expect(adopt).not.toHaveBeenCalled();
});
it("三视图沿用生成任务处理状态，接收后继续查到候选即停止", async () => {
  jest.useFakeTimers();
  try {
    read
      .mockResolvedValueOnce({
        status: "succeeded",
        target,
        operation_id: ready.operation_id,
      })
      .mockResolvedValue(ready);
    show();
    await screen.findByText(/正在处理结果/);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(5200);
    });
    expect(screen.getByRole("button", { name: "采用三视图" })).toBeTruthy();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(16000);
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(adopt).not.toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});
it("重开订单只认原图，丢失采用回执后仅回读", async () => {
  read.mockResolvedValueOnce(ready).mockResolvedValueOnce(saved);
  adopt.mockRejectedValueOnce(new Error("lost"));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "采用三视图" }));
  fireEvent.click(await screen.findByRole("button", { name: "核对原任务" }));
  await screen.findByText("三视图已写入角色新版本。");
  expect(adopt).toHaveBeenCalledTimes(1);
  expect(adopt).toHaveBeenCalledWith(params, image);
  expect(screen.queryByText("预览整图")).toBeNull();
});
it("错位版本不展示候选，也不允许采用", async () => {
  read.mockResolvedValue({
    ...ready,
    target: { ...target, version_id: id(9) },
  });
  show();
  await screen.findByRole("alert");
  expect(screen.queryByRole("button", { name: "采用三视图" })).toBeNull();
});
it("只读会话无法采用候选", async () => {
  read.mockResolvedValue(ready);
  show(false);
  await screen.findByRole("region", { name: "角色三视图" });
  expect(screen.queryByRole("button", { name: "采用三视图" })).toBeNull();
});
it("多造型先明确目标，准备生成只填入新会话", async () => {
  const { generate } = choose();
  const choices = await screen.findByLabelText("目标造型");
  const prepare = screen.getByRole("button", { name: "准备生成" });
  expect(prepare.hasAttribute("disabled")).toBe(true);
  fireEvent.change(choices, { target: { value: id(6) } });
  fireEvent.click(prepare);
  expect(generate).toHaveBeenCalledWith(expect.stringContaining("雨天"), {
    label: "阿禾 · 雨天",
    target,
  });
  expect(existing).not.toHaveBeenCalled();
});
it("直接采用已有图按选中角色和媒体修订提交", async () => {
  existing.mockResolvedValue(saved);
  const { generate, close } = choose();
  fireEvent.change(await screen.findByLabelText("目标造型"), {
    target: { value: id(6) },
  });
  expect(screen.queryByText("越界.png")).toBeNull();
  fireEvent.change(screen.getByLabelText("已有三视图"), {
    target: { value: image.asset_id },
  });
  await screen.findByText("预览整图");
  fireEvent.click(screen.getByRole("button", { name: "采用并确认" }));
  await screen.findByRole("dialog");
  expect(existing.mock.calls[0]![0]).toEqual({
    pid: params.pid,
    cid: target.entry_id,
  });
  expect(existing.mock.calls[0]![1]).toEqual({
    ...image,
    version_id: id(5),
    expected_revision: 2,
    look_id: id(6),
  });
  expect(close).toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
});

const other = {
  expected_revision: target.expected_revision,
  entry_id: id(2),
  version_id: id(3),
};
it("在本集依次勾选两名角色，禁用未确认版本，不替用户全选或提交", async () => {
  const generate = mockFn();
  const opts = [
    {
      entry: { name: "阿禾", head },
      current: true,
      looks: [
        ...detail.current.character.looks,
        { name: "雪景", id: id(1), applies_to: [{ episode_id: id(4) }] },
      ],
    },
    {
      entry: {
        name: "何蔚",
        head: {
          ...head,
          id: id(2),
          current_version_id: id(3),
          confirmed_version_id: id(3),
        },
      },
      current: true,
      looks: [],
    },
    {
      entry: {
        name: "未定稿",
        head: { ...head, id: id(7), confirmed_version_id: id(4) },
      },
      current: true,
      looks: [],
    },
    {
      entry: { name: "未载入", head: { ...head, id: id(8) } },
      current: false,
      looks: [],
    },
    {
      entry: {
        name: "道具",
        head: { ...head, kind: "prop" as const, id: id(1) },
      },
      current: true,
      looks: [],
    },
  ];
  render(
    <BatchTurnaround
      projectID={params.pid}
      episodeID={id(6)}
      choices={opts}
      generate={generate}
    />,
  );
  fireEvent.click(screen.getByText("批量生成"));
  const check = (name: string) => screen.getByRole("checkbox", { name });
  expect(screen.queryByText("道具")).toBeNull();
  fireEvent.click(check("未定稿"));
  fireEvent.click(check("未载入"));
  expect(screen.getByText("准备生成（0）").hasAttribute("disabled")).toBe(true);
  fireEvent.click(check("何蔚"));
  fireEvent.click(check("阿禾"));
  const prepare = screen.getByText("准备生成（2）");
  expect(prepare.hasAttribute("disabled")).toBe(true);
  expect(screen.queryByText("雪景")).toBeNull();
  fireEvent.change(screen.getByLabelText("阿禾的造型"), {
    target: { value: id(6) },
  });
  fireEvent.click(prepare);
  expect(generate).toHaveBeenCalledWith(
    expect.stringContaining("何蔚、阿禾 · 雨天"),
    { target: [other, target], label: "何蔚、阿禾 · 雨天" },
  );
  expect(adopt).not.toHaveBeenCalled();
  expect(existing).not.toHaveBeenCalled();
});
it("确认前角色变更不会静默换成新版本", () => {
  const generate = mockFn();
  const panel = (revision: number) => (
    <BatchTurnaround
      projectID={params.pid}
      choices={[
        {
          entry: { name: "阿禾", head: { ...head, revision } },
          current: true,
          looks: [],
        },
      ]}
      generate={generate}
    />
  );
  const { rerender } = render(panel(2));
  fireEvent.click(screen.getByText("批量生成"));
  fireEvent.click(screen.getByRole("checkbox", { name: "阿禾" }));
  rerender(panel(3));
  fireEvent.click(screen.getByText("准备生成（1）"));
  expect(screen.getByRole("alert").textContent).toContain("角色设定已更新");
  expect(generate).not.toHaveBeenCalled();
});
it("批次逐人展示原图且采用只发回匹配的角色", async () => {
  read
    .mockResolvedValueOnce({
      ...ready,
      target: other,
      character_title: "何蔚",
      operation_id: id(4),
    })
    .mockResolvedValueOnce({ ...ready, character_title: "阿禾" });
  adopt.mockResolvedValue(saved);
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <TurnaroundResults
        params={params}
        owner="actor/scope"
        manifest={[other, target]}
        writable
      />
    </SWRConfig>,
  );
  await screen.findByText("第 2 项 · 阿禾");
  expect(screen.getAllByText("预览整图")).toHaveLength(2);
  expect(read.mock.calls.map(([p]) => p)).toEqual([
    { ...params, entry_id: id(2) },
    { ...params, entry_id: id(4) },
  ]);
  fireEvent.click(screen.getAllByText("采用三视图")[1]!);
  await screen.findByText("三视图已写入角色新版本。");
  expect(adopt.mock.calls).toEqual([[{ ...params, entry_id: id(4) }, image]]);
  expect(screen.getAllByText("采用三视图")).toHaveLength(1);
});
it("角色清单重复、混入普通任务或调换目标时不给操作入口", async () => {
  const rows = (targets: unknown[]) =>
    targets.map((pin, i) => ({
      operation_id: id(3 + i),
      model_key: "image",
      mode: "text2image",
      final_prompt: "正侧背",
      price_version: "v",
      canvas_revision: 0,
      quote_micros: 4,
      ...(pin
        ? { character_turnaround: pin, character_title: ["阿禾", "何蔚"][i] }
        : {}),
    }));
  const parse = (pins: unknown[]) =>
    readOperationBatch({
      proposal_id: id(1),
      candidate_hash: "hash",
      quote_micros: 8,
      budget_micros: 8,
      candidate: {
        kind: "operation_batch",
        batch_id: id(2),
        canvas_revision: 0,
        total_micros: 8,
        items: rows(pins),
      },
    });
  expect(parse([target, other])?.items.map((i) => i.characterTitle)).toEqual([
    "阿禾",
    "何蔚",
  ]);
  expect(parse([target, target])).toBeUndefined();
  expect(parse([target, null])).toBeUndefined();
  expect(parse([target, { ...other, expected_revision: 0 }])).toBeUndefined();
  const list = (manifest: unknown) => (
    <TurnaroundResults
      params={params}
      manifest={manifest}
      owner="actor2/scope"
      writable
    />
  );
  const { rerender } = render(list([other, other]));
  expect(read).not.toHaveBeenCalled();
  read
    .mockResolvedValueOnce({ ...ready, target: other })
    .mockResolvedValueOnce(ready);
  rerender(list([target, other]));
  await screen.findAllByText("角色设定与原单不一致。");
  expect(screen.queryByText("采用三视图")).toBeNull();
});
