"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { Paintbrush, Ratio } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import useSWR from "swr";
import { updateProject } from "@/api/projects";
import { type Project } from "@/components/projects/project";
import {
  StyleLibraryPopover,
  type StyleOwner,
} from "@/components/styles/style-library-popover";
import { readStyle } from "@/components/styles/style-api";
import { Button } from "@/components/ui/button";
import { ToolbarGroup } from "@/components/ui/toolbar";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
const ratios = ["9:16", "16:9", "21:9", "3:4", "4:3", "1:1"] as const;
export function DramaSettings({
  project,
  owner,
  disabled,
  refresh,
}: {
  project: Project;
  owner: StyleOwner;
  disabled: boolean;
  refresh: () => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  const id = project.style_preset_id;
  const style = useSWR(
    id ? [owner.actorId, owner.scopeId, "drama-style", id] : null,
    () => readStyle(id!),
  );
  const busy = disabled || saving;
  async function save(
    change: Omit<API.ProjectUpdateRequest, "expected_revision">,
  ) {
    if (busy) return;
    setSaving(true);
    try {
      const saved = await updateProject(
        { pid: project.id },
        { expected_revision: project.revision, ...change },
        { headers: { "Idempotency-Key": crypto.randomUUID() } },
      );
      if (
        saved.id !== project.id ||
        (change.aspect_ratio && saved.aspect_ratio !== change.aspect_ratio) ||
        (change.style_preset_id &&
          (saved.style_preset_id ?? "00000000-0000-0000-0000-000000000000") !==
            change.style_preset_id)
      )
        throw Error();
    } catch {
      toast.error("未能确认项目设置，请刷新后重试");
    } finally {
      try {
        await refresh();
      } finally {
        setSaving(false);
      }
    }
  }
  return (
    <ToolbarGroup separated aria-label="项目画面设置">
      <StyleLibraryPopover
        owner={owner}
        value={style.data ?? null}
        flatSelection
        disabled={busy}
        onChange={(v) => {
          if (v?.id !== (id ?? undefined))
            void save({
              style_preset_id: v?.id ?? "00000000-0000-0000-0000-000000000000",
            });
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          data-size="toolbar"
          disabled={busy}
          aria-label="风格库"
          title={style.data?.name ?? "风格库"}
        >
          <Paintbrush data-icon="inline-start" />
          <Typeset as="span" className="hidden max-w-24 truncate md:inline">
            {style.data?.name ?? "风格库"}
          </Typeset>
        </Button>
      </StyleLibraryPopover>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            data-size="toolbar"
            disabled={busy}
            aria-label={`全局比例 ${project.aspect_ratio}`}
          >
            <Ratio data-icon="inline-start" />
            {project.aspect_ratio}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={project.aspect_ratio}
            onValueChange={(value) => {
              const ratio = ratios.find((r) => r === value);
              if (ratio && ratio !== project.aspect_ratio)
                void save({ aspect_ratio: ratio });
            }}
          >
            {ratios.map((r) => (
              <DropdownMenuRadioItem key={r} value={r}>
                {r}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarGroup>
  );
}
