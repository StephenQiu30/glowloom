import { afterEach, expect, it } from "@jest/globals";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { ConversationActivity } from "@/components/conversations/conversation-activity";
import {
  ThreadReceipts,
  usePublishReceipt,
  useThreadMedia,
  useToolCharges,
  taskCharge,
} from "@/components/generation/thread-receipts";
import type { Task } from "@/components/generation/contracts";

afterEach(cleanup);
const image: Task = {
  id: "operation",
  project_id: "project",
  status: "completed",
  capability: "image.generate",
  quote_detail: { version: "gateway.v1" },
  quote_micros: 4200000,
  billing_outcome: { charge_state: "settled", charged_micros: 1100000 },
  outputs: [
    {
      id: "one",
      kind: "image",
      media_asset_id: "asset",
      media_asset_revision: 4,
      moderation_status: "passed",
    },
    {
      kind: "image",
      media_asset_id: "unsafe",
      media_asset_revision: 1,
      moderation_status: "blocked",
    },
  ],
};

it("只采用确认的实扣，区分预估、预占、释放和退款，结算不明不推断零费用", () => {
  expect(taskCharge(image)).toBe("实扣 11 积分");
  const read = (outcome: API.BillingOutcome) =>
    taskCharge({ ...image, billing_outcome: outcome });
  expect(read({ charge_state: "settled", charged_micros: 0 })).toBe(
    "实扣 0 积分",
  );
  expect(read({ charge_state: "settled", charged_micros: -1 })).toBe(
    "费用待核对",
  );
  expect(
    read({
      charge_state: "settled",
      charged_micros: 0,
      reconciliation_required: true,
    }),
  ).toBe("费用待核对");
  expect(
    read({
      charge_state: "pending",
      reserved_micros: 1400000,
      charged_micros: 0,
    }),
  ).toBe("预占 14 积分 · 待结算");
  expect(
    read({
      charge_state: "released",
      released_micros: 1400000,
      charged_micros: 0,
    }),
  ).toBe("已释放 14 积分");
  expect(
    read({ charge_state: "refund_confirmed", refunded_micros: 100000 }),
  ).toBe("已退款 1 积分");
  expect(
    read({ charge_state: "unknown", provider_settlement_state: "refunded" }),
  ).toBe("费用待核对");
  expect(taskCharge({ ...image, quote_detail: undefined })).toBe("实扣 ¥1.1");
  expect(
    taskCharge({ ...image, status: "quoted", billing_outcome: undefined }),
  ).toBe("预估 42 积分 · 待确认");
});

function Card({ task }: { task: Task | null }) {
  usePublishReceipt(task, true);
  return null;
}
it("在同一批任务只有部分费用回执时，不把一笔实扣当成全批总价", () => {
  const view = (second: Task | null) => (
    <ThreadReceipts projectID="project">
      <ConversationActivity
        state={{ status: "completed", execution_revision: 1 }}
        status="已完成"
        waiting={false}
        stopping={false}
        episode={false}
        hasReply
        operationIDs={["operation", "another", "operation"]}
      />
      <Card task={image} />
      <Card task={second} />
    </ThreadReceipts>
  );
  const { rerender } = render(view(null));
  const toggle = screen.getByRole("button", { name: /费用回执 1\/2/ });
  expect(toggle.textContent).not.toContain("实扣");
  fireEvent.click(toggle);
  expect(screen.getByText(/实扣 11 积分/)).toBeTruthy();
  expect(screen.getByText("另有 1 项暂无费用回执")).toBeTruthy();
  rerender(
    view({
      ...image,
      id: "another",
      billing_outcome: {
        charge_state: "unknown",
        reconciliation_required: true,
      },
    }),
  );
  expect(screen.getByRole("button", { name: /2 项费用/ })).toBeTruthy();
  expect(screen.getByText(/费用待核对/)).toBeTruthy();
  expect(screen.queryByText(/暂无费用回执/)).toBeNull();
});
function Inspector() {
  const results = useThreadMedia("project");
  const charges = useToolCharges(["operation", "operation", "another"]);
  return <output>{JSON.stringify({ results, charges })}</output>;
}
it("同一任务只记一次，当卡片权限被回收、版本变化或切换会话时清理旧引用与费用", () => {
  const view = (task: Task | null, scope = "a") => (
    <ThreadReceipts key={scope} projectID="project">
      <Inspector />
      <Card task={task} />
    </ThreadReceipts>
  );
  const { rerender } = render(view(image));
  const read = () => screen.getByRole("status").textContent!;
  expect(read()).toContain("asset");
  expect(read()).toContain('"revision":4');
  expect(read()).not.toContain("unsafe");
  expect(JSON.parse(read()).charges).toHaveLength(1);
  expect(read()).toContain("实扣 11 积分");
  rerender(view({ ...image, status: "failed" }));
  expect(JSON.parse(read()).results).toHaveLength(0);
  rerender(view({ ...image, project_id: "other" }));
  expect(JSON.parse(read())).toEqual({ results: [], charges: [] });
  rerender(view(image));
  rerender(view(null, "b"));
  expect(JSON.parse(read())).toEqual({ results: [], charges: [] });
});
