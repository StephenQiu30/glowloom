"use client";

import { Typeset } from "@/components/ui/typeset";
import { WandSparkles } from "lucide-react";
import Image from "next/image";
import {
  Command,
  CommandGroup,
  CommandList,
  CommandItem,
} from "@/components/ui/command";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { PopoverTitle, PopoverDescription } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import type { ConversationSkillPin } from "./conversation-context";
import { isSameSkillVersion } from "./conversation-state";

export type CatalogSkill = API.SkillVersion & ConversationSkillPin;

export function skillOptionKey(skill: ConversationSkillPin) {
  return JSON.stringify([
    skill.skill_id,
    skill.version,
    skill.resource_hash,
    skill.builtin_name,
  ]);
}

function methodSource(item: CatalogSkill) {
  if (item.publication === "withdrawn") return "已撤回";
  if (item.publication === "superseded") return "旧版";
  if (item.builtin_name) return "内置";
  if (item.source_kind === "private") return "私有";
  const range = item.source_kind === "marketplace" ? "公开" : "项目";
  return item.owned ? "我的 · " + range : range;
}

export function ConversationSkillPicker({
  skills,
  selected,
  active,
  onHighlight,
  onSelect,
  loading,
  error,
  onRetry,
  search,
  onSearch,
  showSearch,
  previewSide,
}: {
  skills: CatalogSkill[];
  selected: ConversationSkillPin[];
  active?: CatalogSkill;
  onHighlight: (skill: CatalogSkill) => void;
  onSelect: (skill: CatalogSkill) => void;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  search: string;
  onSearch: (query: string) => void;
  showSearch: boolean;
  previewSide?: "left" | "right";
}) {
  const preview = active?.preview_image;
  return (
    <>
      {showSearch && (
        <Input
          type="search"
          aria-label="搜索技能"
          placeholder="搜索技能"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          className="mb-1 h-8 border-0 bg-transparent shadow-none"
        />
      )}
      {error && !loading ? (
        <div
          role="status"
          className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-muted-foreground"
        >
          无法读取技能目录
          <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
            重试
          </Button>
        </div>
      ) : loading || !skills.length ? (
        <PopoverDescription role="status" className="px-3 py-2">
          {loading
            ? "正在读取技能…"
            : search.trim()
              ? "没有匹配的技能"
              : "暂无可用技能"}
        </PopoverDescription>
      ) : (
        <Command
          label="创作技能"
          shouldFilter={false}
          value={active ? skillOptionKey(active) : ""}
          onValueChange={(id) => {
            const skill = skills.find((s) => skillOptionKey(s) === id);
            if (skill) onHighlight(skill);
          }}
          className="h-auto p-0"
        >
          <CommandList
            label="创作技能"
            className="max-h-[min(45dvh,23rem)] overflow-y-auto overscroll-contain"
          >
            <CommandGroup>
              {skills.map((skill) => {
                const picked = selected.some((pin) =>
                  isSameSkillVersion(pin, skill),
                );
                return (
                  <CommandItem
                    value={skillOptionKey(skill)}
                    key={skillOptionKey(skill)}
                    data-checked={picked}
                    aria-description={picked ? "已选用" : undefined}
                    aria-label={
                      skill.publication
                        ? [skill.name, skill.version, methodSource(skill)].join(
                            " ",
                          )
                        : skill.name
                    }
                    disabled={!skill.enabled && !picked}
                    data-highlighted={active === skill}
                    onPointerMove={() => onHighlight(skill)}
                    onFocus={() => onHighlight(skill)}
                    onSelect={() => onSelect(skill)}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left disabled:opacity-50",
                      active === skill && "bg-accent",
                    )}
                  >
                    <WandSparkles
                      aria-hidden
                      className="mt-1 size-4 shrink-0"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <Typeset as="span" variant="label" className="truncate">
                          {skill.name}
                          {skill.version && !skill.builtin_name
                            ? " · " + skill.version
                            : ""}
                        </Typeset>
                        {(showSearch || !skill.builtin_name) && (
                          <Typeset
                            as="span"
                            className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground"
                          >
                            {methodSource(skill)}
                          </Typeset>
                        )}
                      </span>
                      {(showSearch || !skill.enabled) && (
                        <Typeset
                          as="span"
                          variant="caption"
                          className="mt-0.5 block truncate"
                        >
                          {!skill.enabled ? "当前不可用" : skill.description}
                        </Typeset>
                      )}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      )}
      {active && !loading && previewSide && (
        <aside
          aria-label="技能预览"
          className={cn(
            "absolute bottom-0 hidden w-64 overflow-hidden rounded-xl bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/10 md:block",
            previewSide === "left"
              ? "right-[calc(100%+0.5rem)]"
              : "left-[calc(100%+0.5rem)]",
          )}
        >
          {preview?.startsWith("data:image/webp;base64,") && (
            <Image
              src={preview}
              alt=""
              width={420}
              height={236}
              unoptimized
              className="aspect-video w-full object-cover"
            />
          )}
          <div className="p-3">
            <PopoverTitle>{active.name}</PopoverTitle>
            <PopoverDescription className="mt-1">
              {active.description}
            </PopoverDescription>
          </div>
        </aside>
      )}
    </>
  );
}
