"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { GitFork } from "lucide-react";
import type { RecoveryField } from "@glowloom/canvas";
import { toast } from "@/components/feedback/notification";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

type Source = { sourceId: string; reason?: string; fields: RecoveryField[] };

const draftMessages: Record<string, string> = {
  FIELD_CONFLICT: "其他人已修改同一处。你的修改已保留为草稿。",
  TARGET_DELETED: "目标节点已被删除。可以把你的内容恢复为新节点。",
  REMOTE_DELETED: "目标节点已被删除。可以把你的内容恢复为新节点。",
  REVIEW_STALE: "此后画布已有更新。",
  EPOCH_CHANGED: "这份草稿来自画布恢复前的版本。",
  WRITE_BASE_EXPIRED: "这份草稿来自更早的画布版本。",
};
type Actions = {
  nodeName?: (id: string) => string | undefined;
  writable: boolean;
  commitSeq: string;
  apply: (id: string, fields: RecoveryField[], seq: string) => Promise<void>;
  discard: (id: string) => Promise<void>;
};

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

function documentText(value: unknown): string {
  const node = object(value);
  if (typeof node.text === "string") return node.text;
  if (Array.isArray(node.content))
    return node.content.map(documentText).join(node.type === "doc" ? "\n" : "");
  return "";
}

function preview(field: RecoveryField, cell: RecoveryField["after"]) {
  if (!cell.exists) return "已移除";
  if (typeof cell.value === "string") return cell.value || "空白";
  const data = object(cell.value);
  if (field.field === "placement") {
    const position = object(data.position);
    if (typeof position.x === "number" && typeof position.y === "number")
      return `X ${Math.round(position.x)}，Y ${Math.round(position.y)}`;
  }
  if (
    field.field === "size" &&
    typeof data.width === "number" &&
    typeof data.height === "number"
  )
    return `${Math.round(data.width)} × ${Math.round(data.height)}`;

  const config = object(data.config);
  const draft = object(config.draft);
  const palette = object(object(config.cinema_kit).palette).name;
  const prompt = documentText(object(draft.composer).document) || draft.prompt;
  if (field.field === "native")
    return (
      [
        typeof palette === "string" && palette,
        typeof prompt === "string" && prompt,
      ]
        .filter(Boolean)
        .join(" · ") || "素材与节点设置"
    );
  if (field.field === "form")
    return (
      documentText(object(object(data.canvasInput).draft).document) ||
      "生成参数"
    );
  if (field.field === "textDocument")
    return documentText(data.content) || "空白正文";
  if (field.field === "entity" && typeof data.title === "string")
    return data.title;
  return (
    {
      placement: "节点位置",
      size: "节点尺寸",
      fileReferences: "引用素材",
      parameters: "生成参数",
    }[field.field] ?? "画布编辑"
  );
}

function Draft({
  source,
  nodeName,
  writable,
  commitSeq,
  apply,
  discard,
}: Actions & { source: Source }) {
  const [busy, setBusy] = useState(false);
  const reason = source.reason && draftMessages[source.reason];
  const applyTogether =
    source.reason === "FIELD_CONFLICT" || source.reason === "REVIEW_STALE";
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch {
      toast.error("草稿尚未处理，请重试");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="grid gap-2">
      {reason && <Typeset variant="body">{reason}</Typeset>}
      {source.fields.map((field) => (
        <div className="grid gap-1" key={field.key}>
          {field.collection === "nodes" && nodeName && (
            <Typeset as="span" className="truncate font-medium">
              {nodeName(field.targetId)}
            </Typeset>
          )}
          <Typeset as="div" className="line-clamp-3 wrap-anywhere">
            我的修改：{preview(field, field.after)}
          </Typeset>
          {!field.copyRequired && (
            <Typeset
              as="span"
              variant="caption"
              className="line-clamp-2 wrap-anywhere"
            >
              当前版本：{preview(field, field.current)}
            </Typeset>
          )}
          {!applyTogether && (
            <Button
              className="justify-self-start"
              variant="secondary"
              size="xs"
              disabled={busy || !writable}
              onClick={() =>
                void run(() =>
                  apply(
                    source.sourceId,
                    [{ ...field, copyNode: field.copyRequired }],
                    commitSeq,
                  ),
                )
              }
            >
              {field.copyRequired ? "另存为新节点" : "恢复这项内容"}
            </Button>
          )}
        </div>
      ))}
      {applyTogether && (
        <Button
          className="justify-self-start"
          variant="secondary"
          size="xs"
          disabled={busy || !writable}
          onClick={() =>
            void run(() =>
              apply(
                source.sourceId,
                source.fields.map((field) => ({
                  ...field,
                  copyNode: field.copyRequired,
                })),
                commitSeq,
              ),
            )
          }
        >
          恢复这组修改
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="ghost"
          size="xs"
          disabled={busy}
          onClick={() =>
            confirmDiscard
              ? void run(() => discard(source.sourceId))
              : setConfirmDiscard(true)
          }
        >
          {confirmDiscard
            ? "确认放弃这份草稿"
            : source.reason
              ? "保留当前版本"
              : "放弃草稿"}
        </Button>
        {confirmDiscard && (
          <Button
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => setConfirmDiscard(false)}
          >
            取消
          </Button>
        )}
      </div>
    </section>
  );
}

export function CanvasLocalDrafts({
  sources,
  remainingDrafts = 0,
  ...actions
}: Actions & { sources: Source[]; remainingDrafts?: number }) {
  const conflicts = sources.filter(
    (source) =>
      source.reason === "FIELD_CONFLICT" || source.reason === "REVIEW_STALE",
  ).length;
  const label = conflicts ? `修改冲突 · ${conflicts}` : "本页草稿";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="xs"
          aria-label={label}
          variant={conflicts ? "secondary" : "ghost"}
          className="max-sm:min-h-11"
        >
          {conflicts > 0 && <GitFork data-icon="inline-start" />}
          <Typeset as="span" role="status">
            {label}
          </Typeset>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="本页草稿"
        className="max-h-(--radix-popover-content-available-height) max-w-[calc(100dvw-2rem)] gap-4 overflow-auto max-sm:[&_button]:min-h-11"
      >
        <PopoverTitle>本页草稿</PopoverTitle>
        {remainingDrafts > 0 && (
          <Typeset variant="caption">
            还有 {remainingDrafts} 份本页草稿。
          </Typeset>
        )}
        {sources.map((source) => (
          <Draft key={source.sourceId} source={source} {...actions} />
        ))}
      </PopoverContent>
    </Popover>
  );
}
