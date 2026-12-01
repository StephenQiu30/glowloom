import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const mock = (() => ({
  request: mockFn(),
  select: mockFn(),
  refresh: mockFn(),
  replace: mockFn(),
  selected: "personal",
  pending: false,
  error: "",
  spaces: [] as { id: string }[],
  query: "",
}))();

jest.doMock("@/api/canvases", () => ({ locateCanvas: mock.request }));

jest.doMock("@/components/spaces/space-context", () => ({
  SpaceGate: ({ children }: { children: ReactNode }) => children,
  useSpace: () => ({
    selected: { id: mock.selected },
    pending: mock.pending,
    error: mock.error,
    spaces: mock.spaces,
    select: mock.select,
    refresh: mock.refresh,
  }),
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: "fixture-actor" } }),
  SessionGate: ({ children }: { children: ReactNode }) => children,
}));

jest.doMock("@/components/canvas/yjs-workspace", () => ({
  YjsCanvasWorkspace: ({
    canvasID,
    projectID,
  }: {
    canvasID: string;
    projectID: string;
  }) => (
    <span data-testid="navigated-workspace" data-project-id={projectID}>
      {canvasID}
    </span>
  ),
}));

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ replace: mock.replace }),
  useSearchParams: () => new URLSearchParams(mock.query),
}));

const { CanvasLocationGate } =
  require("@/components/canvas/canvas-location-gate") as typeof import("@/components/canvas/canvas-location-gate");
const { ServiceCanvasWorkspace } =
  require("@/components/canvas/service-workspace") as typeof import("@/components/canvas/service-workspace");
const { RequestError, setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

const canvas = "d0485d98-a222-4d57-917b-4297b43144ee",
  project = "a5a402d7-fb34-40c7-b5b9-47473cafc3d2",
  team = "f4144ca8-22e1-4f1d-a88a-ba862f43ee78";
const destination = { canvas_id: canvas, project_id: project, scope_id: team };
const content = () => (
  <CanvasLocationGate canvasID={canvas}>
    {(location) => <div data-testid="editor">{location.scope_id}</div>}
  </CanvasLocationGate>
);
beforeEach(() => {
  jest.clearAllMocks();
  mock.selected = "personal";
  setCreationScope(mock.selected);
  mock.pending = false;
  mock.error = "";
  mock.spaces = [{ id: "personal" }, { id: team }];
  mock.query = `project_id=${project}&canvas_id=${canvas}`;
  mock.select.mockResolvedValue(undefined);
  mock.request.mockResolvedValue(destination);
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
});
it.each(["selection", "request"] as const)(
  "waits for both scope confirmations before connecting when %s is published first",
  async (first) => {
    const view = render(content());
    expect(screen.queryByTestId("editor")).toBeNull();
    await waitFor(() => expect(mock.select).toHaveBeenCalledWith(team));
    expect(mock.replace).not.toHaveBeenCalled();
    mock.pending = true;
    view.rerender(content());
    expect(screen.queryByTestId("editor")).toBeNull();
    if (first === "selection") {
      mock.pending = false;
      mock.selected = team;
      view.rerender(content());
      expect(screen.queryByTestId("editor")).toBeNull();
      expect(mock.replace).not.toHaveBeenCalled();
      act(() => setCreationScope(team));
    } else {
      act(() => setCreationScope(team));
      expect(screen.queryByTestId("editor")).toBeNull();
      mock.selected = team;
      view.rerender(content());
      expect(screen.queryByTestId("editor")).toBeNull();
      expect(mock.replace).not.toHaveBeenCalled();
      mock.pending = false;
      view.rerender(content());
    }
    expect(screen.getByTestId("editor").textContent).toBe(team);
    await waitFor(() =>
      expect(mock.replace).toHaveBeenCalledWith(
        `/canvas?project_id=${project}&canvas_id=${canvas}&scope_id=${team}`,
        { scroll: false },
      ),
    );
    expect(mock.select).toHaveBeenCalledTimes(1);
  },
);
it.each([false, true])(
  "retries an occupied selection after refreshing the space list (pending published=%s)",
  async (published) => {
    const view = render(content());
    await waitFor(() => expect(mock.select).toHaveBeenCalledTimes(1));
    if (published) {
      mock.pending = true;
      view.rerender(content());
      expect(mock.select).toHaveBeenCalledTimes(1);
    }
    mock.pending = false;
    if (!published) mock.spaces = [...mock.spaces];
    view.rerender(content());
    await waitFor(() => expect(mock.select).toHaveBeenCalledTimes(2));
    expect(mock.select).toHaveBeenLastCalledWith(team);
    expect(screen.queryByTestId("editor")).toBeNull();
    mock.selected = team;
    act(() => setCreationScope(team));
    view.rerender(content());
    expect(screen.getByTestId("editor").textContent).toBe(team);
  },
);
it("keeps the current selection after the preceding attempt rejects", async () => {
  const preceding = Promise.withResolvers<void>();
  mock.select.mockReturnValueOnce(preceding.promise);
  const view = render(content());
  await waitFor(() => expect(mock.select).toHaveBeenCalledTimes(1));
  mock.spaces = [...mock.spaces];
  view.rerender(content());
  await waitFor(() => expect(mock.select).toHaveBeenCalledTimes(2));
  await act(async () =>
    preceding.reject(new RequestError("request_unconfirmed")),
  );
  expect(screen.queryByText("无法打开画布")).toBeNull();
  mock.selected = team;
  act(() => setCreationScope(team));
  view.rerender(content());
  expect(screen.getByTestId("editor").textContent).toBe(team);
});
it("removes the workspace as soon as its request scope retires", async () => {
  mock.selected = team;
  setCreationScope(team);
  render(content());
  await screen.findByTestId("editor");
  act(() => setCreationScope(null));
  expect(screen.queryByTestId("editor")).toBeNull();
  expect(mock.select).not.toHaveBeenCalled();
});
it("restarts a retired in-flight location lookup without publishing its error", async () => {
  const abandoned = Promise.withResolvers<unknown>();
  mock.request.mockReturnValueOnce(abandoned.promise);
  render(content());
  await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(1));
  const signal = mock.request.mock.calls[0][1].signal as AbortSignal;
  await act(async () => {
    setCreationScope(null);
    expect(signal.aborted).toBe(true);
    abandoned.reject(new RequestError("identity_or_scope_changed"));
  });
  expect(screen.queryByText("无法打开画布")).toBeNull();
  expect(mock.request).toHaveBeenCalledTimes(1);
  mock.selected = team;
  act(() => setCreationScope(team));
  await screen.findByTestId("editor");
  expect(mock.request).toHaveBeenCalledTimes(2);
});
it("recreates the workspace when the same scope gets reauthorized in one update", async () => {
  mock.selected = team;
  setCreationScope(team);
  const mounted = mockFn();
  const disposed = mockFn();
  function Workspace() {
    useEffect(() => {
      mounted();
      return disposed;
    }, []);
    return <div data-testid="workspace">画布及节点标题</div>;
  }
  render(
    <CanvasLocationGate canvasID={canvas}>
      {() => <Workspace />}
    </CanvasLocationGate>,
  );
  await screen.findByTestId("workspace");
  act(() => {
    setCreationScope(null);
    setCreationScope(team);
  });
  expect(disposed).toHaveBeenCalledTimes(1);
  expect(mounted).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId("workspace")).toBeTruthy();
});
it("does not normalize the URL after the render's scope retires", async () => {
  mock.selected = team;
  setCreationScope(team);
  const mounted = mockFn();
  function RetiresOnMount() {
    useLayoutEffect(() => {
      mounted();
      setCreationScope(null);
    }, []);
    return <div data-testid="workspace">旧画布</div>;
  }
  render(
    <CanvasLocationGate canvasID={canvas}>
      {() => <RetiresOnMount />}
    </CanvasLocationGate>,
  );
  await waitFor(() => expect(mounted).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId("workspace")).toBeNull();
  expect(mock.replace).not.toHaveBeenCalled();
});
it("ignores tampered scope hints and uses server ownership", async () => {
  mock.query += "&scope_id=foreign";
  render(content());
  await waitFor(() => expect(mock.select).toHaveBeenCalledWith(team));
  expect(screen.queryByText("foreign")).toBeNull();
});
it("renders a compact permission state without opening another space", async () => {
  mock.request.mockRejectedValue(new RequestError("not_found", 404));
  render(content());
  await screen.findByText("链接已失效或暂无访问权限。");
  expect(mock.select).not.toHaveBeenCalled();
  expect(screen.queryByTestId("editor")).toBeNull();
  expect(screen.queryByText("not_found")).toBeNull();
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
});
it("recovers from dependency failure without exposing internal details", async () => {
  mock.request.mockRejectedValueOnce(new Error("/internal/private path"));
  render(content());
  fireEvent.click(await screen.findByRole("button", { name: "重试" }));
  await waitFor(() => expect(mock.select).toHaveBeenCalledWith(team));
  expect(screen.queryByText("/internal/private path")).toBeNull();
});
it.each([null, { ...destination, scope_id: "javascript:alert(1)" }])(
  "rejects malformed routing responses: %j",
  async (invalid) => {
    mock.request.mockResolvedValue(invalid);
    render(content());
    await screen.findByRole("button", { name: "重试" });
    expect(mock.select).not.toHaveBeenCalled();
    expect(mock.replace).not.toHaveBeenCalled();
  },
);
it("fails closed when current space membership is absent", async () => {
  mock.spaces = [{ id: "personal" }];
  render(content());
  await screen.findByText("链接已失效或暂无访问权限。");
  expect(mock.select).not.toHaveBeenCalled();
});
it("aborts an unmounted identity-bound lookup", async () => {
  mock.request.mockImplementation(() => new Promise(() => {}));
  const view = render(content());
  const signal = mock.request.mock.calls[0][1].signal;
  view.unmount();
  expect(signal.aborted).toBe(true);
});

it("drops a delayed location when navigation opens a newer canvas", async () => {
  const later = "39d7f5dd-8d48-441b-ba72-0d7328466ad8";
  const laterProject = "95afe5d5-42b1-4924-afdb-fd88dbc72ee0";
  const earlierScope = "f8c252f4-9ddc-4272-8654-ff6eded9fb16";
  const pending = Promise.withResolvers<typeof destination>();
  mock.selected = team;
  mock.spaces.push({ id: earlierScope });
  setCreationScope(team);
  mock.query = `canvas_id=${canvas}&project_id=${project}`;
  mock.request.mockImplementation(async ({ id }: { id: string }) => {
    if (id === canvas) return pending.promise;
    if (id === later)
      return { ...destination, canvas_id: later, project_id: laterProject };
    throw new Error(`Unexpected canvas location request ${id}`);
  });
  const view = render(<ServiceCanvasWorkspace />);
  await waitFor(() => expect(mock.request).toHaveBeenCalledTimes(1));
  const signal = mock.request.mock.calls[0][1].signal as AbortSignal;
  expect(mock.request).toHaveBeenNthCalledWith(1, { id: canvas }, { signal });

  mock.query = `canvas_id=${later}&project_id=${project}`;
  view.rerender(<ServiceCanvasWorkspace />);
  const workspace = await screen.findByTestId("navigated-workspace");
  expect(workspace.textContent).toBe(later);
  expect(workspace.getAttribute("data-project-id")).toBe(laterProject);
  expect(signal.aborted).toBe(true);
  expect(mock.request).toHaveBeenCalledTimes(2);
  expect(mock.request).toHaveBeenNthCalledWith(
    2,
    { id: later },
    { signal: expect.any(AbortSignal) },
  );
  await waitFor(() =>
    expect(mock.replace).toHaveBeenCalledWith(
      `/canvas?canvas_id=${later}&project_id=${laterProject}&scope_id=${team}`,
      { scroll: false },
    ),
  );
  const replacements = mock.replace.mock.calls.length;

  await act(async () =>
    pending.resolve({ ...destination, scope_id: earlierScope }),
  );
  const current = screen.getByTestId("navigated-workspace");
  expect(current.textContent).toBe(later);
  expect(current.getAttribute("data-project-id")).toBe(laterProject);
  expect(mock.select).not.toHaveBeenCalled();
  expect(mock.replace).toHaveBeenCalledTimes(replacements);
});
