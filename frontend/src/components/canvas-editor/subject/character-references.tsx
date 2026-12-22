"use client";

import { useContext, useRef, useState, type ReactNode } from "react";
import {
  FolderOpen,
  MousePointer2,
  Plus,
  Replace,
  Upload,
  X,
} from "lucide-react";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { ProjectAssetDialog } from "@/components/media/project-asset-dialog";
import type { ComposerSession } from "@/components/generation/composer-session";
import {
  emptyPromptDraft,
  labelKind,
  type ReferenceBinding,
  type PromptDraft,
} from "@/components/generation/prompt-document";
import { mediaBinding } from "@/components/generation/reference-source";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import {
  CanvasMediaSelectionContext,
  resolvePickedMedia,
} from "../lib/canvas-media-selection";
import { SubjectNodeMedia } from "./subject-node-media";
import {
  projectSubjectMedia,
  SUBJECT_REFERENCE_LIMIT,
  type CanvasSubjectMedia,
  type CanvasSubjectConfig,
} from "./subject-node-state";

type Tile = {
  media: CanvasSubjectMedia;
  binding: ReferenceBinding;
  config: CanvasSubjectConfig;
};
const limit = SUBJECT_REFERENCE_LIMIT + 1;
export function characterDraft(bindings: ReferenceBinding[], prompt?: string) {
  const draft = emptyPromptDraft();
  for (const item of bindings) {
    const kind = labelKind(item);
    draft.labelState.allocations[item.id] = {
      labelKind: kind,
      ordinal: (draft.labelState.highWater[kind] =
        (draft.labelState.highWater[kind] ?? 0) + 1),
    };
    draft.references.push({ ...item, order: draft.references.length });
  }
  if (prompt)
    draft.document.content[0].content = [{ type: "text", text: prompt }];
  return draft;
}
export function characterTiles(
  draft: PromptDraft,
  pin?: CanvasSubjectConfig,
): Tile[] {
  return draft.references.flatMap((binding): Tile[] => {
    const { source } = binding;
    if (source.kind === "media" && binding.mediaKind === "image")
      return [
        {
          media: {
            asset_id: source.sourceId,
            asset_revision: Number(source.sourceVersion),
            kind: "image",
          },
          binding,
          config: { version: 1 },
        },
      ];
    if (source.kind !== "subject" && source.kind !== "canvas_subject")
      return [];
    const config: CanvasSubjectConfig =
      source.kind === "subject"
        ? {
            version: 1,
            subject_id: source.sourceId,
            version_id: source.sourceVersion,
          }
        : (pin ?? { version: 1 });
    return source.media.flatMap((item) =>
      item.mediaKind === "image"
        ? [
            {
              media: {
                asset_id: item.sourceId,
                asset_revision: Number(item.sourceVersion),
                kind: "image",
                binding_id: item.bindingId,
              },
              binding,
              config,
            },
          ]
        : [],
    );
  });
}

type Props = {
  projectID: string;
  scopeID: string;
  session: ComposerSession;
  draft: PromptDraft;
  disabled: boolean;
  client: CanvasYjsLiveSession;
  targetID?: string;
  getSignal: () => AbortSignal | null;
  onPicking: (value: boolean) => void;
  pin?: CanvasSubjectConfig;
};
export function CharacterReferences({
  projectID,
  scopeID,
  session,
  draft,
  disabled,
  client,
  targetID,
  getSignal,
  onPicking,
  pin,
}: Props) {
  const select = useContext(CanvasMediaSelectionContext);
  const [picker, setPicker] = useState<{
    replace?: ReferenceBinding;
    upload: boolean;
  }>();
  const [error, setError] = useState("");
  const [epoch] = useState(client.getDocumentEpoch);
  const trigger = useRef<HTMLButtonElement>(null);
  const tiles = characterTiles(draft, pin);
  function accept(assets: API.AssetSummary[], replace?: ReferenceBinding) {
    const signal = getSignal();
    if (
      !signal ||
      signal.aborted ||
      session.editor.isDestroyed ||
      client.getDocumentEpoch() !== epoch ||
      !client.getSnapshot().writable ||
      client.getSnapshot().migration
    )
      throw new Error("画布已变化，请重新打开角色造型");
    const current = session.snapshot().draft;
    const original = current.references.find((r) => r.id === replace?.id);
    if (
      replace &&
      (!original ||
        original.bindingGeneration !== replace.bindingGeneration ||
        assets.length !== 1)
    )
      throw new Error("参考图已变化，请重新选择");
    const remaining = characterTiles(current, pin).filter(
      (tile) => tile.binding.id !== replace?.id,
    );
    if (remaining.length + assets.length > limit)
      throw new Error("最多添加 4 张参考图片");
    const ids = new Set(remaining.map((t) => t.media.asset_id));
    const inputs = assets.map((asset) => {
      const item = projectSubjectMedia(asset, projectID);
      if (item.kind !== "image") throw new Error("请选择图片");
      if (ids.has(item.asset_id)) throw new Error("参考图片重复，请重新选择");
      ids.add(item.asset_id);
      return mediaBinding(asset, "reference_image");
    });
    if (replace) {
      if (!session.replaceReference(replace.id, inputs[0]))
        throw new Error("参考图无法替换");
    } else {
      for (const input of inputs)
        if (!session.insertReference(input, false))
          throw new Error("参考图未添加，请重试");
    }
    setError("");
    setPicker(undefined);
  }
  async function pickCanvas(replace?: ReferenceBinding) {
    const signal = getSignal();
    if (!select || !signal || signal.aborted) return;
    setError("");
    onPicking(true);
    try {
      const picked = await select(targetID ?? null, ["image"], signal);
      if (signal.aborted || !picked) return;
      const asset = await resolvePickedMedia(client, projectID, picked, signal);
      accept([asset], replace);
    } catch (e) {
      if (!signal.aborted)
        setError(e instanceof Error ? e.message : "所选图片无法读取");
    } finally {
      if (!signal.aborted) {
        onPicking(false);
        requestAnimationFrame(() =>
          trigger.current?.focus({ preventScroll: true }),
        );
      }
    }
  }
  function options(button: ReactNode, replace?: ReferenceBinding) {
    return (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
        <DropdownMenuContent
          className="canvas-subject-add-menu"
          data-canvas-no-zoom
          data-canvas-shortcuts-ignore
        >
          <DropdownMenuItem
            onSelect={() => setPicker({ upload: true, replace })}
          >
            <Upload />
            本地添加
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => setPicker({ upload: false, replace })}
          >
            <FolderOpen />
            从资产库选择
          </DropdownMenuItem>
          {select && (
            <DropdownMenuItem onSelect={() => void pickCanvas(replace)}>
              <MousePointer2 />
              从画布选择
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  function image(tile: Tile, index: number) {
    return (
      <SubjectNodeMedia
        scopeID={scopeID}
        projectID={projectID}
        media={tile.media}
        config={tile.config}
        label={"参考图 " + (index + 1)}
      />
    );
  }
  return (
    <div className="canvas-character-references" aria-label="角色参考图">
      {tiles.map((tile, index) => {
        const single = tile.binding.source.kind === "media";
        const last = tiles[index + 1]?.binding.id !== tile.binding.id;
        return (
          <div
            key={tile.binding.id + "/" + tile.media.asset_id}
            className="canvas-character-thumbnail"
          >
            <HoverCard openDelay={120} closeDelay={300}>
              <HoverCardTrigger asChild>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={"预览参考图 " + (index + 1)}
                >
                  {image(tile, index)}
                  <span>{index + 1}</span>
                </Button>
              </HoverCardTrigger>
              <HoverCardContent
                side="top"
                className="canvas-character-popover"
                data-canvas-shortcuts-ignore
              >
                {image(tile, index)}
                {single &&
                  options(
                    <Button variant="secondary" size="sm" disabled={disabled}>
                      <Replace />
                      替换
                    </Button>,
                    tile.binding,
                  )}
              </HoverCardContent>
            </HoverCard>
            {single &&
              options(
                <Button
                  className="canvas-character-swap"
                  aria-label={"替换参考图 " + (index + 1)}
                  variant="secondary"
                  size="icon-sm"
                  disabled={disabled}
                >
                  <Replace />
                </Button>,
                tile.binding,
              )}
            {last && (
              <Button
                className="canvas-character-remove"
                variant="secondary"
                size="icon-sm"
                disabled={disabled}
                aria-label={
                  single ? "移除参考图 " + (index + 1) : "移除主体参考"
                }
                onClick={() => {
                  if (!session.removeReference(tile.binding.id))
                    setError("无法移除参考图");
                }}
              >
                <X />
              </Button>
            )}
          </div>
        );
      })}
      {tiles.length < limit &&
        options(
          <Button
            ref={trigger}
            className="canvas-character-plus"
            variant="ghost"
            disabled={disabled}
            size="icon"
            aria-label="添加参考图片"
          >
            <Plus />
          </Button>,
        )}
      {picker && (
        <ProjectAssetDialog
          projectID={projectID}
          initialKind="image"
          allowedKinds={["image"]}
          selectionLimit={picker.replace ? 1 : limit - tiles.length}
          initialUpload={picker.upload}
          canvasPresentation
          confirmLabel={picker.replace ? "替换" : "添加参考"}
          onClose={() => setPicker(undefined)}
          onAdd={(assets) => accept(assets, picker.replace)}
        />
      )}
      {error && <FeedbackToast message={error} />}
    </div>
  );
}
