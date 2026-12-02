import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
const api = (() => ({
  getAgentShotField: mockFn(),
  decideAgentShotField: mockFn(),
}))();
jest.doMock("@/api/agent", () => api);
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
function show() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ShotFieldProposal snapshot={snapshot} projectID={id} writable />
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
  expect(await screen.findByText("已采用 · 画布修订 12")).toBeTruthy();
  page.unmount();
  show();
  expect(await screen.findByText("已采用 · 画布修订 12")).toBeTruthy();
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
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "放弃建议" }));
  await waitFor(() => expect(screen.getByText("已放弃")).toBeTruthy());
});
