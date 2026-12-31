"use client";

import { Typeset } from "@/components/ui/typeset";
import type { CSSProperties } from "react";
import { useLayoutEffect, useRef } from "react";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import type { NodeTextBinding } from "@glowloom/canvas";
import {
  Bold,
  Italic,
  Strikethrough,
  Underline,
  SmilePlus,
  UserRound,
  ChevronDown,
} from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Toolbar } from "@/components/ui/toolbar";
import { Separator } from "@/components/ui/separator";
import { Toggle } from "@/components/ui/toggle";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RichTextInput } from "../runtime/components/editor/rich-text/rich-text-input.tsx";
import { RichTextContent } from "../runtime/components/editor/rich-text/rich-text-content.tsx";
import { documentText } from "../runtime/components/editor/lib/rich-text-document.ts";
import type { RichTextDocument } from "../runtime/components/editor/types/rich-text.ts";
import type { CanvasNodeData } from "../types/canvas.ts";
import {
  noteSettings,
  stickyNoteColors,
  stickyNoteFonts,
  stickyNoteReactions,
  stickyNoteTextLimit,
  type NoteActor,
  type NoteSetting,
} from "../lib/canvas-sticky-note.ts";

const marks = [
  { id: "bold", label: "加粗", Icon: Bold },
  { id: "strike", label: "删除线", Icon: Strikethrough },
  { id: "italic", label: "倾斜", Icon: Italic },
  { id: "underline", label: "下划线", Icon: Underline },
] as const;
const countCharacters = (value: string) => [...value].length;

function NoteReactionMenu({
  disabled,
  react,
}: {
  disabled: boolean;
  react: (emoji: string) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          aria-label="添加表情"
          disabled={disabled}
        >
          <SmilePlus />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent data-canvas-shortcuts-ignore aria-label="添加表情">
        <DropdownMenuGroup className="flex">
          {stickyNoteReactions.map((emoji) => (
            <DropdownMenuItem
              key={emoji}
              aria-label={`添加表情 ${emoji}`}
              onSelect={() => react(emoji)}
            >
              {emoji}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function NoteToolbar({
  editor,
  settings,
  change,
  react,
}: {
  editor: Editor;
  settings: ReturnType<typeof noteSettings>;
  change: (patch: NoteSetting) => void;
  react: (emoji: string) => void;
}) {
  const active = useEditorState({
    editor,
    selector: ({ editor }) => marks.map((mark) => editor.isActive(mark.id)),
  });
  return (
    <Toolbar
      role="toolbar"
      aria-label="便签工具"
      className="canvas-note-toolbar"
      data-canvas-shortcuts-ignore
      data-canvas-no-zoom
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label="便签颜色"
            data-note-control="color"
          >
            <i
              className="canvas-note-swatch"
              aria-hidden="true"
              style={{ background: settings.color.color }}
            />
            颜色
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className="canvas-text-color-menu"
          aria-label="便签颜色"
          data-canvas-shortcuts-ignore
        >
          <DropdownMenuRadioGroup
            className="canvas-text-color-options"
            value={settings.color.id}
            onValueChange={(color) => change({ color })}
          >
            {stickyNoteColors.map((c) => (
              <DropdownMenuRadioItem
                className="canvas-text-color-option"
                key={c.id}
                value={c.id}
                aria-label={c.label}
                style={{ "--canvas-text-swatch": c.color } as CSSProperties}
              >
                <i
                  className="canvas-note-swatch"
                  style={{ background: c.color }}
                />
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Separator orientation="vertical" />
      {marks.map(({ id, label, Icon }, index) => (
        <Toggle
          key={id}
          size="sm"
          aria-label={label}
          pressed={active[index]}
          onMouseDown={(e) => e.preventDefault()}
          onPressedChange={() => editor.chain().focus().toggleMark(id).run()}
        >
          <Icon />
        </Toggle>
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="sm"
            variant="ghost"
            aria-label="便签字号"
            data-note-control="font-size"
          >
            {settings.font.label}
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent aria-label="便签字号" data-canvas-shortcuts-ignore>
          <DropdownMenuRadioGroup
            value={settings.font.id}
            onValueChange={(fontSize) => change({ fontSize })}
          >
            {stickyNoteFonts.map((f) => (
              <DropdownMenuRadioItem key={f.id} value={f.id}>
                {f.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Separator orientation="vertical" />
      <NoteReactionMenu disabled={!settings.reactionKey} react={react} />
      <Toggle
        size="sm"
        pressed={settings.showAuthor}
        disabled={!settings.author}
        aria-label={settings.showAuthor ? "隐藏作者" : "显示作者"}
        onPressedChange={(showAuthor) => change({ showAuthor })}
      >
        <UserRound />
      </Toggle>
    </Toolbar>
  );
}

export function CanvasStickyNote({
  node,
  actor,
  selected,
  readOnly,
  collaboration,
  change,
  onContentChange,
  acceptContent,
}: {
  node: CanvasNodeData;
  actor?: NoteActor;
  selected: boolean;
  readOnly?: boolean;
  collaboration?: NodeTextBinding;
  change: (patch: NoteSetting) => void;
  onContentChange: (content: string, document: RichTextDocument) => void;
  acceptContent?: (content: string, document: RichTextDocument) => boolean;
}) {
  const settings = noteSettings(node, actor);
  const value = node.metadata?.content ?? "";
  const text: RichTextDocument | undefined = node.metadata?.richText;
  const body = useRef<HTMLDivElement>(null);
  const font = settings.font.size;
  const activeReactions = settings.counts.filter(
    (reaction) => reaction.count > 0,
  );
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || font) return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const segments = value.split("\n");
    const measure = () => {
      const style = getComputedStyle(element);
      const width =
        element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const height =
        element.clientHeight -
        parseFloat(style.paddingTop) -
        parseFloat(style.paddingBottom);
      if (width <= 0 || height <= 0) return;
      const fits = (size: number) => {
        context.font = `${size}px ${style.fontFamily}`;
        let rows = 0;
        for (const line of segments) {
          const lineWidth = context.measureText(line).width;
          if (
            segments.length === 1 &&
            countCharacters(line) <= 8 &&
            lineWidth > width
          )
            return false;
          rows += Math.max(1, Math.ceil(lineWidth / width));
        }
        return rows * size * 1.5 <= height;
      };
      let low = 12,
        high = 120;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (fits(mid)) low = mid;
        else high = mid - 1;
      }
      element.style.setProperty("--sticky-auto-size", low + "px");
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [value, font]);
  function react(emoji: string) {
    if (readOnly || !settings.reactionKey) return;
    const next = settings.mine.includes(emoji)
      ? settings.mine.filter((e) => e !== emoji)
      : [...settings.mine, emoji];
    change({ [settings.reactionKey]: next.length ? next : undefined });
  }
  return (
    <Card
      className="canvas-note-paper"
      style={
        {
          "--sticky-paper": settings.color.color,
          "--sticky-size": font ? `${font}px` : undefined,
        } as CSSProperties
      }
    >
      <CardContent ref={body} className="canvas-note-content">
        {!value && (!text || !documentText(text.content)) && (
          <span className="canvas-note-placeholder" aria-hidden>
            双击编辑便签
          </span>
        )}
        {selected && !readOnly ? (
          <RichTextInput
            aria-label="便签正文"
            className="canvas-note-editor"
            value={value}
            document={text}
            collaboration={collaboration}
            documentMode
            inlineFormattingOnly
            onEscape={() =>
              body.current
                ?.closest<HTMLElement>("[data-node-id]")
                ?.focus({ preventScroll: true })
            }
            placeholder=""
            maxLength={stickyNoteTextLimit}
            countCharacters={countCharacters}
            renderToolbar={(editor) => (
              <NoteToolbar
                editor={editor}
                settings={settings}
                change={change}
                react={react}
              />
            )}
            onChange={onContentChange}
            acceptDocument={
              acceptContent
                ? (doc) => acceptContent(documentText(doc.content), doc)
                : undefined
            }
          />
        ) : (
          <RichTextContent value={value} document={text} />
        )}
      </CardContent>
      {settings.showAuthor && settings.author && (
        <CardFooter className="canvas-note-author">
          <Avatar className="size-5" aria-hidden>
            <AvatarFallback className="text-[10px]">
              {Array.from(settings.author)[0]}
            </AvatarFallback>
          </Avatar>
          <Typeset as="span" className="truncate">
            {settings.author}
          </Typeset>
        </CardFooter>
      )}
      {activeReactions.length > 0 && (
        <Toolbar
          role="group"
          aria-label="便签表情"
          className="canvas-note-reactions"
          data-canvas-no-zoom
        >
          {activeReactions.map(({ emoji, count }) => (
            <Toggle
              key={emoji}
              size="sm"
              aria-label={`表情 ${emoji}，${count} 人`}
              disabled={readOnly || !settings.reactionKey}
              pressed={settings.mine.includes(emoji)}
              onPressedChange={() => react(emoji)}
            >
              {emoji} {count}
            </Toggle>
          ))}
          {!readOnly && (
            <NoteReactionMenu disabled={!settings.reactionKey} react={react} />
          )}
        </Toolbar>
      )}
    </Card>
  );
}
