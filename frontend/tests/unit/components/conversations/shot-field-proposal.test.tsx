import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
const api = (() => ({
  getAgentShotField: mockFn(),
  decideAgentShotField: mockFn(),
}))();
jest.doMock("@/api/agent", () => api);
const { render, findFeedback } =
  require("../../../feedback") as typeof import("../../../feedback");
const { ShotFieldProposal } =
  require("@/components/conversations/shot-field-proposal") as typeof import("@/components/conversations/shot-field-proposal");
const { RequestError } =
  require("@/lib/request") as typeof import("@/lib/request");
const id = "10000000-0000-4000-8000-000000000001";
const snapshot = {
  session_id: id,
  root_run_id: id,
  events: [
    {
      event_type: "run.completed",
      payload: {
        shot_field_proposal: {
          id,
          change: {
            canvas_id: id,
            node_id: id,
            shot_id: id,
            field: "framing",
            before: "全景",
            after: "近景",
          },
        },
      },
    },
  ],
} satisfies Pick<API.RunSnapshot, "events" | "root_run_id" | "session_id">;
function show(
  input: Pick<
    API.RunSnapshot,
    "events" | "root_run_id" | "session_id"
  > = snapshot,
) {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ShotFieldProposal snapshot={input} projectID={id} writable />
    </SWRConfig>,
  );
}
afterEach(() => {
  cleanup();
  resetTestMocks();
});
it("采用响应丢失后，读取原决定恢复完成状态，重开保留相同修订", async () => {
  let stored: API.ShotFieldDecision = { proposal_id: id, status: "pending" };
  api.getAgentShotField.mockImplementation(async () => stored);
  api.decideAgentShotField.mockImplementation(async () => {
    stored = {
      proposal_id: id,
      status: "adopted",
      content_revision: "12",
      commit_seq: "7",
    };
    throw new Error("timeout");
  });
  const page = show();
  fireEvent.click(await screen.findByRole("button", { name: "采用修改" }));
  expect((await screen.findByText("已采用")).title).toBe("画布修订 12");
  page.unmount();
  show();
  expect((await screen.findByText("已采用")).title).toBe("画布修订 12");
  expect(api.decideAgentShotField).toHaveBeenCalledTimes(1);
});
it("同字段冲突时保留建议并允许放弃", async () => {
  api.getAgentShotField.mockResolvedValue({
    proposal_id: id,
    status: "pending",
  });
  api.decideAgentShotField
    .mockRejectedValueOnce(new RequestError("conflict", 409))
    .mockResolvedValueOnce({ proposal_id: id, status: "discarded" });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "采用修改" }));
  expect(await findFeedback()).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "放弃建议" }));
  await waitFor(() => expect(screen.getByText("已放弃")).toBeTruthy());
});

function batch() {
  const p = snapshot.events[0].payload.shot_field_proposal;
  return ["远景", "近景", "中景", "特写"].map((after, i) => {
    const uid = id.slice(0, -1) + String(i + 1);
    return {
      id: uid,
      change: { ...p.change, after, node_id: uid, shot_id: uid },
    };
  });
}
function group(items: ReturnType<typeof batch>) {
  return {
    ...snapshot,
    events: [
      { event_type: "run.completed", payload: { shot_field_proposals: items } },
    ],
  };
}
it("四镜各自定位与决定，采用第三项不会改变其他三项", async () => {
  const items = batch();
  api.getAgentShotField.mockImplementation(
    async ({ proposal }: API.getAgentShotFieldParams) => ({
      proposal_id: proposal,
      status: "pending",
    }),
  );
  api.decideAgentShotField.mockResolvedValue({
    proposal_id: items[2].id,
    status: "adopted",
    content_revision: "24",
    commit_seq: "27",
  });
  show(group(items));
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: "采用修改" })).toHaveLength(4),
  );
  const link = screen.getAllByRole("link", { name: "定位原镜头" })[2];
  expect(link.getAttribute("href")).toContain(
    "node_id=" + items[2].change.node_id,
  );
  fireEvent.click(screen.getAllByRole("button", { name: "采用修改" })[2]);
  expect((await screen.findByText("已采用")).title).toBe("画布修订 24");
  expect(screen.getAllByRole("button", { name: "采用修改" })).toHaveLength(3);
  expect(api.decideAgentShotField).toHaveBeenCalledTimes(1);
  expect(api.decideAgentShotField).toHaveBeenCalledWith(
    expect.objectContaining({ proposal: items[2].id }),
    { decision: "adopted" },
  );
});
it("同组存在重复目标、画布不一致或异常内容时不显示部分可采用项", () => {
  const items = batch();
  for (const invalid of [
    { node_id: items[0].id },
    { shot_id: items[0].id },
    { canvas_id: items[2].id },
    { field: "dialogue" },
    { after: " 全景 " },
    { after: "近\0景" },
  ]) {
    const altered = items.map((entry, i) =>
      i === 3 ? { ...entry, change: { ...entry.change, ...invalid } } : entry,
    );
    const page = show(group(altered));
    expect(
      page.container.querySelectorAll(':scope > :not([aria-label^="通知"])'),
    ).toHaveLength(0);
    page.unmount();
  }
  expect(api.getAgentShotField).not.toHaveBeenCalled();
});

it("提示词建议列出会一起更新的草稿，回执无法核实时隐藏决定", async () => {
  api.getAgentShotField.mockResolvedValue({
    proposal_id: id,
    status: "pending",
  });
  const draft = "10000000-0000-4000-8000-000000000012";
  const proposal = snapshot.events[0]!.payload.shot_field_proposal;
  const view = (node_id: string) =>
    show({
      ...snapshot,
      events: [
        {
          event_type: "run.completed",
          payload: {
            shot_field_proposal: {
              ...proposal,
              change: { ...proposal.change, field: "image_prompt" },
              linked: { node_id, input_revision: "2" },
            },
          },
        },
      ],
    });
  view(draft);
  expect(
    (
      await screen.findByRole("link", { name: "同步修改首帧草稿" })
    ).getAttribute("href"),
  ).toBe(`/canvas?canvas_id=${id}&node_id=${draft}`);
  await screen.findByText("采用修改");
  cleanup();
  view(id);
  expect(screen.queryByText("采用修改")).toBeNull();
});
