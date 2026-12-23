import { expect, it, jest } from "@jest/globals";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";

type Options = ConstructorParameters<typeof CanvasYjsLiveSession>[0];
const rooms: Options[] = [];
let actor = "one";
let csrf = "before";
jest.doMock("@/components/canvas/yjs-live-session", () => ({
  CanvasYjsLiveSession: class {
    constructor(options: Options) {
      rooms.push(options);
    }
  },
}));
jest.doMock("@/lib/request", () => ({ getCSRFToken: () => csrf }));
jest.doMock("@/components/auth/session-renewal", () => ({
  ensureSessionFresh: async (signal: AbortSignal) => {
    signal.throwIfAborted();
    return { actor: { id: actor } };
  },
}));
const { createCanvasSession } =
  require("@/components/canvas/create-canvas-session") as typeof import("@/components/canvas/create-canvas-session");

it("两个业务入口共享续期逻辑，按所属账号校验且不缓存旧 CSRF", async () => {
  const first = createCanvasSession({
    actorID: "one",
    scopeID: "s",
    projectID: "p",
    canvasID: "a",
  });
  const second = createCanvasSession({
    actorID: "two",
    scopeID: "t",
    projectID: "q",
    canvasID: "b",
  });
  expect(first).not.toBe(second);
  const [a, b] = rooms as [Options, Options];
  expect([a.canvasID, b.canvasID]).toEqual(["a", "b"]);
  expect(a.csrf()).toBe("before");
  csrf = "after";
  expect(a.csrf()).toBe("after");
  const { signal } = new AbortController();
  await a.renew(signal);
  await expect(b.renew(signal)).rejects.toThrow("画布账号已变更");
  actor = "two";
  await b.renew(signal);
  await expect(a.renew(signal)).rejects.toThrow("画布账号已变更");
  const controller = new AbortController();
  controller.abort(new Error("切换房间"));
  await expect(b.renew(controller.signal)).rejects.toThrow("切换房间");
});
