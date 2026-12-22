import { cleanup, render, screen } from "@testing-library/react";

import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const scopeID = (() => "10000000-0000-4000-8000-000000000003")();
const canvasID = "10000000-0000-4000-8000-000000000001";
let entry: URLSearchParams;

jest.doMock("next/navigation", () => ({
  useRouter: () => ({ replace: mockFn() }),
  useSearchParams: () => entry,
}));

jest.doMock("@/components/auth/session", () => ({
  useOptionalSession: () => ({ actor: { id: "actor" } }),
  SessionGate: ({ children }: { children: React.ReactNode }) => children,
}));

jest.doMock("@/components/spaces/space-context", () => ({
  useSpace: () => ({
    selected: { id: scopeID },
    spaces: [{ id: scopeID }],
    pending: false,
    error: "",
  }),
  SpaceGate: ({ children }: { children: React.ReactNode }) => children,
}));

jest.doMock("@/api/canvases", () => ({
  locateCanvas: async () => ({
    canvas_id: "10000000-0000-4000-8000-000000000001",
    project_id: "10000000-0000-4000-8000-000000000002",
    scope_id: scopeID,
  }),
}));

jest.doMock("@/components/canvas/yjs-workspace", () => ({
  YjsCanvasWorkspace: ({
    actorID,
    scopeID,
    plugins,
    onEditorMount,
  }: import("@/components/canvas/yjs-workspace").CanvasWorkspaceExtensions & {
    actorID: string;
    scopeID: string;
  }) => (
    <div>
      Yjs {actorID} {scopeID}
      {plugins?.map((plugin) => (
        <span key={plugin.id}>{plugin.id}</span>
      ))}
      {onEditorMount && <span>编辑器已绑定</span>}
    </div>
  ),
}));

const { ServiceCanvasWorkspace } =
  require("@/components/canvas/service-workspace") as typeof import("@/components/canvas/service-workspace");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");

beforeEach(() => {
  setCreationScope(scopeID);
  entry = new URLSearchParams({
    canvas_id: canvasID,
    project_id: "10000000-0000-4000-8000-000000000002",
  });
});
afterEach(() => {
  cleanup();
  setCreationScope(null);
});
it("locates a canvas opened from a conversation without a destination project hint", async () => {
  entry.delete("project_id");
  render(<ServiceCanvasWorkspace />);
  expect(await screen.findByText(`Yjs actor ${scopeID}`)).toBeTruthy();
});

it("正式入口完成空间定位后向同一 Yjs 工作区传入扩展和挂载回调", async () => {
  render(
    <ServiceCanvasWorkspace
      plugins={[{ id: "storyboard" }]}
      onEditorMount={() => {}}
    />,
  );
  expect(await screen.findByText("storyboard")).toBeTruthy();
  expect(screen.getByText("编辑器已绑定")).toBeTruthy();
  expect(screen.getByText("Yjs actor " + scopeID)).toBeTruthy();
});
