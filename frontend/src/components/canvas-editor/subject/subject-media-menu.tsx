"use client";

import { Typeset } from "@/components/ui/typeset";
import { useRef, useState, type ReactNode, type Ref } from "react";
import {
  AudioLines,
  Ellipsis,
  FolderOpen,
  Mic,
  MousePointer2,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type {
  SubjectMediaSelection,
  SubjectMediaTarget,
} from "./subject-node-editor";

const sources = [
  { label: "从画布选择", icon: MousePointer2, choice: { canvas: true } },
  { label: "从资产库选择", icon: FolderOpen, choice: {} },
  { label: "本地添加", icon: Upload, choice: { upload: true } },
];
const referenceSources = [...sources].reverse();
type Actions = {
  disabled: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
  onChoose: (selection: SubjectMediaSelection) => void;
  onDubbing?: () => void;
  onRemove?: () => void;
};

export function SubjectMediaMenu({
  target,
  disabled,
  triggerRef,
  onChoose,
  onDubbing,
  onRemove,
}: Actions & { target: SubjectMediaTarget }) {
  const transferring = useRef(false);
  const voice = target === "voice";
  const label = voice
    ? onRemove
      ? "替换音色"
      : "添加音色"
    : target === "primary"
      ? "添加素材"
      : "添加辅助图片";
  function transfer(action: () => void) {
    transferring.current = true;
    action();
  }
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          variant="ghost"
          disabled={disabled}
          aria-label={label}
          size={voice ? "icon-sm" : "default"}
          className={
            voice
              ? onRemove
                ? undefined
                : "canvas-subject-audio-trigger"
              : target === "reference"
                ? "canvas-subject-add-reference"
                : undefined
          }
        >
          {voice ? onRemove ? <Ellipsis /> : <AudioLines /> : <Plus />}
          {target === "primary" && label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={voice ? "start" : "center"}
        side={onRemove ? "right" : "bottom"}
        className="canvas-subject-add-menu"
        data-voice={voice}
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onCloseAutoFocus={(event) => {
          if (transferring.current) event.preventDefault();
          transferring.current = false;
        }}
      >
        {voice && <DropdownMenuLabel>{label}</DropdownMenuLabel>}
        {(target === "reference" ? referenceSources : sources).map(
          ({ label, icon: Icon, choice }) => (
            <DropdownMenuItem
              key={label}
              onSelect={() => transfer(() => onChoose({ target, ...choice }))}
            >
              <Icon />
              {label}
            </DropdownMenuItem>
          ),
        )}
        {onDubbing && (
          <DropdownMenuItem onSelect={() => transfer(onDubbing)}>
            <Mic />
            智能配音
          </DropdownMenuItem>
        )}
        {onRemove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => transfer(onRemove)}>
              <Trash2 />
              删除
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SubjectVoicePreview({
  name,
  disabled,
  triggerRef,
  onChoose,
  onRemove,
  onDubbing,
  children,
}: Actions & { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const leaving = useRef(false);
  function leave(action: () => void) {
    leaving.current = true;
    setOpen(false);
    action();
  }
  return (
    <div className="canvas-subject-audio">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            variant="ghost"
            size="icon-sm"
            className="canvas-subject-audio-trigger"
            aria-label="试听主体音色"
          >
            <AudioLines />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="canvas-subject-voice"
          align="center"
          data-canvas-shortcuts-ignore
          data-canvas-no-zoom
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onCloseAutoFocus={(event) => {
            if (leaving.current) event.preventDefault();
            leaving.current = false;
          }}
        >
          <div className="flex items-center gap-2">
            <Typeset as="span" className="min-w-0 flex-1 truncate">
              {name}
            </Typeset>
            {onRemove && (
              <SubjectMediaMenu
                target="voice"
                disabled={disabled}
                onChoose={(selection) => leave(() => onChoose(selection))}
                onDubbing={onDubbing && (() => leave(onDubbing))}
                onRemove={() => leave(onRemove)}
              />
            )}
          </div>
          {children}
        </PopoverContent>
      </Popover>
      {onRemove && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="canvas-subject-remove-voice"
          aria-label="移除主体音色"
          disabled={disabled}
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
    </div>
  );
}
