import { Typeset } from "@/components/ui/typeset";
import {
  useEffectEvent,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { CanvasMentionIcon } from "@/components/generation/canvas-mention-label";
import { inComposition } from "@/components/generation/composer-session";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CanvasDraftReferences } from "./use-canvas-draft-references";
import { shotFields, type ShotField } from "./shot-fields";

// The selection and skills share one prefix and one Backspace handler. They
// never change the author's document, selection positions or undo history.
export function CanvasReferenceChips({
  editor,
  references,
  disabled,
  children,
  onRemoveSkill,
}: {
  editor: Editor;
  references?: CanvasDraftReferences;
  disabled: boolean;
  children?: ReactNode;
  onRemoveSkill?: () => void;
}) {
  const [host] = useState(() => document.createElement("span"));
  const removePrevious = useEffectEvent((event: KeyboardEvent) => {
    const { empty, from } = editor.state.selection;
    const last = references?.nodes.at(-1);
    if (
      (!last && !onRemoveSkill) ||
      disabled ||
      !editor.isEditable ||
      !empty ||
      from !== 1 ||
      event.key !== "Backspace" ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      inComposition(editor, event)
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (onRemoveSkill) onRemoveSkill();
    else if (last) references?.remove(last.id);
  });

  useLayoutEffect(() => {
    if (editor.isDestroyed) return;
    const key = new PluginKey("canvasSelection");
    const prefix = Decoration.widget(1, host, {
      side: -1,
      ignoreSelection: true,
      stopEvent: () => true,
    });
    editor.registerPlugin(
      new Plugin({
        key,
        props: {
          decorations: (state) => DecorationSet.create(state.doc, [prefix]),
        },
      }),
    );
    const dom = editor.view.dom;
    const keydown = (event: KeyboardEvent) => removePrevious(event);
    dom.addEventListener("keydown", keydown, true);
    return () => {
      dom.removeEventListener("keydown", keydown, true);
      if (!editor.isDestroyed) editor.unregisterPlugin(key);
    };
  }, [editor, host]);

  return createPortal(
    <>
      {!!references?.nodes.length && (
        <span
          className="canvas-conversation-selection"
          role="group"
          aria-label="画布选区"
        >
          {references.task === "produce" && (
            <Typeset as="span" variant="caption">
              制作 {references.nodes.length} 镜
            </Typeset>
          )}
          {references.nodes.map((node) => (
            <DropdownMenu key={node.id}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  title={node.title}
                  className="canvas-inline-mention"
                  data-invalid={references.invalidID === node.id || undefined}
                  aria-label={`画布引用：${node.title}`}
                  disabled={disabled}
                >
                  <CanvasMentionIcon kind={node.kind} />
                  <Typeset as="span" className="truncate">
                    {node.title}
                  </Typeset>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                side="top"
                data-canvas-reference-actions=""
                data-canvas-shortcuts-ignore=""
                data-canvas-no-zoom=""
              >
                <DropdownMenuGroup>
                  {references.task ? (
                    <DropdownMenuItem
                      onSelect={() => references.choose(undefined)}
                    >
                      返回普通对话
                    </DropdownMenuItem>
                  ) : (
                    <>
                      <DropdownMenuItem
                        disabled={!!references.error}
                        onSelect={() => references.choose("review")}
                      >
                        审阅画布选区
                      </DropdownMenuItem>
                      {references.canProduce && (
                        <DropdownMenuItem
                          disabled={!!references.error}
                          onSelect={() => references.choose("produce")}
                        >
                          制作所选 {references.nodes.length} 镜
                        </DropdownMenuItem>
                      )}
                      {references.shot &&
                        (Object.keys(shotFields) as ShotField[])
                          .filter((field) =>
                            references.nodes.every(
                              (n) =>
                                !n.shotFields || n.shotFields.includes(field),
                            ),
                          )
                          .map((field) => (
                            <DropdownMenuItem
                              key={field}
                              disabled={!!references.error}
                              onSelect={() => references.choose(field)}
                            >
                              修改分镜{shotFields[field]}
                            </DropdownMenuItem>
                          ))}
                    </>
                  )}
                  <DropdownMenuItem onSelect={() => references.remove(node.id)}>
                    从本条移除
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ))}
        </span>
      )}
      {children}
    </>,
    host,
  );
}
