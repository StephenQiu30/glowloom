"use client";

import { useRef } from "react";
import {
  FileText,
  Heart,
  ImageIcon,
  MoreHorizontal,
  Music,
  Video,
} from "lucide-react";
import { ProjectMediaThumbnail } from "@/components/media/project-media";
import {
  AssetCardButton,
  AssetCardActions,
  AssetCardCover,
  AssetCardMeta,
  AssetCardTitle,
} from "@/components/assets/asset-card-parts";
import { generationStatusLabel } from "@/components/generation/contracts";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { historySources, type AssetKind } from "./asset-query";
import {
  hasOriginalDocument,
  isVideoDubbing,
  type HistoryCardTarget,
} from "./history-results";

export function historyCardTitle(card: HistoryCardTarget) {
  const title = card.task.prompt_preview || card.task.model_name || "生成记录";
  return card.output && card.task.outputs.length > 1
    ? `${title} · 结果${card.task.outputs.findIndex((output) => output.id === card.output!.id) + 1}`
    : title;
}

export function HistoryResultCard({
  card,
  team,
  kind,
  batch,
  checked,
  disabled,
  onOpen,
  onToggle,
  onFavorite,
  onDelete,
  onDownload,
  onPublish,
  onReuse,
}: {
  card: HistoryCardTarget;
  team: boolean;
  kind: AssetKind;
  batch: boolean;
  checked: boolean;
  disabled: boolean;
  onOpen: (trigger: HTMLButtonElement | null) => void;
  onToggle: () => void;
  onFavorite: () => void;
  onDelete: () => void;
  onDownload: () => void;
  onPublish: () => void;
  onReuse: () => void;
}) {
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const openPreview = () => onOpen(previewTrigger.current);
  const output = card.output ?? card.outputs[0];
  const Icon =
    kind === "image"
      ? ImageIcon
      : kind === "video"
        ? Video
        : kind === "audio"
          ? Music
          : FileText;
  const title = historyCardTitle(card);
  const metadata = [
    team ? card.task.author_name : undefined,
    team ? historySources.get(card.task.source_kind ?? "") : undefined,
    output?.resolution,
    output?.ratio,
    card.task.model_name,
  ]
    .filter(Boolean)
    .join(" · ");
  const caption =
    [generationStatusLabel(card.task), metadata].filter(Boolean).join(" · ") ||
    new Date(card.task.create_time).toLocaleString("zh-CN");
  return (
    <article
      className="group relative min-w-0 [contain-intrinsic-size:auto_16rem] [content-visibility:auto]"
      aria-label={title}
    >
      <AssetCardButton
        ref={previewTrigger}
        disabled={disabled}
        aria-pressed={batch ? checked : undefined}
        onClick={batch ? onToggle : openPreview}
      >
        <AssetCardCover shape="square">
          {output?.media_asset_id &&
          output.moderation_status === "passed" &&
          (output.kind === "image" || output.kind === "video") ? (
            <ProjectMediaThumbnail
              projectID={card.task.project_id}
              id={output.media_asset_id}
              kind={output.kind}
            />
          ) : (
            <Icon className="size-8 text-muted-foreground" aria-hidden="true" />
          )}
        </AssetCardCover>
        <AssetCardTitle>{title}</AssetCardTitle>
        <AssetCardMeta title={caption}>{caption}</AssetCardMeta>
      </AssetCardButton>
      {batch ? (
        <Checkbox
          className="absolute top-3 left-3 after:-inset-3.5"
          checked={checked}
          disabled={disabled}
          aria-label={`选择${title}`}
          onCheckedChange={onToggle}
        />
      ) : !card.canManage ? (
        card.canDownload && (
          <AssetCardActions>
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={onDownload}
            >
              下载
            </Button>
          </AssetCardActions>
        )
      ) : (
        <AssetCardActions>
          <Button
            size="icon"
            variant="ghost"
            className="max-md:size-11"
            disabled={disabled || !card.canFavorite}
            aria-pressed={card.favorite}
            aria-label={`${card.favorite ? "取消收藏" : "收藏"}${title}`}
            onClick={onFavorite}
          >
            <Heart
              aria-hidden="true"
              className={card.favorite ? "fill-current" : undefined}
            />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon"
                variant="ghost"
                className="max-md:size-11"
                disabled={disabled}
                aria-label={`更多 · ${title}`}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuItem onSelect={openPreview}>
                  查看详情
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onReuse}>再次创作</DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!card.canFavorite}
                  onSelect={onFavorite}
                >
                  {card.favorite ? "取消收藏" : "收藏"}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={!card.canDownload}
                  onSelect={onDownload}
                >
                  {hasOriginalDocument(card) ? "下载原件" : "下载"}
                </DropdownMenuItem>
                {(kind === "image" ||
                  (kind === "video" && !isVideoDubbing(card))) && (
                  <DropdownMenuItem
                    disabled={!card.canPublish}
                    onSelect={onPublish}
                  >
                    发布
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={onDelete}>删除</DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </AssetCardActions>
      )}
    </article>
  );
}
