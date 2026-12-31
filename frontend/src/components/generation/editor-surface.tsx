"use client";

import { useEffect, useMemo, type DependencyList, type ReactNode } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import type { Editor, EditorOptions } from "@tiptap/core";

import { cn } from "cn";

/** Shared Tiptap lifecycle for prompt and document schemas. */
export function useEditorSurface(
  variant: "prompt" | "document",
  options: Partial<EditorOptions>,
  dependencies: DependencyList,
  attributes: Record<string, string>,
  editable = true,
) {
  const schemaProps = options.editorProps;
  const editorProps = useMemo<EditorOptions["editorProps"]>(
    () => ({
      ...schemaProps,
      attributes: (state) => ({
        ...(typeof schemaProps?.attributes === "function"
          ? schemaProps.attributes(state)
          : schemaProps?.attributes),
        ...attributes,
        ...(variant === "document" && {
          class: cn(attributes.class, "typeset typeset-document"),
        }),
        "data-creation-editor": variant,
        // :only-child ignores text nodes. A single hard break between two
        // lines must not make a filled prompt look like an empty paragraph.
        "data-editor-empty": String(
          state.doc.childCount === 1 &&
            state.doc.firstChild?.type.name === "paragraph" &&
            state.doc.firstChild.content.size === 0,
        ),
      }),
    }),
    [attributes, schemaProps, variant],
  );
  const editor = useEditor(
    {
      ...options,
      editable,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      editorProps,
    },
    dependencies,
  );
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (
      editor.options.editorProps !== editorProps ||
      editor.options.editable !== editable
    )
      editor.setOptions({ editorProps, editable });
  }, [editor, editable, editorProps]);
  return editor;
}

export function EditorSurface({
  editor,
  className,
  placeholderContent,
}: {
  editor: Editor | null;
  className?: string;
  placeholderContent?: ReactNode;
}) {
  if (!placeholderContent)
    return <EditorContent editor={editor} className={className} />;
  return (
    <div className={cn("prompt-with-hint relative", className)}>
      <EditorContent editor={editor} />
      <div className="prompt-inline-hint">{placeholderContent}</div>
    </div>
  );
}
