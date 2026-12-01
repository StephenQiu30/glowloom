import { mergeConversationControl } from "@/components/conversations/conversation-control";

import { expect, it } from "@jest/globals";

it("keeps a settled delivery and the highest observed authorization revision for the same decision", () => {
  const decision = { decision_id: "decision", authorization_revision: 2 };
  const pending = {
    authorization_revision: 3,
    current_decision: decision,
    delivery_status: "pending",
  };
  const applied = {
    authorization_revision: 2,
    current_decision: decision,
    delivery_status: "applied",
    application_receipt: {
      receipt_id: "receipt",
      decision_id: "decision",
      authorization_revision: 2,
      status: "applied",
    },
  };
  const authoritative = { ...applied, authorization_revision: 3 };
  expect(mergeConversationControl(pending, applied)).toEqual(authoritative);
  expect(mergeConversationControl(applied, pending)).toEqual(authoritative);
});
