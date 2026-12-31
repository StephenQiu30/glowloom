"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import { Plus, X, Upload, FolderOpen, PanelsTopLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import styles from "./project-workspace.module.css";

export function LibraryCreate({
  label,
  caption,
  create,
  upload,
  pick,
  disabled,
  autoUpload,
  uploading,
  id,
}: {
  label: string;
  caption?: string;
  create: () => void;
  upload?: () => void;
  pick?: () => void;
  disabled?: boolean;
  autoUpload?: boolean;
  uploading?: boolean;
  id?: string;
}) {
  const name = "新建" + (label === "3D 导演台" ? " " : "") + label;
  const [open, setOpen] = useState(false);
  const pointerOpened = useRef(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const content = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState(4);
  const hasOptions = !!upload && !!pick;
  const expanded = hasOptions && open && !disabled;
  const cancelClose = () => clearTimeout(leaveTimer.current);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);

  function measureAnchor() {
    if (trigger.current)
      setOffset(6 - Math.round(trigger.current.offsetHeight * 0.54));
  }

  function openOnHover(event: React.PointerEvent) {
    if (event.pointerType !== "mouse" || disabled) return;
    cancelClose();
    if (!open) {
      pointerOpened.current = true;
      measureAnchor();
      setOpen(true);
    }
  }
  function closeOnLeave(event: React.PointerEvent) {
    if (event.pointerType !== "mouse" || !pointerOpened.current) return;
    cancelClose();
    leaveTimer.current = setTimeout(() => {
      if (!content.current?.contains(document.activeElement)) setOpen(false);
    }, 160);
  }
  function run(action: () => void) {
    cancelClose();
    setOpen(false);
    action();
  }

  const tile = (
    <Button
      id={id}
      ref={trigger}
      disabled={disabled}
      type="button"
      variant="ghost"
      className={styles.assetCard}
      aria-label={upload && !caption ? "上传素材" : name}
      onClick={hasOptions ? undefined : create}
    >
      <span className={styles.assetCover}>{expanded ? <X /> : <Plus />}</span>
      <Typeset as="span">{name}</Typeset>
      {caption && <Typeset as="span">{caption}</Typeset>}
    </Button>
  );
  if (uploading) {
    return (
      <div className={styles.assetCard} role="status">
        <span className={styles.assetCover}>
          <Spinner aria-hidden="true" />
        </span>
        <Typeset as="span">上传中…</Typeset>
      </div>
    );
  }
  if (!hasOptions) return tile;

  return (
    <Popover
      open={expanded}
      onOpenChange={(value) => {
        cancelClose();
        if (value) {
          pointerOpened.current = false;
          measureAnchor();
        }
        setOpen(value);
      }}
    >
      <div
        className={styles.createSlot}
        onPointerEnter={openOnHover}
        onPointerLeave={closeOnLeave}
      >
        <PopoverTrigger asChild>{tile}</PopoverTrigger>
      </div>
      <PopoverContent
        ref={content}
        sideOffset={offset}
        aria-label={name + "操作"}
        className="w-52 gap-0 p-1.5"
        onOpenAutoFocus={(event) => {
          if (pointerOpened.current) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (pointerOpened.current) event.preventDefault();
        }}
        onPointerEnter={cancelClose}
        onPointerLeave={closeOnLeave}
      >
        <Button
          variant="ghost"
          className="justify-start"
          aria-describedby={
            autoUpload ? `${id ?? name}-upload-notice` : undefined
          }
          onClick={() => run(upload)}
        >
          <Upload data-icon="inline-start" />
          上传本地文件
        </Button>
        {autoUpload && (
          <Typeset
            variant="caption"
            id={`${id ?? name}-upload-notice`}
            className="px-2 pb-2"
          >
            选图即上传，并确认你有使用权且无需补充真人授权。
          </Typeset>
        )}
        <Button
          variant="ghost"
          className="justify-start"
          onClick={() => run(pick)}
        >
          <FolderOpen data-icon="inline-start" />
          从资产库选择
        </Button>
        <Button
          variant="ghost"
          className="justify-start"
          onClick={() => run(create)}
        >
          <PanelsTopLeft data-icon="inline-start" />
          在画布中创建
        </Button>
      </PopoverContent>
    </Popover>
  );
}
