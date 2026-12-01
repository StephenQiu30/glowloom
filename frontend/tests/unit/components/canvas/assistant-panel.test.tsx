import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

import { mockFn } from "../../../test-mocks";

const api = (() => ({
  list: mockFn(),
  create: mockFn(),
  read: mockFn(),
  append: mockFn(),
  draft: mockFn(),
  submission: mockFn(),
  insert: mockFn(),
  guard: mockFn(),
}))();

jest.doMock("@/api/canvasAssistant", () => ({
  listCanvasAssistantSessions: api.list,
  createCanvasAssistantSession: api.create,
  readCanvasAssistantSession: api.read,
  appendCanvasAssistantTurn: api.append,
}));

jest.doMock("@/api/promptEditor", () => ({
  createPromptDraft: api.draft,
  currentPromptSubmission: api.submission,
}));

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default: () =>
    function Generator(props: {
      presentation?: string;
      headerActions?: ReactNode;
      onComposerSession?: (value: unknown) => void;
      onCloseGuard?: (guard: (() => Promise<boolean>) | null) => void;
    }) {
      const { onComposerSession, onCloseGuard } = props;
      useEffect(() => {
        const chain = {
          focus: () => chain,
          insertContent: (value: unknown) => {
            api.insert(value);
            return chain;
          },
          run: () => true,
        };
        onComposerSession?.({
          editor: { isEditable: true, chain: () => chain },
        });
        return () => onComposerSession?.(null);
      }, [onComposerSession]);
      useEffect(() => {
        onCloseGuard?.(api.guard);
        return () => onCloseGuard?.(null);
      }, [onCloseGuard]);
      return (
        <div
          data-testid="formal-generator"
          data-presentation={props.presentation}
        >
          {props.headerActions}
        </div>
      );
    },
}));

const { AppToaster: Toaster } =
  require("@/components/shared-ui/toaster") as typeof import("@/components/shared-ui/toaster");
const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");
const { setCreationScope } =
  require("@/lib/request") as typeof import("@/lib/request");
const { CanvasAssistantPanel } =
  require("@/components/canvas-editor/assistant/canvas-assistant-panel.tsx") as typeof import("@/components/canvas-editor/assistant/canvas-assistant-panel.tsx");

const canvas = "e4647966-7348-4a34-a677-bcb46cc23402",
  project = "e4647966-7348-4a34-a677-bcb46cc23403",
  draft = "e4647966-7348-4a34-a677-bcb46cc23404";
beforeEach(() => {
  jest.clearAllMocks();
  api.guard.mockResolvedValue(true);
  api.list.mockResolvedValue({ items: [] });
  api.create.mockImplementation((_p, body) =>
    Promise.resolve({
      id: body.id,
      canvas_id: canvas,
      project_id: project,
      title: body.title,
      revision: 1,
      turns: [],
    }),
  );
  api.draft.mockResolvedValue({
    draft_id: draft,
    revision: 1,
    draft_hash: "a".repeat(64),
    input_hash: "b".repeat(64),
    draft: emptyPromptDraft(),
  });
  api.append.mockImplementation((p) =>
    Promise.resolve({
      id: p.sid,
      canvas_id: canvas,
      project_id: project,
      title: "新对话",
      revision: 2,
      turns: [{ draft_id: draft }],
    }),
  );
});
afterEach(async () => {
  cleanup();
  setCreationScope(null);
  // Radix restores focus in a deferred task; let it finish in this JSDOM realm.
  await new Promise((resolve) => setTimeout(resolve, 5));
});
describe("assistant durable input binding", () => {
  it("mounts the generation editor only after its draft is durably bound", async () => {
    let resolve: (value: unknown) => void = () => {};
    api.append.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    render(
      <>
        <Toaster />
        <CanvasAssistantPanel
          canvasID={canvas}
          projectID={project}
          onClose={() => {}}
        />
      </>,
    );
    await waitFor(() => expect(api.append).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("formal-generator")).toBeNull();
    const sid = api.append.mock.calls[0]![0].sid;
    resolve({
      id: sid,
      canvas_id: canvas,
      project_id: project,
      title: "新对话",
      revision: 2,
      turns: [{ draft_id: draft }],
    });
    await screen.findByTestId("formal-generator");
  });
  it("retries an unknown bind using the same session and draft identity", async () => {
    api.append.mockRejectedValueOnce(new Error("network lost"));
    render(
      <>
        <Toaster />
        <CanvasAssistantPanel
          canvasID={canvas}
          projectID={project}
          onClose={() => {}}
        />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "重试" }));
    await screen.findByTestId("formal-generator");
    expect(api.draft).toHaveBeenCalledTimes(1);
    expect(api.append.mock.calls[1]![0]).toEqual(api.append.mock.calls[0]![0]);
    expect(api.append.mock.calls[1]![1]).toEqual(api.append.mock.calls[0]![1]);
  });
  it("late history cannot open a new session after the request scope changes", async () => {
    setCreationScope(canvas);
    const history = Promise.withResolvers<unknown>();
    api.list.mockReturnValueOnce(history.promise);
    render(
      <CanvasAssistantPanel
        canvasID={canvas}
        projectID={project}
        onClose={mockFn()}
      />,
    );
    await act(async () => {
      setCreationScope(project);
      history.resolve({ items: [] });
    });
    expect(api.create).not.toHaveBeenCalled();
    expect(api.list.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it("a resumed save guard cannot continue the old conversation in a new scope", async () => {
    setCreationScope(canvas);
    const saveGuard = Promise.withResolvers<boolean>();
    api.guard.mockReturnValueOnce(saveGuard.promise);
    api.list.mockResolvedValueOnce({
      items: [
        {
          id: draft,
          canvas_id: canvas,
          project_id: project,
          title: "现有会话",
          revision: 2,
          turns: [{ draft_id: draft, operation_id: canvas }],
        },
      ],
    });
    render(
      <CanvasAssistantPanel
        canvasID={canvas}
        projectID={project}
        onClose={mockFn()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "继续对话" }));
    expect(api.guard).toHaveBeenCalledTimes(1);
    await act(async () => {
      setCreationScope(project);
      saveGuard.resolve(true);
    });
    expect(api.read).not.toHaveBeenCalled();
    expect(api.draft).not.toHaveBeenCalled();
  });
  it("retrying an uncertain bind cannot send its frozen draft from a retired scope", async () => {
    setCreationScope(canvas);
    api.append.mockRejectedValueOnce(new Error("network lost"));
    render(
      <>
        <Toaster />
        <CanvasAssistantPanel
          canvasID={canvas}
          projectID={project}
          onClose={mockFn()}
        />
      </>,
    );
    const retry = await screen.findByRole("button", { name: "重试" });
    await act(async () => setCreationScope(project));
    fireEvent.click(retry);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.append).toHaveBeenCalledTimes(1);
  });
  it("does not mount a foreign canvas response", async () => {
    api.create.mockResolvedValue({
      id: draft,
      canvas_id: draft,
      project_id: project,
      title: "Foreign",
      revision: 1,
      turns: [],
    });
    render(
      <>
        <Toaster />
        <CanvasAssistantPanel
          canvasID={canvas}
          projectID={project}
          onClose={() => {}}
        />
      </>,
    );
    await screen.findByRole("button", { name: "重试" });
    expect(api.draft).not.toHaveBeenCalled();
    expect(screen.queryByTestId("formal-generator")).toBeNull();
  });
  it("restores an existing empty draft and blocks another empty session", async () => {
    api.list.mockResolvedValue({
      items: [
        {
          id: draft,
          canvas_id: canvas,
          project_id: project,
          title: "新对话",
          revision: 2,
          turns: [{ draft_id: draft }],
        },
      ],
    });
    render(
      <>
        <Toaster />
        <CanvasAssistantPanel
          canvasID={canvas}
          projectID={project}
          onClose={() => {}}
        />
      </>,
    );
    const editor = await screen.findByTestId("formal-generator");
    expect(editor.getAttribute("data-presentation")).toBe("assistant");
    expect(api.create).not.toHaveBeenCalled();
    expect(api.append).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "新建会话" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "新建会话" }).title).toBe(
      "仅支持新建一个空会话",
    );
  });
  it("source shortcuts insert a request through the bound composer without creating a task", async () => {
    render(
      <>
        <Toaster />
        <CanvasAssistantPanel
          canvasID={canvas}
          projectID={project}
          onClose={() => {}}
        />
      </>,
    );
    await screen.findByTestId("formal-generator");
    fireEvent.click(screen.getByRole("button", { name: "／ 剧本开发" }));
    expect(api.insert).toHaveBeenCalledWith([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "/ 剧本开发：根据我的创意完善故事、人物和剧本",
          },
        ],
      },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "使用技能" }));
    fireEvent.click(await screen.findByRole("button", { name: /海报设计/ }));
    expect(api.insert).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.append).toHaveBeenCalledTimes(1);
  });
});
