"use client";
import { OfficialStylePreview } from "@/components/styles/official-style-preview";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { Paintbrush } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import useSWR from "swr";
import { updateProject } from "@/api/projects";
import { type Project } from "@/components/projects/project";
import {
  StyleLibraryPopover,
  type StyleOwner,
} from "@/components/styles/style-library-popover";
import { PersonalMediaPreview } from "@/components/media/personal-reference-picker";
import { MediaRatioIcon } from "@/components/canvas/runtime/components/generation/parameters/media-ratio-icon";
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
import { compositionRatios as ratios } from "@/components/generation/image-dimensions";
function FrameIcon({ ratio }: { ratio: string }) {
  const [width, height] = ratio.split(":").map(Number);
  return <MediaRatioIcon width={width} height={height} size={18} />;
}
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
    <ToolbarGroup appearance="plain" separated aria-label="项目画面设置">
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
          {style.data?.cover_item_id && style.data.cover_asset_id ? (
            <span
              aria-hidden="true"
              className="relative h-4 w-6 shrink-0 overflow-hidden rounded-sm"
            >
              <PersonalMediaPreview
                itemID={style.data.cover_item_id}
                assetID={style.data.cover_asset_id}
                title={style.data.name}
              />
            </span>
          ) : (
            <span className="relative inline-flex h-4 w-6 shrink-0 justify-center overflow-hidden rounded-sm">
              <OfficialStylePreview
                style={style.data}
                fallback={<Paintbrush data-icon="inline-start" />}
              />
            </span>
          )}
          <Typeset as="span" className="hidden max-w-32 truncate md:inline">
            {style.data?.name ?? "风格库"}
          </Typeset>
        </Button>
      </StyleLibraryPopover>
      <span aria-hidden="true" className="h-3 w-px bg-border" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            data-size="toolbar"
            disabled={busy}
            aria-label={`全局比例 ${project.aspect_ratio}`}
          >
            <FrameIcon ratio={project.aspect_ratio} />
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
                <FrameIcon ratio={r} />
                {r}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </ToolbarGroup>
  );
}
