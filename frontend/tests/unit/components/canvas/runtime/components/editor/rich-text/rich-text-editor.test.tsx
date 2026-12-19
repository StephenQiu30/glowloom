import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import type {
  RichTextDocument,
  RichTextInputProps,
} from "@/components/canvas-editor/runtime/components/editor/types/rich-text.ts";

import { afterEach, beforeAll, expect, it, jest } from "@jest/globals";

import { mockFn } from "../../../../../../../test-mocks";

const state = (() => ({ editor: null as Editor | null }))();

jest.doMock("@tiptap/react", () => {
  const tiptap =
    jest.requireActual<typeof import("@tiptap/react")>("@tiptap/react");
  return {
    ...tiptap,
    useEditor: (...args: Parameters<typeof tiptap.useEditor>) => {
      const editor = tiptap.useEditor(...args);
      state.editor = editor;
      return editor;
    },
  };
});

const { RichTextEditor } =
  require("@/components/canvas-editor/runtime/components/editor/rich-text/rich-text-editor.tsx") as typeof import("@/components/canvas-editor/runtime/components/editor/rich-text/rich-text-editor.tsx");
const { documentText } =
  require("@/components/canvas-editor/runtime/components/editor/lib/rich-text-document.ts") as typeof import("@/components/canvas-editor/runtime/components/editor/lib/rich-text-document.ts");

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterEach(() => {
  cleanup();
  state.editor = null;
});
it("协作正文换行后，父级重绘不会再次写入空段落，键盘仍可输入", async () => {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("body");
  const change = mockFn();
  const input = (label: string, disabled = false) => (
    <RichTextEditor
      documentMode
      value=""
      aria-label={label}
      disabled={disabled}
      collaboration={{ fragment, markChanged: () => true }}
      onChange={change}
    />
  );
  const view = render(input("文本节点内容"));
  await waitFor(() => expect(state.editor).not.toBeNull());
  const editor = state.editor!;
  act(() => {
    editor.commands.insertContent("车窗映出一座桥。");
    editor.commands.splitBlock();
  });
  const afterEnter = editor.getJSON();
  expect(afterEnter.content).toHaveLength(2);
  const updates = jest.fn();
  doc.on("update", updates);
  view.rerender(input("文本节点内容"));
  view.rerender(input("文本节点内容"));
  expect(updates).not.toHaveBeenCalled();
  expect(editor.getJSON()).toEqual(afterEnter);
  expect(state.editor).toBe(editor);
  act(() => {
    editor.commands.insertContent("镜头向远处移动。");
  });
  expect(editor.getText()).toBe("车窗映出一座桥。\n\n镜头向远处移动。");
  expect(fragment.toString()).toContain("镜头向远处移动。");
  view.rerender(input("预览正文", true));
  expect(
    screen
      .getByRole("textbox", { name: "预览正文" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(editor.isEditable).toBe(false);
  view.unmount();
  doc.destroy();
});

it("rejects an oversized paste before applying it and retains the prior editable text", async () => {
  const change = mockFn();
  render(
    <RichTextEditor
      value="已有输入"
      documentMode
      onChange={change}
      acceptDocument={(doc) => documentText(doc.content).length <= 12}
    />,
  );
  await waitFor(() => expect(state.editor).not.toBeNull());
  const editor = state.editor!;
  act(() => {
    editor.commands.insertContent("超大粘贴内容".repeat(100));
  });
  expect(editor.getText()).toBe("已有输入");
  expect(change).not.toHaveBeenCalled();
  act(() => {
    editor.commands.insertContent("新输入");
  });
  expect(editor.getText()).toContain("新输入");
  expect(change).toHaveBeenCalledTimes(1);
});

it("continues to apply authoritative content while local editing is disabled", async () => {
  const change = mockFn();
  const view = render(
    <RichTextEditor
      value="旧内容"
      documentMode
      disabled
      onChange={change}
      acceptDocument={() => false}
    />,
  );
  await waitFor(() => expect(state.editor).not.toBeNull());
  view.rerender(
    <RichTextEditor
      value="服务器新内容"
      documentMode
      disabled
      onChange={change}
      acceptDocument={() => false}
    />,
  );
  expect(state.editor!.getText()).toBe("服务器新内容");
  expect(change).not.toHaveBeenCalled();
});

it("对齐改变通过原正文回调保存，撤销与重开保留格式", async () => {
  const change = mockFn();
  const view = render(
    <RichTextEditor value="对齐正文" documentMode onChange={change} />,
  );
  await waitFor(() => expect(state.editor).not.toBeNull());
  expect(screen.getByRole("button", { name: "段落对齐" })).not.toBeNull();
  const editor = state.editor!;
  act(() => {
    editor.commands.setTextAlign("center");
  });
  expect(editor.getJSON().content?.[0].attrs?.textAlign).toBe("center");
  const saved = change.mock.calls.at(-1)![1];
  expect(saved.content.content[0].attrs.textAlign).toBe("center");
  act(() => {
    editor.commands.undo();
  });
  expect(editor.getJSON().content?.[0].attrs?.textAlign).toBeNull();
  act(() => {
    editor.commands.redo();
  });
  expect(editor.getJSON().content?.[0].attrs?.textAlign).toBe("center");
  view.unmount();
  render(
    <RichTextEditor
      value="对齐正文"
      document={saved}
      documentMode
      disabled
      onChange={change}
    />,
  );
  await waitFor(() => expect(state.editor?.isDestroyed).toBe(false));
  expect(state.editor!.getJSON().content?.[0].attrs?.textAlign).toBe("center");
  expect(
    screen.getByRole("button", { name: "段落对齐" }).hasAttribute("disabled"),
  ).toBe(true);
});

it("expands the same text editor without losing the selection or references and ignores Escape during composition", async () => {
  const mention = {
    type: "reference",
    attrs: { referenceId: "saved-reference" },
  };
  const document: RichTextDocument = {
    schemaVersion: 1,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "中文😀" }, mention, mention],
        },
      ],
    },
  };
  const change = mockFn();
  render(
    <RichTextEditor
      aria-label="文本节点内容"
      value={documentText(document.content)}
      document={document}
      documentMode
      onChange={change}
    />,
  );
  await waitFor(() => expect(state.editor).not.toBeNull());
  const editor = state.editor!;
  act(() => {
    editor.commands.setTextSelection(2);
  });
  const selected = editor.state.selection.toJSON();
  fireEvent.click(screen.getByRole("button", { name: "展开文档编辑" }));
  const expanded = await screen.findByRole("dialog", { name: "编辑文档" });
  const textbox = screen.getByRole("textbox", { name: "文本节点内容" });
  expect(state.editor).toBe(editor);
  expect(editor.state.selection.toJSON()).toEqual(selected);
  fireEvent.compositionStart(textbox);
  fireEvent.keyDown(textbox, {
    key: "Escape",
    isComposing: true,
    keyCode: 229,
  });
  expect(screen.getByRole("dialog", { name: "编辑文档" })).toBe(expanded);
  expect(change).not.toHaveBeenCalled();
  fireEvent.compositionEnd(textbox);
  await waitFor(() => expect(editor.view.composing).toBe(false));
  fireEvent.keyDown(textbox, { key: "Escape" });
  expect(screen.queryByRole("dialog", { name: "编辑文档" })).toBeNull();
  expect(state.editor).toBe(editor);
  expect(editor.state.selection.toJSON()).toEqual(selected);
  expect(editor.getJSON().content?.[0].content?.slice(1)).toEqual([
    mention,
    mention,
  ]);
});

it("imports a structured text document through the existing editor", async () => {
  const change = jest.fn<RichTextInputProps["onChange"]>();
  render(<RichTextEditor value="导入前" documentMode onChange={change} />);
  await waitFor(() => expect(state.editor).not.toBeNull());
  const document: RichTextDocument = {
    schemaVersion: 1,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "导入后" },
            { type: "reference", attrs: { referenceId: "imported-reference" } },
          ],
        },
      ],
    },
  };
  const input = screen.getByLabelText("选择结构化文档");
  const file = new File([JSON.stringify(document)], "document.json", {
    type: "application/json",
  });
  Object.defineProperty(file, "text", {
    value: async () => JSON.stringify(document),
  });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() =>
    expect(change).toHaveBeenCalledWith("导入后[引用]", expect.anything()),
  );
  const result = change.mock.calls.at(-1)![1];
  expect(result.content.content?.[0].content).toEqual(
    document.content.content?.[0].content,
  );
});
