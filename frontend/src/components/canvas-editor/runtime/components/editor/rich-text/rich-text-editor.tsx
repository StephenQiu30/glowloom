"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  EditorSurface,
  useEditorSurface,
} from "@/components/generation/editor-surface";
import {
  textToolbarAnchor,
  TEXT_TOOLBAR_OFFSET,
} from "@/components/canvas-editor/lib/canvas-work-area";
import { Toolbar } from "@/components/ui/toolbar";
import { Node, Extension, type Editor, type EditorOptions } from "@tiptap/core";
import Mention, { type MentionOptions } from "@tiptap/extension-mention";
import Placeholder from "@tiptap/extension-placeholder";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { history } from "@tiptap/pm/history";
import { DOMParser as ProseMirrorDOMParser } from "@tiptap/pm/model";
import {
  type NodeTextBinding,
  persistentRichText,
  isImeComposing,
} from "@glowloom/canvas";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TextAlign from "@tiptap/extension-text-align";
import Collaboration from "@tiptap/extension-collaboration";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { XmlFragment } from "yjs";
import { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  Bold,
  Italic,
  Underline,
  Strikethrough,
  ChevronDown,
  Type,
  X,
  List,
  ListOrdered,
  Quote,
  Undo2,
  Redo2,
  Maximize2,
  Download,
  AtSign,
  FileText,
  ImageIcon,
  Video,
  Music2,
  Group,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Toggle } from "@/components/ui/toggle";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { MediaPreview } from "@/components/canvas/runtime/components/generation/workspace/media-preview";
import { PreviewImage } from "@/components/canvas/runtime/components/media/preview-image";
import { isPlainEnterKey } from "../../../lib/keyboard-event.ts";
import { cn } from "cn";
import {
  documentForText,
  documentText,
  parseRichTextDocument,
  referenceToken,
  textToDocument,
} from "../lib/rich-text-document.ts";
import type {
  RichTextDocument,
  RichTextInputProps,
  RichTextReference,
} from "../types/rich-text.ts";

type MentionMenu = {
  items: RichTextReference[];
  rect: DOMRect | null;
  select: (reference: RichTextReference) => void;
  active: number;
};

const emptyReferences: RichTextReference[] = [];
const ReferenceContext = createContext<RichTextReference[]>(emptyReferences);

function ReferenceChip({ node }: NodeViewProps) {
  const references = useContext(ReferenceContext);
  const reference = references.find(
    (item) => item.id === String(node.attrs.id ?? node.attrs.referenceId),
  );
  const [preview, setPreview] = useState(false);
  const label = reference?.label ?? String(node.attrs.label ?? "素材引用");
  if (preview && (reference?.kind !== "image" || !reference.previewUrl))
    setPreview(false);
  return (
    <NodeViewWrapper
      as="span"
      data-type="mention"
      data-id={node.attrs.id ?? undefined}
      data-label={node.attrs.label ?? undefined}
      {...{ token: node.attrs.token ?? undefined }}
      contentEditable={false}
      className="rich-text-reference"
    >
      <Button
        variant="secondary"
        size="sm"
        type="button"
        className="rich-text-reference-button"
        aria-label={
          reference?.kind === "image" && reference.previewUrl
            ? `预览引用：${reference.title}`
            : `引用：${reference?.title ?? label}`
        }
        onClick={() => {
          if (reference?.kind === "image" && reference.previewUrl)
            setPreview(true);
        }}
      >
        {reference?.kind === "image" && reference.previewUrl ? (
          <PreviewImage
            src={reference.previewUrl}
            alt=""
            className="size-6 rounded object-cover"
          />
        ) : (
          <ReferenceIcon kind={reference?.kind ?? "text"} />
        )}
        <Typeset as="span" className="truncate">
          {label}
        </Typeset>
      </Button>
      {preview && reference?.previewUrl ? (
        <MediaPreview
          src={reference.previewUrl}
          alt={reference.title}
          open
          onOpenChange={setPreview}
          style={{ display: "none" }}
        />
      ) : null}
    </NodeViewWrapper>
  );
}

function ReferenceIcon({ kind }: { kind: RichTextReference["kind"] }) {
  const Icon =
    kind === "image"
      ? ImageIcon
      : kind === "video"
        ? Video
        : kind === "audio"
          ? Music2
          : kind === "group"
            ? Group
            : FileText;
  return <Icon aria-hidden="true" className="size-4 shrink-0" />;
}

const authoritativeDocument = new PluginKey("glowloom-authoritative-document");

function createEditorExtensions({
  documentMode,
  inlineFormattingOnly,
  collaborationFragment,
  mentionKey,
  readProps,
  readMenu,
  updateMenu,
}: {
  documentMode?: boolean;
  inlineFormattingOnly?: boolean;
  collaborationFragment?: XmlFragment;
  mentionKey: PluginKey;
  readProps: () => RichTextInputProps;
  readMenu: () => MentionMenu | null;
  updateMenu: (menu: MentionMenu | null) => void;
}) {
  let blockedLength = false;
  const fullDocument = documentMode && !inlineFormattingOnly;
  const extensions = [
    Node.create({
      name: "reference",
      group: "inline",
      inline: true,
      atom: true,
      addAttributes() {
        return { referenceId: { default: null } };
      },
      parseHTML() {
        return [
          {
            tag: "span[data-reference-id]",
            getAttrs: (element) => ({
              referenceId: element.getAttribute("data-reference-id"),
            }),
          },
        ];
      },
      renderHTML({ node }) {
        return [
          "span",
          { "data-reference-id": node.attrs.referenceId },
          "[引用]",
        ];
      },
      renderText() {
        return "[引用]";
      },
      addNodeView() {
        return ReactNodeViewRenderer(ReferenceChip);
      },
    }),
    StarterKit.configure({
      undoRedo: collaborationFragment ? false : {},
      heading: fullDocument ? { levels: [1, 2, 3] } : false,
      bold: documentMode ? {} : false,
      italic: documentMode ? {} : false,
      underline: documentMode ? {} : false,
      strike: documentMode ? {} : false,
      bulletList: fullDocument ? {} : false,
      orderedList: fullDocument ? {} : false,
      listItem: fullDocument ? {} : false,
      listKeymap: fullDocument ? {} : false,
      blockquote: fullDocument ? {} : false,
      code: fullDocument ? {} : false,
      codeBlock: fullDocument ? {} : false,
      horizontalRule: fullDocument ? {} : false,
      link: fullDocument
        ? { openOnClick: false, protocols: ["https", "http"] }
        : false,
    }),
    ...(fullDocument
      ? [
          TextAlign.configure({
            types: ["paragraph", "heading"],
            alignments: ["left", "center", "right"],
          }),
        ]
      : []),
    ...(collaborationFragment
      ? [Collaboration.configure({ fragment: collaborationFragment })]
      : []),
    Placeholder.configure({
      placeholder: () => readProps().placeholder ?? "请输入内容…",
    }),
    Mention.extend<MentionOptions<RichTextReference, RichTextReference>>({
      addAttributes() {
        return { ...this.parent?.(), token: { default: null } };
      },
      addNodeView() {
        return ReactNodeViewRenderer(ReferenceChip);
      },
    }).configure({
      HTMLAttributes: { class: "rich-text-mention" },
      deleteTriggerWithBackspace: true,
      renderText: ({ node }) =>
        String(node.attrs.token ?? node.attrs.label ?? ""),
      suggestion: {
        pluginKey: mentionKey,
        items: ({ query }: { query: string }) =>
          (readProps().references ?? emptyReferences)
            .filter((r) =>
              `${r.label} ${r.title} ${r.text ?? ""}`
                .toLowerCase()
                .includes(query.toLowerCase()),
            )
            .slice(0, 20),
        command: ({
          editor: activeEditor,
          range,
          props: item,
        }: {
          editor: Editor;
          range: { from: number; to: number };
          props: RichTextReference;
        }) => {
          activeEditor
            .chain()
            .focus()
            .insertContentAt(range, [
              {
                type: "mention",
                attrs: {
                  id: item.id,
                  label: item.label,
                  token: referenceToken(item),
                },
              },
              { type: "text", text: " " },
            ])
            .run();
        },
        render: () => {
          const update = (
            state: SuggestionProps<RichTextReference, RichTextReference>,
          ) =>
            updateMenu(
              state.items.length
                ? {
                    items: state.items,
                    rect: state.clientRect?.() ?? null,
                    select: state.command,
                    active: 0,
                  }
                : null,
            );
          return {
            onStart: update,
            onUpdate: update,
            onExit: () => updateMenu(null),
            onKeyDown: ({ event, view }) => {
              if (isImeComposing(event)) return false;
              const current = readMenu();
              if (!current) return false;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                updateMenu({
                  ...current,
                  active:
                    (current.active +
                      (event.key === "ArrowDown" ? 1 : -1) +
                      current.items.length) %
                    current.items.length,
                });
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") {
                current.select(current.items[current.active]);
                return true;
              }
              if (event.key === "Escape") {
                exitSuggestion(view, mentionKey);
                return true;
              }
              return false;
            },
          };
        },
      },
    }),
    Extension.create({
      name: "glowloom-content-limit",
      addProseMirrorPlugins() {
        return [
          new Plugin({
            filterTransaction(transaction, state) {
              if (transaction.getMeta(authoritativeDocument)) return true;
              if (
                readProps().collaboration &&
                transaction.getMeta(ySyncPluginKey)?.isChangeOrigin
              )
                return true;
              if (
                transaction.docChanged &&
                readProps().acceptDocument?.({
                  schemaVersion: 1,
                  content: persistentRichText(transaction.doc.toJSON()),
                }) === false
              )
                return false;
              const max = readProps().maxLength;
              const count =
                readProps().countCharacters ??
                ((value: string) => value.length);
              const length = count(documentText(transaction.doc.toJSON()));
              if (
                transaction.docChanged &&
                max &&
                length > max &&
                length > count(documentText(state.doc.toJSON()))
              ) {
                if (!blockedLength) {
                  blockedLength = true;
                  queueMicrotask(() => toast.error(`内容最多 ${max} 个字符`));
                }
                return false;
              }
              blockedLength = false;
              return true;
            },
          }),
        ];
      },
    }),
  ];
  return inlineFormattingOnly
    ? extensions.filter(
        (extension) =>
          extension.name !== "mention" && extension.name !== "reference",
      )
    : extensions;
}

function readEditorDraft(
  editor: Editor | null,
  binding: NodeTextBinding | undefined,
  force = false,
) {
  if (!editor || editor.isDestroyed || !binding?.protectDraft) return null;
  const contentDOM = editor.view.dom.cloneNode(true) as HTMLElement;
  // ProseMirror adds this caret padding after empty blocks and real breaks.
  // It belongs to the view; parsing it as content creates a permanent draft.
  contentDOM
    .querySelectorAll("br.ProseMirror-trailingBreak")
    .forEach((node) => node.remove());
  const content = persistentRichText(
    ProseMirrorDOMParser.fromSchema(editor.schema)
      .parse(contentDOM, { preserveWhitespace: "full" })
      .toJSON(),
  );
  if (
    force ||
    editor.view.composing ||
    binding.isAttached?.() === false ||
    JSON.stringify(content) !==
      JSON.stringify(persistentRichText(editor.getJSON()))
  )
    return parseRichTextDocument({ schemaVersion: 1, content });
  return null;
}

function EditorAnchor({
  editor,
  children,
}: {
  editor: Editor | null;
  children: React.ReactNode;
}) {
  const toolbarAnchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect() {
          if (!editor || editor.isDestroyed || !editor.isInitialized)
            return new DOMRect();
          const root =
            editor.view.dom.closest("[data-rich-text-scope]") ??
            editor.view.dom;
          const viewport = root.closest(".canvas-editor-viewport");
          const rect = root.getBoundingClientRect();
          return viewport
            ? textToolbarAnchor(rect, viewport.getBoundingClientRect())
            : rect;
        },
      },
    }),
    [editor],
  );
  return (
    <>
      {editor && <PopoverAnchor virtualRef={toolbarAnchor} />}
      {children}
    </>
  );
}

export function RichTextEditor({ rootRef, ...props }: RichTextInputProps) {
  const editorInstance = useRef<Editor | null>(null);
  const latest = useRef({ ...props });
  const lastEmitted = useRef(props.value);
  const lastDocument = useRef<RichTextDocument | undefined>(props.document);
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = props.expandedView?.open ?? localExpanded;
  const setExpanded = (open: boolean) => {
    if (props.expandedView) props.expandedView.onOpenChange(open);
    else setLocalExpanded(open);
  };
  const expandedRef = useRef(false);
  const focusFrame = useRef<number | null>(null);
  const [menu, setMenu] = useState<MentionMenu | null>(null);
  const menuRef = useRef<MentionMenu | null>(null);
  const readProps = useCallback(() => latest.current, []);
  const readMenu = useCallback(() => menuRef.current, []);
  const mentionKey = useMemo(() => new PluginKey("glowloom-reference"), []);
  useLayoutEffect(() => {
    latest.current = { ...props };
    expandedRef.current = expanded;
  }, [props, expanded]);

  const scheduleExpandedFocus = useCallback((open: boolean) => {
    if (!editorInstance.current) {
      // The owning toolbar can outlive a fullscreen editor that only mounts
      // while open. Radix reports its close after that editor's layout cleanup.
      if (!open) latest.current.expandedView?.onCloseAutoFocus?.();
      return;
    }
    if (expandedRef.current !== open) return;
    if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      focusFrame.current = null;
      const activeEditor = editorInstance.current;
      if (
        expandedRef.current !== open ||
        !activeEditor ||
        activeEditor.isDestroyed
      )
        return;
      const restoreTrigger = latest.current.expandedView?.onCloseAutoFocus;
      if (!open && restoreTrigger) restoreTrigger();
      else if (activeEditor.view.dom.isConnected) {
        // The editor is already mounted in its destination. The Tiptap focus
        // command queues another frame that can outlive the expansion.
        activeEditor.view.focus();
        activeEditor.commands.scrollIntoView();
      }
    });
  }, []);
  useLayoutEffect(
    () => () => {
      if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
      focusFrame.current = null;
    },
    [],
  );

  const updateMenu = useCallback((next: MentionMenu | null) => {
    menuRef.current = next;
    setMenu(next);
  }, []);

  const extensions = useMemo(
    // Tiptap invokes the supplied readers from plugin events, after render.
    // eslint-disable-next-line react-hooks/refs
    () =>
      createEditorExtensions({
        documentMode: props.collaboration?.fragment ? true : props.documentMode,
        inlineFormattingOnly: props.inlineFormattingOnly,
        collaborationFragment: props.collaboration?.fragment,
        mentionKey,
        readProps,
        readMenu,
        updateMenu,
      }),
    [
      props.documentMode,
      props.inlineFormattingOnly,
      props.collaboration?.fragment,
      mentionKey,
      updateMenu,
      readProps,
      readMenu,
    ],
  );

  // Handlers read the latest committed props through refs. A parent redraw
  // must not drive a ProseMirror view update back into the shared fragment.
  const editorProps = useMemo<EditorOptions["editorProps"]>(
    () => ({
      handleKeyDown: (view, event) => {
        if (view.composing || isImeComposing(event) || menuRef.current)
          return false;
        if (event.key === "Escape") {
          if (expandedRef.current) {
            if (latest.current.expandedView)
              latest.current.expandedView.onOpenChange(false);
            else setLocalExpanded(false);
            return true;
          }
          if (latest.current.onEscape) {
            latest.current.onEscape();
            return true;
          }
        }
        const submitKey =
          latest.current.submitShortcut === "mod-enter"
            ? event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.shiftKey &&
              !event.altKey
            : isPlainEnterKey(event);
        if (latest.current.onSubmit && submitKey) {
          if (!event.repeat) latest.current.onSubmit();
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        if (latest.current.documentMode) return false;
        const plain = event.clipboardData?.getData("text/plain");
        if (plain === undefined) return false;
        editorInstance.current?.commands.insertContent(
          textToDocument(plain, latest.current.references).content ?? [],
        );
        return true;
      },
    }),
    [],
  );
  const label = props["aria-label"] ?? props.placeholder ?? "文字内容";
  const invalid = props["aria-invalid"];
  const attributes = useMemo(
    () => ({
      id: props.id ?? "",
      class: "rich-text-surface thin-scrollbar",
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": label,
      "aria-invalid": String(Boolean(invalid)),
      "aria-required": String(Boolean(props.required)),
      "aria-disabled": String(Boolean(props.disabled)),
    }),
    [props.id, label, invalid, props.required, props.disabled],
  );

  const editor = useEditorSurface(
    props.documentMode ? "document" : "prompt",
    {
      extensions,
      content: props.collaboration?.fragment
        ? undefined
        : documentForText(props.value, props.document, props.references),
      autofocus: props.autoFocus && !props.documentMode ? "end" : false,
      editorProps,
      onUpdate: ({ editor: activeEditor, transaction }) => {
        const binding = latest.current.collaboration;
        if (binding?.isAttached?.() === false) {
          if (!transaction.getMeta(ySyncPluginKey)?.isChangeOrigin)
            binding.protectDraft?.(
              readEditorDraft(activeEditor, binding, true),
            );
          return;
        }
        if (
          latest.current.collaboration &&
          !transaction.getMeta(ySyncPluginKey)?.isChangeOrigin
        ) {
          binding?.protectDraft?.(readEditorDraft(activeEditor, binding));
          if (binding?.markChanged() === false) return;
        }
        const document = parseRichTextDocument({
          schemaVersion: 1,
          content: persistentRichText(activeEditor.getJSON()),
        });
        const value = documentText(document.content);
        lastEmitted.current = value;
        lastDocument.current = document;
        latest.current.onChange(value, document);
      },
    },
    [props.collaboration?.fragment],
    attributes,
    !props.disabled,
  );

  // A document card replaces its read view on double click. Tiptap's default
  // delayed autofocus leaves one painted frame in which typing still lands
  // on the card, and can reset a selection the user has already made.
  useLayoutEffect(() => {
    if (
      !props.autoFocus ||
      !props.documentMode ||
      !editor ||
      editor.isDestroyed ||
      !editor.isEditable ||
      !editor.view.dom.isConnected ||
      editor.view.hasFocus()
    )
      return;
    editor.commands.setTextSelection(editor.state.doc.content.size);
    editor.view.focus();
  }, [editor, props.autoFocus, props.documentMode]);

  useLayoutEffect(() => {
    editorInstance.current = editor;
    return () => {
      editorInstance.current = null;
    };
  }, [editor]);

  useLayoutEffect(() => {
    const binding = props.collaboration;
    if (!editor || !binding?.protectDraft) return;
    const read = () => readEditorDraft(editor, binding);
    const unregister = binding.registerDraftReader?.(read);
    return () => {
      // Remote deletion already captures composition before detaching. Reading
      // the detached DOM here would manufacture a draft from accepted content.
      if (binding.isAttached?.() !== false) binding.protectDraft?.(read());
      unregister?.();
    };
  }, [editor, props.collaboration]);

  useLayoutEffect(() => {
    if (!editor || editor.view.composing || props.collaboration?.fragment)
      return;
    const content = documentForText(
      props.value,
      props.document,
      props.references,
    );
    if (
      props.value === lastEmitted.current &&
      (!props.document ||
        props.document === lastDocument.current ||
        editor.schema.nodeFromJSON(content).eq(editor.state.doc))
    )
      return;
    const selection = editor.state.selection;
    editor
      .chain()
      .setMeta(authoritativeDocument, true)
      .setContent(content, { emitUpdate: false })
      .run();
    // Whole-field remote updates cannot share the prior local text undo stack.
    editor.unregisterPlugin("history");
    editor.registerPlugin(history());
    if (editor.isFocused)
      editor.commands.setTextSelection(
        Math.min(selection.from, editor.state.doc.content.size),
      );
    lastEmitted.current = props.value;
    lastDocument.current = props.document;
  }, [
    editor,
    props.value,
    props.document,
    props.references,
    props.collaboration?.fragment,
  ]);

  const content = editor ? (
    <ReferenceContext value={props.references ?? emptyReferences}>
      <EditorSurface editor={editor} className="rich-text-content" />
    </ReferenceContext>
  ) : null;
  const toolbar =
    editor && props.renderToolbar ? (
      props.renderToolbar(editor)
    ) : editor && props.documentMode ? (
      <EditorToolbar
        editor={editor}
        disabled={props.disabled}
        references={props.references ?? emptyReferences}
        onExpand={expanded ? undefined : () => setExpanded(true)}
      />
    ) : null;
  return (
    <Popover open={Boolean(props.floatingToolbar && toolbar && !expanded)}>
      <EditorAnchor editor={props.floatingToolbar ? editor : null}>
        <div
          ref={rootRef}
          data-rich-text-scope
          data-editor-engine="tiptap"
          data-canvas-no-zoom
          data-canvas-shortcuts-ignore
          data-document-mode={Boolean(props.documentMode)}
          data-text-style={props.style?.fontSize !== undefined || undefined}
          onInputCapture={() =>
            props.collaboration?.protectDraft?.(
              readEditorDraft(editor, props.collaboration),
            )
          }
          onCompositionStartCapture={() =>
            props.collaboration?.protectDraft?.(
              readEditorDraft(editor, props.collaboration, true),
            )
          }
          onCompositionEndCapture={() => {
            const binding = props.collaboration;
            binding?.protectDraft?.(readEditorDraft(editor, binding, true));
            queueMicrotask(() => {
              if (editor && !editor.isDestroyed)
                binding?.protectDraft?.(readEditorDraft(editor, binding));
            });
          }}
          className={cn("rich-text-editor", props.className)}
          style={props.style}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onWheel={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (
              event.key === "Escape" &&
              props.documentMode &&
              !expanded &&
              !editor?.view.composing &&
              !isImeComposing(event.nativeEvent) &&
              !event.defaultPrevented
            ) {
              event.preventDefault();
              props.onEscape?.();
            }
            if (event.key !== "Escape" || props.documentMode)
              event.stopPropagation();
          }}
        >
          {!expanded ? (
            <>
              {props.floatingToolbar || props.compactToolbar ? null : toolbar}
              {content}
            </>
          ) : (
            <Typeset variant="muted" className="p-3">
              正在展开编辑文档
            </Typeset>
          )}
          <Dialog open={expanded} onOpenChange={setExpanded}>
            <DialogContent
              data-rich-text-floating
              data-document-export={props.documentExport}
              className={
                props.documentMode
                  ? "canvas-document-fullscreen top-0 left-0 translate-x-0 translate-y-0"
                  : "canvas-composer-dialog canvas-expanded-prompt"
              }
              showCloseButton={false}
              data-canvas-no-zoom
              data-canvas-shortcuts-ignore
              onEscapeKeyDown={(event) => {
                if (editor?.view.composing || isImeComposing(event))
                  event.preventDefault();
                event.stopPropagation();
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onWheel={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (
                  event.key === "Escape" &&
                  !event.defaultPrevented &&
                  !editor?.view.composing &&
                  !isImeComposing(event.nativeEvent)
                ) {
                  event.preventDefault();
                  setExpanded(false);
                }
              }}
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                scheduleExpandedFocus(true);
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                scheduleExpandedFocus(false);
              }}
            >
              <DialogHeader className="sr-only">
                <DialogTitle>
                  {props.documentMode ? "编辑文档" : "编辑提示词"}
                </DialogTitle>
                <DialogDescription>
                  编辑当前节点内容及引用，关闭后保留修改。
                </DialogDescription>
              </DialogHeader>
              {props.documentMode ? (
                <div className="canvas-document-header">
                  <Typeset as="span" className="truncate">
                    {props.documentTitle || "文本"}.
                    {props.documentExport === "markdown" ? "md" : "json"}
                  </Typeset>
                  <div className="ml-auto flex items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-lg"
                      aria-label="下载文档"
                      onClick={() =>
                        editor &&
                        void (
                          props.documentExport === "markdown"
                            ? import("../lib/rich-text-download.ts").then(
                                ({ downloadRichTextMarkdown }) =>
                                  downloadRichTextMarkdown(
                                    {
                                      schemaVersion: 1,
                                      content: persistentRichText(
                                        editor.getJSON(),
                                      ),
                                    },
                                    props.documentTitle || "文本",
                                    props.references,
                                  ),
                              )
                            : downloadDocument(editor, props.documentTitle)
                        ).catch(() => toast.error("文档下载失败，请重试"))
                      }
                    >
                      <Download />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-lg"
                      aria-label="关闭文档编辑"
                      onClick={() => setExpanded(false)}
                    >
                      <X />
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="canvas-prompt-header">
                  {props.expandedView?.header}
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    aria-label="收起编辑"
                    onClick={() => setExpanded(false)}
                  >
                    <Maximize2 />
                  </Button>
                </div>
              )}
              {expanded ? (
                <>
                  {toolbar}
                  <div className="canvas-expanded-body">{content}</div>
                  {props.expandedView?.footer}
                </>
              ) : null}
            </DialogContent>
          </Dialog>
          {menu && editor
            ? createPortal(
                <Popover
                  open
                  onOpenChange={(open) => {
                    if (!open) {
                      exitSuggestion(editor.view, mentionKey);
                      updateMenu(null);
                    }
                  }}
                >
                  <PopoverAnchor asChild>
                    <span
                      className="fixed size-px"
                      style={{
                        left: menu.rect?.left ?? 0,
                        top: menu.rect?.bottom ?? 0,
                      }}
                    />
                  </PopoverAnchor>
                  <PopoverContent
                    data-rich-text-floating
                    aria-label="选择素材引用"
                    className="rich-text-suggestions"
                    onEscapeKeyDown={(event) => {
                      if (editor.view.composing || isImeComposing(event))
                        event.preventDefault();
                      event.stopPropagation();
                    }}
                    sideOffset={4}
                    align="start"
                    onOpenAutoFocus={(event) => event.preventDefault()}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    {menu.items.map((reference, index) => (
                      <Button
                        key={reference.id}
                        type="button"
                        variant={index === menu.active ? "secondary" : "ghost"}
                        className="h-auto w-full justify-start gap-2 p-2 text-left"
                        aria-current={
                          index === menu.active ? "true" : undefined
                        }
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => menu.select(reference)}
                      >
                        <ReferenceIcon kind={reference.kind} />
                        <span className="min-w-0">
                          <Typeset as="span" className="block truncate">
                            {reference.label}
                          </Typeset>
                          <Typeset
                            as="span"
                            variant="caption"
                            className="block truncate"
                          >
                            {reference.title}
                          </Typeset>
                        </span>
                      </Button>
                    ))}
                  </PopoverContent>
                </Popover>,
                document.body,
              )
            : null}
        </div>
      </EditorAnchor>
      {props.floatingToolbar && !expanded ? (
        <PopoverContent
          side="top"
          align="center"
          sideOffset={TEXT_TOOLBAR_OFFSET}
          updatePositionStrategy="always"
          collisionPadding={16}
          sticky="always"
          hideWhenDetached
          className="canvas-document-toolbar w-max max-w-[calc(100dvw-2rem)] p-1"
          data-rich-text-floating
          data-canvas-no-zoom
          data-canvas-shortcuts-ignore
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!editor?.view.composing && !isImeComposing(event))
              props.onEscape?.();
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {toolbar}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}

function EditorToolbar({
  editor,
  disabled,
  references,
  onExpand,
}: {
  editor: Editor;
  disabled?: boolean;
  references: RichTextReference[];
  onExpand?: () => void;
}) {
  const importInput = useRef<HTMLInputElement>(null);
  const importDocument = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw new Error("文档不能超过 1 MiB");
      const document = parseRichTextDocument(JSON.parse(await file.text()));
      editor.commands.setContent(document.content, {
        errorOnInvalidContent: true,
      });
      editor.commands.focus("end");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "无法读取文档");
    } finally {
      if (importInput.current) importInput.current.value = "";
    }
  };
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      bold: current.isActive("bold"),
      italic: current.isActive("italic"),
      underline: current.isActive("underline"),
      strike: current.isActive("strike"),
      heading: current.isActive("heading")
        ? String(current.getAttributes("heading").level)
        : "paragraph",
      bullet: current.isActive("bulletList"),
      ordered: current.isActive("orderedList"),
      quote: current.isActive("blockquote"),
      alignment:
        (current.isActive("heading")
          ? current.getAttributes("heading")
          : current.getAttributes("paragraph")
        ).textAlign ?? "left",
      undo: current.can().undo(),
      redo: current.can().redo(),
    }),
  });
  const AlignmentIcon =
    state.alignment === "center"
      ? AlignCenter
      : state.alignment === "right"
        ? AlignRight
        : AlignLeft;
  const tools = [
    {
      label: "加粗",
      Icon: Bold,
      active: state.bold,
      run: () => editor.chain().focus().toggleBold().run(),
    },
    {
      label: "斜体",
      Icon: Italic,
      active: state.italic,
      run: () => editor.chain().focus().toggleItalic().run(),
    },
    {
      label: "下划线",
      Icon: Underline,
      active: state.underline,
      run: () => editor.chain().focus().toggleUnderline().run(),
    },
    {
      label: "删除线",
      Icon: Strikethrough,
      active: state.strike,
      run: () => editor.chain().focus().toggleStrike().run(),
    },
    {
      label: "无序列表",
      Icon: List,
      active: state.bullet,
      run: () => editor.chain().focus().toggleBulletList().run(),
    },
    {
      label: "有序列表",
      Icon: ListOrdered,
      active: state.ordered,
      run: () => editor.chain().focus().toggleOrderedList().run(),
    },
    {
      label: "引用",
      Icon: Quote,
      active: state.quote,
      run: () => editor.chain().focus().toggleBlockquote().run(),
    },
  ];
  const orderedTools = [
    "无序列表",
    "有序列表",
    "引用",
    "加粗",
    "删除线",
    "斜体",
    "下划线",
  ];
  return (
    <Toolbar
      className="rich-text-toolbar flex-wrap"
      role="toolbar"
      aria-label="文档格式"
      onMouseDown={(event) => event.preventDefault()}
    >
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            disabled={disabled}
            aria-label="文本样式"
            title="文本样式"
          >
            <Type aria-hidden="true" />
            <span className="sr-only">
              {state.heading === "paragraph" ? "正文" : `标题 ${state.heading}`}
            </span>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="canvas-text-style-menu"
          align="start"
          data-rich-text-floating
          data-canvas-shortcuts-ignore
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            editor.commands.focus();
          }}
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <DropdownMenuRadioGroup
            value={state.heading}
            onValueChange={(value) => {
              if (value === "paragraph")
                editor.chain().focus().setParagraph().run();
              else
                editor
                  .chain()
                  .focus()
                  .setHeading({ level: Number(value) as 1 | 2 | 3 })
                  .run();
            }}
          >
            <DropdownMenuRadioItem value="paragraph">
              正文
            </DropdownMenuRadioItem>
            {([1, 2, 3] as const).map((level) => (
              <DropdownMenuRadioItem
                key={level}
                value={String(level)}
                data-heading={level}
              >
                标题 {level}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuGroup>
            <DropdownMenuItem
              disabled={disabled}
              onSelect={() => importInput.current?.click()}
            >
              导入结构化文档
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void downloadDocument(editor)}>
              导出结构化文档
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {tools
        .sort(
          (a, b) =>
            orderedTools.indexOf(a.label) - orderedTools.indexOf(b.label),
        )
        .map(({ label, Icon, active, run }) => (
          <Fragment key={label}>
            <Toggle
              type="button"
              pressed={active}
              disabled={disabled}
              aria-label={label}
              title={label}
              onPressedChange={run}
            >
              <Icon aria-hidden="true" />
            </Toggle>
            {label === "引用" ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    data-size="toolbar-icon"
                    disabled={disabled}
                    className="canvas-text-alignment-trigger"
                    aria-label="段落对齐"
                    title="段落对齐"
                  >
                    <AlignmentIcon aria-hidden="true" />
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="canvas-text-alignment-menu"
                  data-rich-text-floating
                  data-canvas-shortcuts-ignore
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    editor.commands.focus();
                  }}
                  onEscapeKeyDown={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                >
                  <DropdownMenuRadioGroup
                    value={state.alignment}
                    onValueChange={(value) => {
                      if (
                        !disabled &&
                        editor.isEditable &&
                        ["left", "center", "right"].includes(value)
                      )
                        editor.chain().focus().setTextAlign(value).run();
                    }}
                  >
                    <DropdownMenuRadioItem value="left">
                      <AlignLeft aria-hidden="true" />
                      左对齐
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="center">
                      <AlignCenter aria-hidden="true" />
                      居中对齐
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="right">
                      <AlignRight aria-hidden="true" />
                      右对齐
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </Fragment>
        ))}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-size="toolbar-icon"
        aria-label="撤销文字编辑"
        title="撤销文字编辑"
        disabled={disabled || !state.undo}
        onClick={() => editor.chain().focus().undo().run()}
      >
        <Undo2 />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-size="toolbar-icon"
        aria-label="重做文字编辑"
        title="重做文字编辑"
        disabled={disabled || !state.redo}
        onClick={() => editor.chain().focus().redo().run()}
      >
        <Redo2 />
      </Button>
      {references.length ? (
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-size="toolbar-icon"
              disabled={disabled}
              aria-label="插入素材引用"
              title="插入素材引用"
            >
              <AtSign />
            </Button>
          </PopoverTrigger>
          <PopoverContent
            data-rich-text-floating
            className="rich-text-suggestions"
            aria-label="文档素材引用"
          >
            {references.map((r) => (
              <Button
                size="sm"
                data-size="toolbar"
                key={r.id}
                variant="ghost"
                className="w-full justify-start"
                onClick={() =>
                  editor
                    .chain()
                    .focus()
                    .insertContent({
                      type: "mention",
                      attrs: {
                        id: r.id,
                        label: r.label,
                        token: referenceToken(r),
                      },
                    })
                    .run()
                }
              >
                {r.label}
              </Button>
            ))}
          </PopoverContent>
        </Popover>
      ) : null}
      <Input
        ref={importInput}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label="选择结构化文档"
        disabled={disabled}
        onChange={(event) => void importDocument(event.target.files?.[0])}
      />

      {onExpand ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-size="toolbar-icon"
          aria-label="展开文档编辑"
          title="展开文档编辑"
          onClick={onExpand}
        >
          <Maximize2 />
        </Button>
      ) : null}
    </Toolbar>
  );
}

async function downloadDocument(editor: Editor, title = "文本") {
  const document = parseRichTextDocument({
    schemaVersion: 1,
    content: persistentRichText(editor.getJSON()),
  });
  const { saveAs } = await import("file-saver");
  saveAs(
    new Blob([JSON.stringify(document, null, 2)], { type: "application/json" }),
    `${title.replace(/[\\/:*?"<>|]/g, "_")}.json`,
  );
}
