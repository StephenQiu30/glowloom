import { afterEach, expect, it, jest } from "@jest/globals";
import { cleanup, renderHook } from "@testing-library/react";

const owner = { actor: "a", space: "personal" };
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: owner.actor } }),
}));
jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({ selected: { id: owner.space } }),
}));

const { ConversationProvider, useConversationContext } =
  require("@/components/conversations/conversation-context") as typeof import("@/components/conversations/conversation-context");

function open() {
  return renderHook(() => useConversationContext()!, {
    wrapper: ConversationProvider,
  });
}

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
  owner.actor = "a";
  owner.space = "personal";
});

it("hands off only the matching run and canvas once, before expiry", () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(1_000);
  const { rememberSceneHandoff: save, consumeSceneHandoff: take } =
    open().result.current;
  save("run", "canvas");
  expect(take("other-run", "canvas")).toBe(false);
  expect(take("run", "other-canvas")).toBe(false);
  expect(take("run", "canvas")).toBe(true);
  expect(take("run", "canvas")).toBe(false);
  save("run", "canvas");
  now.mockReturnValue(61_000);
  expect(take("run", "canvas")).toBe(false);
});

it("首轮回显只交给一次匹配的会话，旧页面清理不会移除下一次发送", () => {
  const clock = jest.spyOn(Date, "now").mockReturnValue(5000);
  const { result, rerender } = open();
  const turn = {
    projectID: "p",
    sessionID: "s",
    runID: "r",
    message: { text: "开场旁白", sentAt: 5000 },
  };
  const { rememberTurn, readTurn, forgetTurn } = result.current;
  rememberTurn(turn);
  expect(readTurn("other", "s")).toBeUndefined();
  expect(readTurn("p", "other")).toBeUndefined();
  expect(readTurn("p", "s")).toEqual(turn);
  const next = { ...turn, sessionID: "s2" };
  rememberTurn(next);
  forgetTurn(turn);
  expect(readTurn("p", "s2")).toEqual(next);
  forgetTurn(next);
  expect(readTurn("p", "s2")).toBeUndefined();
  rememberTurn(turn);
  clock.mockReturnValue(36000);
  expect(readTurn("p", "s")).toBeUndefined();
  rememberTurn(next);
  owner.space = "elsewhere";
  rerender();
  expect(result.current.readTurn("p", "s2")).toBeUndefined();
  owner.space = "personal";
  rerender();
  expect(result.current.readTurn("p", "s2")).toBeUndefined();
});

it.each(["actor", "space"] as const)(
  "clears a pending handoff on %s change or reload",
  (field) => {
    const { result, rerender, unmount } = open();
    const previous = result.current;
    const original = owner[field];
    previous.rememberSceneHandoff("run", "canvas");
    owner[field] = "other";
    rerender();
    previous.rememberSceneHandoff("run", "canvas");
    expect(result.current.consumeSceneHandoff("run", "canvas")).toBe(false);
    owner[field] = original;
    rerender();
    expect(result.current.consumeSceneHandoff("run", "canvas")).toBe(false);
    result.current.rememberSceneHandoff("run", "canvas");
    unmount();
    expect(open().result.current.consumeSceneHandoff("run", "canvas")).toBe(
      false,
    );
  },
);
