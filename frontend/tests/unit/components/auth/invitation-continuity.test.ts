import {
  clearInvitation,
  pendingInvitation,
  readInvitationFragment,
} from "@/components/auth/invitation-continuity";

import { afterEach, expect, it } from "@jest/globals";

afterEach(() => {
  clearInvitation();
  window.history.replaceState(null, "", "/");
});
it("StrictMode 重读不丢失内存邀请，清除地址栏令牌且拒绝重复参数", () => {
  const proof = "a".repeat(48);
  window.history.replaceState(null, "", `/invitations#token=${proof}`);
  expect(readInvitationFragment()).toBe(proof);
  expect(window.location.hash).toBe("");
  expect(readInvitationFragment()).toBe(proof);
  expect(pendingInvitation()).toBe(proof);
  window.history.replaceState(null, "", "/invitations#token=one&token=two");
  expect(readInvitationFragment()).toBe("");
});
