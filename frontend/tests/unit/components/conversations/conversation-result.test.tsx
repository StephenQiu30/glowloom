import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

import { afterEach, expect, it, jest } from "@jest/globals";

import { mockFn, restoreGlobals, stubGlobal } from "../../../test-mocks";

jest.doMock("next/dynamic", () => ({
  __esModule: true,
  default:
    () =>
    ({
      id,
      onReuse,
      presentation,
    }: {
      id: string;
      presentation?: string;
      onReuse?: (task: { editor_draft: unknown }) => void;
    }) => (
      <button
        data-presentation={presentation}
        onClick={() => onReuse?.({ editor_draft: taskDraft() })}
      >
        {id}
      </button>
    ),
}));

const { ConversationResults } =
  require("@/components/conversations/conversation-result") as typeof import("@/components/conversations/conversation-result");
const { emptyPromptDraft } =
  require("@/components/generation/prompt-document") as typeof import("@/components/generation/prompt-document");

function taskDraft() {
  return {
    ...emptyPromptDraft(),
    mode: "text2image",
    modelVersion: "fixture-model-version",
  };
}
afterEach(cleanup);
it("uses formal operation identities once and only returns a draft for explicit reuse", () => {
  const id = "11111111-1111-4111-8111-111111111111",
    reuse = mockFn();
  const part = (content: string, kind = "operation") => ({
    run_id: "run",
    message_id: content,
    conversation_id: 1,
    sequence: "1:1",
    part_index: 0,
    kind,
    content,
  });
  render(
    <ConversationResults
      projectID="project"
      messages={[
        part(id),
        part(id),
        part("javascript:alert(1)"),
        part("assistant text", "assistant"),
      ]}
      onReuse={reuse}
    />,
  );
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.getByRole("button").getAttribute("data-presentation")).toBe(
    "conversation",
  );
  expect(reuse).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button"));
  expect(reuse).toHaveBeenCalledWith(taskDraft());
});

it("keeps original positions when operation messages arrived in reverse order", () => {
  const ids = [
    "11111111-1111-4111-8111-111111111111",
    "22222222-2222-4222-8222-222222222222",
  ];
  const messages = ids
    .map((content) => ({
      run_id: "run",
      message_id: content,
      conversation_id: 1,
      sequence: "1:1",
      part_index: 0,
      kind: "operation",
      content,
    }))
    .reverse();
  render(
    <ConversationResults
      projectID="project"
      messages={messages}
      operationIDs={ids}
      orderedBatch
    />,
  );
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(ids);
});

it("defers offscreen operation reads until the result approaches the viewport", async () => {
  let intersect!: IntersectionObserverCallback;
  let target!: Element;
  const unobserve = mockFn();
  stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe(element: Element) {
        target = element;
      }
      unobserve = unobserve;
      disconnect() {}
    },
  );
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    render(<ConversationResults projectID="project" operationID={id} />);
    expect(screen.queryByText(id)).toBeNull();
    await act(async () =>
      intersect(
        [{ isIntersecting: true, target } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    expect(screen.getByText(id)).toBeTruthy();
    expect(unobserve).toHaveBeenCalledWith(target);
  } finally {
    restoreGlobals();
  }
});
