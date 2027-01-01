"use client";
import { OfficialStylePreview } from "@/components/styles/official-style-preview";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import { captureRequestContext } from "@/lib/session-context";
import { Paintbrush } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import useSWR from "swr";
import { updateProject } from "@/api/projects";
import { requireProject, type Project } from "@/components/projects/project";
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
const noStyle = "00000000-0000-0000-0000-000000000000";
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
  refresh: () => Promise<Project | undefined>;
}) {
  const [saving, setSaving] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => pending.current?.abort(),
    [project.id, owner.actorId, owner.scopeId],
  );
  const id = project.style_preset_id;
  const style = useSWR(
    id ? [owner.actorId, owner.scopeId, "drama-style", id] : null,
    () => readStyle(id!),
  );
  const busy = disabled || saving;
  async function save(
    change:
      | { aspect_ratio: NonNullable<API.ProjectUpdateRequest["aspect_ratio"]> }
      | { style_preset_id: string },
  ) {
    if (busy || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal, isCurrent } = captureRequestContext(controller.signal);
    setSaving(true);
    let submitted = false;
    try {
      // Import, adoption and library writes advance the same project revision.
      // Rebase a single setting only if it still matches the user's view.
      const current = await refresh();
      if (!isCurrent()) return;
      if (
        !current ||
        current.id !== project.id ||
        current.is_delete !== false ||
        current.status !== "active" ||
        current.revision < project.revision
      )
        throw Error();
      const ratio = "aspect_ratio" in change;
      const requested = ratio ? change.aspect_ratio : change.style_preset_id;
      const valueOf = (p: Project) =>
        ratio ? p.aspect_ratio : (p.style_preset_id ?? noStyle);
      if (valueOf(current) === requested) return;
      if (valueOf(current) !== valueOf(project)) {
        toast.error(
          ratio
            ? "画幅已更新，请按最新设置重新选择"
            : "风格已更新，请按最新设置重新选择",
        );
        return;
      }
      submitted = true;
      const saved = requireProject(
        await updateProject(
          { pid: project.id },
          { expected_revision: current.revision, ...change },
          {
            signal,
            sessionRecovery: "never",
            headers: { "Idempotency-Key": crypto.randomUUID() },
          },
        ),
      );
      if (
        saved.id !== project.id ||
        saved.revision <= current.revision ||
        valueOf(saved) !== requested
      )
        throw Error();
    } catch {
      if (isCurrent()) toast.error("未能确认项目设置，请核对后重试");
    } finally {
      try {
        if (submitted && isCurrent()) await refresh();
      } catch {
        if (isCurrent()) toast.error("暂时无法读取最新设置，请刷新后核对");
      } finally {
        pending.current = null;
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
              style_preset_id: v?.id ?? noStyle,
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
