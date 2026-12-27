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
