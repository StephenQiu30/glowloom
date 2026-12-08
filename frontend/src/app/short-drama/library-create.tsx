"use client";
import { Plus, Upload, FolderOpen, PanelsTopLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import styles from "./project-workspace.module.css";

export function LibraryCreate({
  label,
  caption,
  create,
  upload,
  pick,
  disabled,
  id,
}: {
  label: string;
  caption?: string;
  create: () => void;
  upload?: () => void;
  pick?: () => void;
  disabled?: boolean;
  id?: string;
}) {
  const name = "新建" + (label === "3D 导演台" ? " " : "") + label;
  const tile = (
    <Button
      id={id}
      disabled={disabled}
      type="button"
      variant="ghost"
      className={styles.assetCard}
      aria-label={upload && !caption ? "上传素材" : name}
      onClick={upload ? undefined : create}
    >
      <span className={styles.assetCover}>
        <Plus />
      </span>
      <span>{name}</span>
      {caption && <span>{caption}</span>}
    </Button>
  );
  if (!upload || !pick) return tile;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{tile}</DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={name + "操作"}
        align="start"
        className="w-56 rounded-xl border-0 p-1 [&_[role=menuitem]]:h-9 [&_[role=menuitem]]:rounded-lg [&_[role=menuitem]]:text-[13px]"
      >
        <DropdownMenuItem onSelect={upload}>
          <Upload />
          上传本地文件
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={pick}>
          <FolderOpen />
          从资产库选择
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={create}>
          <PanelsTopLeft />
          在画布中创建
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
