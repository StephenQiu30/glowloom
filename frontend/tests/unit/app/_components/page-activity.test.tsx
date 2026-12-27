import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

type Vital = (m: { name: string; value: number }) => void;
let path = "/canvas/private-id";
let signedIn = false;
let scope: string | null = null;
let report: Vital;
const send = mockFn(async () => undefined);
jest.doMock("next/navigation", () => ({ usePathname: () => path }));
jest.doMock("next/web-vitals", () => ({
  useReportWebVitals: (fn: Vital) => {
    report = fn;
  },
}));
jest.doMock("@/lib/request", () => ({
  subscribeContextChange: () => () => {},
  getCreationScope: () => scope,
}));
jest.doMock("@/api/dataCenter", () => ({ recordPageSignal: send }));
jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => (signedIn ? { actor: { id: "actor" } } : null),
}));
const { PageActivity } =
  require("@/app/_components/page-activity") as typeof import("@/app/_components/page-activity");

afterEach(() => {
  cleanup();
  restoreGlobals();
});

it("登录后按路径计浏览，重排时保留初始设备，站内跳转不混用首屏性能", () => {
  let calls = 0;
  let mobile = false;
  stubGlobal("crypto", { randomUUID: () => "sample-" + ++calls });
  stubGlobal("matchMedia", () => ({ matches: mobile }));
  stubGlobal("performance", {
    now: () => 1,
    getEntriesByType: () => [
      { name: "https://test.invalid/canvas/private-id?q=ignored" },
    ],
  });
  const app = render(<PageActivity />);
  expect(send).not.toHaveBeenCalled();
  signedIn = true;
  app.rerender(<PageActivity />);
  expect(send).not.toHaveBeenCalled();
  scope = "personal";
  app.rerender(<PageActivity />);
  app.rerender(<PageActivity />);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toEqual({
    id: "sample-1",
    device: "desktop",
    kind: "view",
    screen: "canvas",
    value: 0,
  });
  mobile = true;
  report({ name: "LCP", value: 1400 });
  expect(send.mock.calls[1][0]).toEqual({
    id: "sample-1",
    device: "desktop",
    kind: "lcp",
    screen: "canvas",
    value: 1400,
  });
  report({ name: "LCP", value: 2000 });
  expect(send).toHaveBeenCalledTimes(2);
  scope = null;
  app.rerender(<PageActivity />);
  report({ name: "CLS", value: 0.8 });
  scope = "team";
  app.rerender(<PageActivity />);
  expect(send).toHaveBeenCalledTimes(2);
  path = "/conversations/second-private-id";
  app.rerender(<PageActivity />);
  expect(send.mock.calls[2][0]).toEqual({
    id: "sample-2",
    device: "mobile",
    kind: "view",
    screen: "conversations",
    value: 0,
  });
  report({ name: "INP", value: 11 });
  expect(send).toHaveBeenCalledTimes(3);
  for (let i = 0; i < 12; i++)
    window.dispatchEvent(new Event("unhandledrejection"));
  expect(send).toHaveBeenCalledTimes(13);
  expect(send.mock.calls[12][0]).toEqual({
    id: "sample-12",
    device: "mobile",
    kind: "js_error",
    screen: "conversations",
    value: 0,
  });
  app.unmount();
  window.dispatchEvent(new Event("unhandledrejection"));
  expect(send).toHaveBeenCalledTimes(13);
});
