import { afterEach, expect, it, jest } from "@jest/globals";

jest.doMock("@/api/identity", () => ({
  resumeCanvasInvitationFlow: jest.fn(),
  startCanvasInvitationFlow: jest.fn(),
}));

const { resumeCanvasInvitationFlow, startCanvasInvitationFlow } =
  require("@/api/identity") as typeof import("@/api/identity");
const {
  clearInvitation,
  pendingInvitation,
  readInvitationFragment,
  rememberCanvasInvitation,
  restorePendingInvitation,
} =
  require("@/components/auth/invitation-continuity") as typeof import("@/components/auth/invitation-continuity");

const storageKey = "glowloom.canvas-invitation.flow";

afterEach(() => {
  clearInvitation();
  jest.clearAllMocks();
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

it("只存标签页流程 UUID，通过服务器及其 HttpOnly Cookie 续接邀请", async () => {
  const proof = "a".repeat(48);
  const id = "5766a826-e14d-4b59-8e45-73fd277a9634";
  const signal = new AbortController().signal;
  jest.mocked(startCanvasInvitationFlow).mockResolvedValue({ id });
  jest.mocked(resumeCanvasInvitationFlow).mockResolvedValue({ token: proof });

  window.history.replaceState(null, "", `/invitations#token=${proof}`);
  await rememberCanvasInvitation(readInvitationFragment(), signal);
  expect(sessionStorage.getItem(storageKey)).toBe(id);

  // Simulate a reload without any in-memory proof.
  clearInvitation();
  sessionStorage.setItem(storageKey, id);
  await expect(restorePendingInvitation(signal)).resolves.toBe(proof);
  expect(resumeCanvasInvitationFlow).toHaveBeenCalledWith(
    { flow: id },
    { signal },
  );
  expect(sessionStorage.getItem(storageKey)).toBe(id);
});

it("忽略旧的或格式错误的流程值，避免持久化邀请证明", async () => {
  const proof = "a".repeat(48);
  const signal = new AbortController().signal;
  sessionStorage.setItem(storageKey, proof);
  await expect(restorePendingInvitation(signal)).resolves.toBe("");
  expect(resumeCanvasInvitationFlow).not.toHaveBeenCalled();

  jest.mocked(startCanvasInvitationFlow).mockResolvedValue({ id: proof });
  window.history.replaceState(null, "", `/invitations#token=${proof}`);
  await rememberCanvasInvitation(readInvitationFragment(), signal);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});
