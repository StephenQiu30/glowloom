import { afterEach, expect, it } from "@jest/globals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  CanvasApprovalScope,
  CanvasQuoteNode,
  readCanvasAdmission,
  readCanvasOffer,
  useCanvasQuoteNode,
  useCanvasQuoteReview,
} from "@/components/conversations/canvas-approval";

afterEach(cleanup);

const projectID = "d7ef0ab2-c78c-440d-9cc1-97de940fdb01";
const canvasID = "d7ef0ab2-c78c-440d-9cc1-97de940fdb02";
const nodeID = "d7ef0ab2-c78c-440d-9cc1-97de940fdb03";
const operationID = "d7ef0ab2-c78c-440d-9cc1-97de940fdb04";
const sessionID = "d7ef0ab2-c78c-440d-9cc1-97de940fdb05";
const decisionID = "d7ef0ab2-c78c-440d-9cc1-97de940fdb06";

const proposal: API.ProposalView = {
  authorization_revision: 2,
  candidate_hash: "frozen",
  proposal_id: "d7ef0ab2-c78c-440d-9cc1-97de940fdb07",
  canvas_revision: 4,
  quote_micros: 3000000,
  candidate: {
    canvas_id: canvasID,
    node_id: nodeID,
    operation_id: operationID,
    canvas_revision: 4,
    quote_micros: 3000000,
  },
};
it("只把当前画布中单个节点、修订和金额完全匹配的报价投影到画布", () => {
  expect(readCanvasOffer(projectID, canvasID, proposal)).toMatchObject({
    projectID,
    canvasID,
    nodeID,
    revision: 4,
    amount: 3000000,
  });
  for (const candidate of [
    { batch_id: operationID },
    { node_id: "伪造" },
    { operation_id: "" },
    { canvas_id: projectID },
    { canvas_revision: 3 },
    { quote_micros: 1 },
  ])
    expect(
      readCanvasOffer(projectID, canvasID, {
        ...proposal,
        candidate: { ...proposal.candidate, ...candidate },
      }),
    ).toBeUndefined();
  for (const patch of [
    { quote_micros: -1 },
    { canvas_revision: 1.5 },
    { canvas_revision: 0 },
    { quote_micros: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    expect(
      readCanvasOffer(projectID, canvasID, {
        ...proposal,
        ...patch,
        candidate: { ...proposal.candidate, ...patch },
      }),
    ).toBeUndefined();
  }
});

it("只在当前会话收到批准、预留与原提案同单的终态回执后通知画布", () => {
  const session = {
    id: sessionID,
    project_id: projectID,
    canvas_id: canvasID,
  } as API.SessionView;
  function run(receipt: Record<string, unknown> = {}, status = "completed") {
    return {
      session_id: sessionID,
      state: { status },
      events: [
        { event_type: "approval.required", payload: proposal },
        {
          event_type: "run.completed",
          payload: {
            operation_id: operationID,
            reservation_id: operationID,
            decision_id: decisionID,
            ...receipt,
          },
        },
      ],
    } as unknown as API.RunSnapshot;
  }
  expect(readCanvasAdmission(projectID, session, run())).toEqual({
    projectID,
    canvasID,
    nodeID,
    operationID,
  });
  for (const patch of [
    { operation_id: nodeID },
    { decision_id: null },
    { reservation_id: undefined },
    { reservation_id: decisionID },
  ]) {
    expect(readCanvasAdmission(projectID, session, run(patch))).toBeUndefined();
  }
  for (const patch of [
    { id: canvasID },
    { canvas_id: sessionID },
    { project_id: nodeID },
  ])
    expect(
      readCanvasAdmission(projectID, { ...session, ...patch }, run()),
    ).toBeUndefined();
  expect(
    readCanvasAdmission(projectID, session, run({}, "cancelled")),
  ).toBeUndefined();
});

function Conversation() {
  const review = useCanvasQuoteReview(projectID, canvasID, proposal);
  return review.display(<button disabled={!!review.notice}>确认生成</button>);
}
function Board({ id = canvasID, revision = "4", synced = true }) {
  const offer = useCanvasQuoteNode({
    projectID,
    canvasID: id,
    revision,
    synced,
  });
  return offer ? (
    <CanvasQuoteNode offer={offer} revision={revision} synced={synced} />
  ) : null;
}
function Project({
  id = canvasID,
  revision = "4",
  synced = true,
  active = true,
}) {
  return (
    <CanvasApprovalScope>
      <Board id={id} revision={revision} synced={synced} />
      {active && (
        <CanvasApprovalScope>
          <Conversation />
        </CanvasApprovalScope>
      )}
    </CanvasApprovalScope>
  );
}

it("画布和侧栏共享唯一确认操作，退出弹窗回到节点，结束审批就移除入口", async () => {
  const view = render(<Project />);
  const open = await screen.findByRole("button", { name: "核对报价" });
  fireEvent.click(open);
  const dialog = await screen.findByRole("dialog", { name: "核对生图报价" });
  expect(screen.getAllByText("确认生成")).toHaveLength(1);
  expect(dialog.contains(screen.getByText("确认生成"))).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(open));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getAllByText("确认生成")).toHaveLength(1);
  view.rerender(<Project active={false} />);
  expect(screen.queryByText("核对报价")).toBeNull();
});

it("不同画布不显示，断线或修订变化时冻结旧报价", async () => {
  const view = render(<Project id={nodeID} />);
  expect(screen.queryByText("核对报价")).toBeNull();
  view.rerender(<Project synced={false} />);
  await screen.findByText("等待画布同步");
  expect(screen.getByText("确认生成").hasAttribute("disabled")).toBe(true);
  view.rerender(<Project />);
  expect(screen.getByText("确认生成").hasAttribute("disabled")).toBe(false);
  fireEvent.click(screen.getByText("核对报价"));
  view.rerender(<Project revision="5" />);
  await screen.findByText("画布已更新，请驳回后重新报价。");
  expect(screen.getByText("确认生成").hasAttribute("disabled")).toBe(true);
});
