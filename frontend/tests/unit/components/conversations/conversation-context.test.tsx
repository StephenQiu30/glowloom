import { afterEach, expect, it, jest } from "@jest/globals";
import { act, cleanup, renderHook } from "@testing-library/react";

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

it("只通知同一账号和空间的其他页面重读历史，跳到画布不重复加载本页", () => {
  const previous = Object.getOwnPropertyDescriptor(window, "BroadcastChannel");
  const messages: unknown[] = [];
  const channels = new Set<Channel>();
  class Channel {
    onmessage?: (event: { data: unknown }) => void;
    constructor(readonly name: string) {
      channels.add(this);
    }
    postMessage(data: unknown) {
      messages.push(data);
      for (const peer of channels)
        if (peer !== this && peer.name === this.name)
          peer.onmessage?.({ data });
    }
    close() {
      channels.delete(this);
    }
  }
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: Channel,
  });
  try {
    const canvas = open();
    const sidebar = open();
    owner.space = "team";
    const otherSpace = open();
    owner.space = "personal";
    owner.actor = "b";
    const otherUser = open();
    owner.actor = "a";
    act(() => canvas.result.current.changed());
    expect(canvas.result.current.listRevision).toBe(1);
    expect(sidebar.result.current.listRevision).toBe(1);
    act(() => canvas.result.current.rememberSceneHandoff("run", "canvas"));
    expect(sidebar.result.current.listRevision).toBe(2);
    expect(canvas.result.current.listRevision).toBe(1);
    expect(otherSpace.result.current.listRevision).toBe(0);
    expect(otherUser.result.current.listRevision).toBe(0);
    expect(messages).toEqual(["refresh", "refresh"]);
    const old = sidebar.result.current;
    owner.space = "team";
    sidebar.rerender();
    act(() => old.changed());
    expect(messages).toHaveLength(2);
    sidebar.unmount();
    canvas.unmount();
    otherSpace.unmount();
    otherUser.unmount();
    expect(channels.size).toBe(0);
  } finally {
    if (previous) Object.defineProperty(window, "BroadcastChannel", previous);
    else Reflect.deleteProperty(window, "BroadcastChannel");
  }
});

it.each(["open", "send"])("跨页通知失败时仍能刷新本页历史 (%s)", (failure) => {
  const previous = Object.getOwnPropertyDescriptor(window, "BroadcastChannel");
  Object.defineProperty(window, "BroadcastChannel", {
    configurable: true,
    value: class {
      constructor() {
        if (failure === "open")
          throw new DOMException("blocked", "SecurityError");
      }
      close() {}
      postMessage() {
        throw new DOMException("closed", "InvalidStateError");
      }
    },
  });
  try {
    const { result } = open();
    act(() => result.current.changed());
    expect(result.current.listRevision).toBe(1);
  } finally {
    if (previous) Object.defineProperty(window, "BroadcastChannel", previous);
    else Reflect.deleteProperty(window, "BroadcastChannel");
  }
});
