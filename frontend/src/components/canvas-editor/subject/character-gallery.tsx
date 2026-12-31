"use client";

import { Typeset } from "@/components/ui/typeset";
import Image from "next/image";
import { useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Pencil,
  X,
  Plus,
} from "lucide-react";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import {
  selectedSubjectMedia,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  characterTemplates,
  characterViewNames,
  templateImage,
  type CharacterTemplate,
} from "./character-templates";

export type StudioRole = CharacterTemplate | UnifiedSubject;
export type RoleAction =
  | "view"
  | "edit"
  | "add"
  | "rename"
  | "copy"
  | "delete"
  | "replace"
  | "compose";
type Actions = {
  disabled: boolean;
  onAction: (role: StudioRole, action: RoleAction) => void;
};
export function isLibraryRole(role: StudioRole): role is UnifiedSubject {
  return "version_id" in role;
}

const filters = [
  { key: "era", label: "时间维度", values: ["古代", "近代", "年代", "现代"] },
  { key: "age", label: "年龄", values: ["少年", "青年", "中年", "老年"] },
  { key: "gender", label: "性别", values: ["男性", "女性"] },
] as const;
const commands = [
  ["edit", "编辑角色"],
  ["add", "添加到画布"],
  ["replace", "替换现有主体"],
  ["copy", "创建副本"],
  ["rename", "重命名"],
  ["delete", "删除"],
] as const;

export function CharacterCard({
  role,
  disabled,
  onAction,
}: { role: StudioRole } & Actions) {
  const own = isLibraryRole(role);
  return (
    <article className="canvas-character-card" aria-label={role.name}>
      <Button
        variant="ghost"
        disabled={disabled}
        aria-label={role.name}
        onClick={() => onAction(role, "view")}
      >
        <span className="canvas-character-cover" aria-hidden>
          {!own && (
            <span
              className="canvas-character-matte"
              style={{
                backgroundImage: "url(" + templateImage(role, "full") + ")",
              }}
            />
          )}
          {own ? (
            <UnifiedSubjectMedia
              scopeID={role.owner_scope_id}
              media={selectedSubjectMedia(role, role.primary)}
              label={role.name}
            />
          ) : (
            <Image
              unoptimized
              loading="eager"
              alt=""
              draggable={false}
              src={templateImage(role, "full")}
              width={400}
              height={600}
            />
          )}
        </span>
        <Typeset as="span" className="w-full truncate text-left">
          {role.name}
        </Typeset>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="secondary"
            className="canvas-character-more"
            size="icon-sm"
            disabled={disabled}
            aria-label={"更多操作：" + role.name}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="canvas-subject-add-menu"
          data-canvas-shortcuts-ignore
        >
          {commands
            .filter(([action]) => own || action === "edit" || action === "add")
            .map(([action, label]) => (
              <DropdownMenuItem
                key={action}
                variant={action === "delete" ? "destructive" : "default"}
                onSelect={() => onAction(role, action)}
              >
                {label}
              </DropdownMenuItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </article>
  );
}

export function CharacterTemplates({
  query,
  disabled,
  onAction,
}: { query: string } & Actions) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const search = query.trim().toLocaleLowerCase();
  const entries = characterTemplates.filter(
    (role) =>
      filters.every(
        ({ key }) => !selected[key] || role[key] === selected[key],
      ) &&
      [role.name, role.age, role.era, role.gender].some((value) =>
        value.toLocaleLowerCase().includes(search),
      ),
  );
  return (
    <section aria-label="从模板创建">
      <div className="canvas-character-filters">
        <Typeset as="h3">从模板创建</Typeset>
        {filters.map(({ key, label, values }) => (
          <DropdownMenu key={key}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                aria-label={label}
              >
                {selected[key] || label}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" data-canvas-shortcuts-ignore>
              <DropdownMenuRadioGroup
                value={selected[key] || ""}
                onValueChange={(value) =>
                  setSelected((prev) => ({ ...prev, [key]: value }))
                }
              >
                <DropdownMenuRadioItem value="">全部</DropdownMenuRadioItem>
                {values.map((value) => (
                  <DropdownMenuRadioItem value={value} key={value}>
                    {value}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
      </div>
      {entries.length ? (
        <div className="canvas-character-grid">
          {entries.map((role) => (
            <CharacterCard
              key={role.id}
              role={role}
              disabled={disabled}
              onAction={onAction}
            />
          ))}
        </div>
      ) : (
        <Typeset role="status">没有符合条件的模板</Typeset>
      )}
    </section>
  );
}

export function CharacterDetail({
  role,
  onBack,
  onClose,
  onAction,
  disabled,
  children,
  submitted = false,
}: {
  role: StudioRole;
  onBack: () => void;
  onClose: () => void;
  children?: ReactNode;
  submitted?: boolean;
} & Actions) {
  const own = isLibraryRole(role);
  const [preview, setPreview] = useState<number>();
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const media = own ? [role.primary, ...role.references] : [];
  const visuals = own
    ? media.map((item, index) => (
        <UnifiedSubjectMedia
          key={item.binding_id}
          scopeID={role.owner_scope_id}
          media={selectedSubjectMedia(role, item)}
          label={item.file_name}
          interactive={item.kind === "video" && index === 0}
        />
      ))
    : (["full", "portrait", "views"] as const).map((view) => (
        <Image
          unoptimized
          loading="eager"
          key={view}
          alt={role.name + " " + characterViewNames[view]}
          draggable={false}
          width={view === "views" ? 928 : 400}
          height={view === "full" ? 600 : view === "views" ? 522 : 533}
          src={templateImage(role, view)}
        />
      ));
  const labels = ["立绘图", "肖像特写", "三视图"];
  if (own) {
    role.references.forEach((item, i) => {
      const label = labels[i + 1];
      if (!label || !item.file_name.includes(label))
        labels[i + 1] = "参考图 " + (i + 1);
    });
  }
  function figure(index: number) {
    const name = labels[index] ?? "参考图 " + index;
    if (own && media[index].kind === "video")
      return (
        <div key={index} className="canvas-character-figure">
          {visuals[index]}
        </div>
      );
    return (
      <Button
        key={index}
        variant="ghost"
        className="canvas-character-figure"
        aria-label={"查看" + name}
        aria-haspopup="dialog"
        onClick={(event) => {
          previewTrigger.current = event.currentTarget;
          setPreview(index);
        }}
      >
        {!own && index === 0 && (
          <span
            className="canvas-character-matte"
            aria-hidden
            style={{
              backgroundImage: "url(" + templateImage(role, "full") + ")",
            }}
          />
        )}
        {visuals[index]}
        {index > 0 && <Typeset as="span">{name}</Typeset>}
      </Button>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !disabled) onClose();
      }}
    >
      <DialogContent
        className="canvas-character-dialog canvas-character-detail"
        showCloseButton={false}
        aria-describedby={undefined}
        data-canvas-no-zoom
        data-canvas-shortcuts-ignore
        onInteractOutside={(e) => e.preventDefault()}
      >
        <header>
          <Button
            size="icon"
            variant="ghost"
            aria-label="返回"
            disabled={disabled}
            onClick={onBack}
          >
            <ChevronLeft />
          </Button>
          <DialogTitle>{role.name}</DialogTitle>
          {own && (
            <Button
              variant="ghost"
              size="icon"
              disabled={disabled || submitted}
              aria-label="重命名"
              onClick={() => onAction(role, "rename")}
            >
              <Pencil />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto"
            aria-label="关闭"
            disabled={disabled}
            onClick={onClose}
          >
            <X />
          </Button>
        </header>
        <section className="canvas-character-showcase">
          {figure(0)}
          <div className="canvas-character-details">
            {visuals.length > 1 && (
              <div className="canvas-character-sheet">
                {visuals.slice(1).map((_, i) => figure(i + 1))}
              </div>
            )}
            {own && role.voice && (
              <div className="canvas-character-sample">
                <UnifiedSubjectMedia
                  scopeID={role.owner_scope_id}
                  media={selectedSubjectMedia(role, role.voice.media)}
                  label={role.voice.name}
                  interactive
                />
              </div>
            )}
            {own && role.description && (
              <Typeset
                variant="body"
                className="break-words whitespace-pre-wrap"
              >
                {role.description}
              </Typeset>
            )}
            <div className="canvas-character-actions">
              {children}
              <div className="flex flex-wrap justify-end gap-2">
                {own && role.primary.kind === "image" && !submitted && (
                  <Button
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => onAction(role, "compose")}
                  >
                    角色造型
                  </Button>
                )}
                <Button
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => onAction(role, "add")}
                >
                  {submitted ? "检查保存状态" : "添加到画布"}
                  <ChevronRight />
                </Button>
                {!submitted && (
                  <Button
                    disabled={disabled}
                    onClick={() => onAction(role, "edit")}
                  >
                    {own ? "精修角色" : "使用模板"}
                    <ChevronRight />
                  </Button>
                )}
              </div>
            </div>
          </div>
        </section>
        {preview !== undefined && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setPreview(undefined);
            }}
          >
            <DialogContent
              aria-describedby={undefined}
              className="canvas-character-zoom"
              showCloseButton={false}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                previewTrigger.current?.focus({ preventScroll: true });
              }}
              data-canvas-shortcuts-ignore
            >
              <DialogTitle className="sr-only">
                {labels[preview] ?? "参考图"}
              </DialogTitle>
              {visuals[preview]}
              <DialogClose asChild>
                <Button
                  variant="secondary"
                  size="icon-sm"
                  className="absolute top-2 right-2"
                  aria-label="关闭预览"
                >
                  <X />
                </Button>
              </DialogClose>
            </DialogContent>
          </Dialog>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function NewCharacterTile({
  children,
  disabled,
}: {
  children: ReactNode;
  disabled: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          className="canvas-character-new"
          disabled={disabled}
          variant="secondary"
        >
          <Plus />
          <Typeset as="span">新建角色</Typeset>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="canvas-subject-add-menu"
        data-canvas-shortcuts-ignore
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
