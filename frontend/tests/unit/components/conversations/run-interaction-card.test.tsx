import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, resetTestMocks } from "../../../test-mocks";
import { RequestError } from "@/lib/request";

const read = mockFn(),
  respond = mockFn(),
  reload = mockFn();
jest.doMock("@/api/agent", () => ({
  getRunInteraction: read,
  respondRunInteraction: respond,
}));
const { RunInteractionCard } =
  require("@/components/conversations/run-interaction-card") as typeof import("@/components/conversations/run-interaction-card");
afterEach(() => {
  cleanup();
  resetTestMocks();
});
const props = {
  projectID: "p",
  sessionID: "s",
  runID: "r",
  interactionID: "i",
  disabled: false,
  reload,
};
const question: API.RunInteraction = {
  id: "i",
  run_id: "r",
  title: "需要补充",
  allowed_actions: ["provide_input", "cancel"],
  expires_at: "2099-01-01T00:00:00Z",
  kind: "clarification",
  steps: [],
  status: "pending",
};
function ok(_route: unknown, body: API.InteractionAnswer) {
  return {
    ...question,
    status: "resolved",
    decision_id: body.decision_id,
    resolution_action: body.action,
    allowed_actions: [],
  };
}
it("clarifies with exactly the same decision on an ambiguous retry", async () => {
  read.mockResolvedValue(question);
  respond.mockRejectedValueOnce(new Error("lost")).mockImplementationOnce(ok);
  render(<RunInteractionCard {...props} />);
  const submit = await screen.findByText("提交补充");
  expect(screen.queryByText("确认继续")).toBeNull();
  fireEvent.click(submit);
  expect(respond).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: " 书房 " },
  });
  fireEvent.click(submit);
  fireEvent.click(await screen.findByText("重试原回复"));
  await screen.findByText("已补充信息");
  expect(respond).toHaveBeenCalledTimes(2);
  const [a, b] = respond.mock.calls;
  expect(a![0]).toEqual({ pid: "p", sid: "s", rid: "r" });
  expect(a![1]).toEqual({
    interaction_id: "i",
    decision_id: expect.any(String),
    action: "provide_input",
    answer: "书房",
  });
  expect(b![1]).toEqual(a![1]);
  expect(reload).toHaveBeenCalledWith("r");
});
it("a decision accepted on a different client suppresses re-submission", async () => {
  read.mockResolvedValueOnce(question).mockResolvedValueOnce({
    ...question,
    status: "resolved",
    resolution_action: "cancel",
    decision_id: "other",
  });
  respond.mockRejectedValueOnce(new RequestError("conflict", 409));
  render(<RunInteractionCard {...props} />);
  fireEvent.click(await screen.findByText("取消后续操作"));
  await screen.findByText("已取消后续操作");
  expect(screen.queryByRole("button")).toBeNull();
  expect(respond).toHaveBeenCalledTimes(1);
});
it("only permits omission of the server's optional leaf, never sends a replacement plan", async () => {
  read.mockResolvedValue({
    ...question,
    kind: "plan_review",
    allowed_actions: ["approve", "edit", "cancel"],
    steps: [
      { step_id: "x", title: "读取", can_omit: false },
      { step_id: "y", title: "附加说明", can_omit: true },
    ],
  });
  respond.mockImplementation(ok);
  render(<RunInteractionCard {...props} />);
  fireEvent.click(await screen.findByRole("checkbox"));
  expect(screen.queryByText("确认继续")).toBeNull();
  fireEvent.click(screen.getByText("按调整后的计划继续"));
  await screen.findByText("已调整计划");
  expect(respond.mock.calls[0]![1]).toEqual({
    action: "edit",
    omit_step_ids: ["y"],
    interaction_id: "i",
    decision_id: expect.any(String),
  });
});
it("does not show a later question or the previous question after revocation", async () => {
  read
    .mockResolvedValueOnce(question)
    .mockRejectedValueOnce(new RequestError("forbidden", 403));
  respond.mockRejectedValueOnce(new Error("lost"));
  render(<RunInteractionCard {...props} />);
  fireEvent.click(await screen.findByText("取消后续操作"));
  await waitFor(() => expect(screen.queryByText("需要补充")).toBeNull());
  expect(screen.queryByText("重试原回复")).toBeNull();
  read.mockResolvedValueOnce({ ...question, id: "another", title: "保密" });
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByText(/请求已变化/);
  expect(screen.queryByText("保密")).toBeNull();
});
it("shows only the permitted feedback action and requires actual feedback", async () => {
  read.mockResolvedValue({
    ...question,
    kind: "checkpoint_handoff",
    allowed_actions: ["reject_with_feedback"],
  });
  respond.mockImplementation(ok);
  render(<RunInteractionCard {...props} />);
  const button = await screen.findByText("退回修改");
  fireEvent.click(button);
  expect(respond).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "重新核对第三镜" },
  });
  fireEvent.click(button);
  await screen.findByText("已提交反馈");
  expect(respond.mock.calls[0]![1]).toMatchObject({
    action: "reject_with_feedback",
    answer: "重新核对第三镜",
  });
});

it("操作确认只授权本次，禁用时和重复点击不产生额外决策", async () => {
  read.mockResolvedValue({
    ...question,
    title: "是否继续导出？",
    kind: "action_approval",
    allowed_actions: ["approve", "cancel"],
  });
  respond.mockImplementation(ok);
  const view = render(<RunInteractionCard {...props} disabled />);
  const confirm = await screen.findByRole("button", { name: "确认继续" });
  expect(confirm.getAttribute("data-slot")).toBe("approval-card-allow-once");
  expect(
    view.container.querySelector('[data-slot="approval-card-deny"]'),
  ).toBeNull();
  expect(screen.queryByText("始终允许")).toBeNull();
  fireEvent.click(confirm);
  expect(respond).not.toHaveBeenCalled();
  view.rerender(<RunInteractionCard {...props} />);
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText("已确认继续");
  expect(respond).toHaveBeenCalledTimes(1);
  expect(respond.mock.calls[0]![1]).toEqual({
    action: "approve",
    interaction_id: "i",
    decision_id: expect.any(String),
  });
  expect(screen.queryByRole("button")).toBeNull();
});

it("过期审批没有可触发的授权动作", async () => {
  read.mockResolvedValue({
    ...question,
    kind: "action_approval",
    allowed_actions: ["approve", "cancel"],
    expires_at: "2000-01-01T00:00:00Z",
  });
  render(<RunInteractionCard {...props} />);
  await screen.findByText("请求已过期");
  expect(screen.queryByText("确认继续")).toBeNull();
  expect(respond).not.toHaveBeenCalled();
});

it("远程任务要求授权时只重新核对原任务，不征集凭证", async () => {
  read.mockResolvedValue({
    ...question,
    kind: "checkpoint_handoff",
    title: "专业服务需要重新授权",
    allowed_actions: ["approve", "cancel"],
  });
  respond.mockImplementation(ok);
  render(<RunInteractionCard {...props} />);
  const action = await screen.findByText("重新检查并继续");
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(action);
  await screen.findByText("已确认继续");
  expect(respond.mock.calls[0]![1]).toEqual({
    interaction_id: "i",
    decision_id: expect.any(String),
    action: "approve",
  });
});
