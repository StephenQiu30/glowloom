"use client";

import type { Transaction } from "@tiptap/pm/state";

import { useEffect, type ComponentProps, type ReactNode } from "react";
import type { EditorView } from "@tiptap/pm/view";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { EditorSurface, useEditorSurface } from "./editor-surface";
import {
  ComposerSession,
  composerEditorOptions,
  type ComposerOptions,
  type ComposerSnapshot,
} from "./composer-session";

/** Keep the active text selection while invoking an inline editor shortcut. */
export function PromptShortcutButton(
  props: Pick<
    ComponentProps<typeof Button>,
    "aria-label" | "disabled" | "onClick" | "className" | "children"
  >,
) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onMouseDown={(event) => event.preventDefault()}
      {...props}
    />
  );
}

/** The owner supplies one stable replica per mounted editing instance, never per mode.
 * All model changes are transactions within that owner.
 */
export function PromptEditor({
  onReady,
  onDispose,
  onSkillShortcut,
  onRequestSave,
  onRequestSubmit,
  onChange,
  placeholder,
  placeholderContent,
  className,
  inputGroup = false,
  editable = true,
  label = "创作提示词",
  ...options
}: ComposerOptions & {
  onReady: (session: ComposerSession) => void;
  onChange?: (snapshot: ComposerSnapshot, transaction?: Transaction) => void;
  onDispose?: () => void;
  onSkillShortcut?: () => void;
  onRequestSave?: (snapshot: ComposerSnapshot) => void;
  onRequestSubmit?: () => void;
  placeholder?: string;
  placeholderContent?: ReactNode;
  className?: string;
  inputGroup?: boolean;
  editable?: boolean;
  label?: string;
}) {
  const editorOptions = composerEditorOptions(options);
  function requestSkill(view: EditorView) {
    if (!onSkillShortcut || !view.editable || view.composing) return false;
    const { empty, $from } = view.state.selection;
    if (!empty) return false;
    const previous = $from.parent.textBetween(
      Math.max(0, $from.parentOffset - 1),
      $from.parentOffset,
      "",
      " ",
    );
    if (previous && !/[\s\p{Script=Han}，。！？、；：]/u.test(previous))
      return false;
    onSkillShortcut();
    return true;
  }
  const editor = useEditorSurface(
    "prompt",
    {
      ...editorOptions,
      editorProps: {
        ...editorOptions.editorProps,
        handleKeyDown: (view, event) =>
          event.key === "/" &&
          !event.isComposing &&
          event.keyCode !== 229 &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          requestSkill(view),
        handleTextInput: (view, _from, _to, text) =>
          text === "/" && requestSkill(view),
      },
      onCreate: ({ editor }) => onReady(new ComposerSession(editor)),
      onDestroy: () => onDispose?.(),
    },
    [options.contextKey, options.replicaId],
    {
      "aria-label": label,
      ...(onSkillShortcut ? { "aria-keyshortcuts": "/" } : {}),
      ...(placeholder === undefined
        ? {}
        : { "data-placeholder": placeholder, "aria-placeholder": placeholder }),
      ...(placeholderContent ? { "data-placeholder-custom": "" } : {}),
      ...(className === undefined
        ? {}
        : { class: cn("prompt-editor", className) }),
      ...(inputGroup ? { "data-slot": "input-group-control" } : {}),
    },
    editable,
  );
  useEffect(() => {
    if (!editor) return;
    const changed = ({ transaction }: { transaction: Transaction }) => {
      const snapshot = new ComposerSession(editor).snapshot();
      onChange?.(snapshot, transaction);
    };
    editor.on("transaction", changed);
    if (onRequestSave) editor.on("composerSaveRequested", onRequestSave);
    if (onRequestSubmit) editor.on("composerSubmitRequested", onRequestSubmit);
    return () => {
      editor.off("transaction", changed);
      if (onRequestSave) editor.off("composerSaveRequested", onRequestSave);
      if (onRequestSubmit)
        editor.off("composerSubmitRequested", onRequestSubmit);
    };
  }, [editor, onRequestSave, onRequestSubmit, onChange]);

  return (
    <EditorSurface
      editor={editor}
      className="w-full min-w-0 flex-1"
      placeholderContent={placeholderContent}
    />
  );
}
