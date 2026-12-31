"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  hasAssetFilters,
  type AssetFilters,
} from "@/components/assets/asset-collection";
import { DEFAULT_PAGE_SIZE, nextPageCursor } from "@/lib/pagination";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  ListChecks,
  MoreHorizontal,
  Send,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useBatchToolbarFocus } from "@/components/assets/use-batch-toolbar-focus";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { HeaderActionButton } from "@/components/layout/header-action-button";
import { PageToolbar } from "@/components/layout/page-toolbar";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  applyPersonalHistoryCommand,
  getOperation,
  listPersonalOperationHistory,
} from "@/api/operations";
import { getProject } from "@/api/projects";
import { requireProject } from "@/components/projects/project";
import { requireTask, type Task } from "@/components/generation/contracts";
import type { GenerationSeed } from "@/components/generation/generation-input";
import { ContentState } from "@/components/layout/content-state";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogContent,
} from "@/components/ui/alert-dialog";

import { Button } from "@/components/ui/button";
import { CollectionContinuation } from "@/components/layout/collection-continuation";
import {
  Dialog,
  DialogClose,
  DialogTitle,
  DialogContent,
} from "@/components/ui/dialog";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import {
  historyFilterParams,
  requireGroupedPersonalHistory,
  type AssetKind,
} from "./asset-query";
import {
  canBatchDownload,
  historyCardTargets,
  historyCommandTarget,
  isVideoDubbing,
  hasOriginalDocument,
  hasDocumentBody,
  resultTargetKey,
  type HistoryCardTarget,
} from "./history-results";
import { HistoryResultCard } from "./history-result-card";
import { HistoryPublicationDialog } from "./history-publication-dialog";
import { assetActionFeedback } from "@/components/assets/asset-action-feedback";
import {
  downloadHistoryCards,
  type DocumentDownloadFormat,
  type HistoryDownloadResult,
} from "./history-download";

const TaskDetail = dynamic(() =>
  import("@/components/generation/task-detail").then((m) => m.TaskDetail),
);
const GenerationDialog = dynamic(() =>
  import("@/components/generation/generation-dialog").then(
    (m) => m.GenerationDialog,
  ),
);
type Command = {
  key: string;
  body: Parameters<typeof applyPersonalHistoryCommand>[0];
  cards: HistoryCardTarget[];
};

export function PersonalHistoryList({
  team,
  writable,
  kind,
  filters,
  onClear,
  onLock,
  onBatchMode,
}: {
  kind: AssetKind;
  team: boolean;
  writable: boolean;
  filters: AssetFilters;
  onClear: () => void;
  onLock: (locked: boolean) => void;
  onBatchMode: (batch: boolean) => void;
}) {
  const [page, setPage] = useState<ReturnType<
    typeof requireGroupedPersonalHistory
  > | null>(null);
  const [cursor, setCursor] = useState<string>();
  const [pending, setPending] = useState(true);
  const [failure, setFailure] = useState<{
    message: string;
    status: number;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const loadedCursors = useRef(new Set<string>());
  const [batch, setBatch] = useState(false);
  const batchToolbar = useBatchToolbarFocus(batch);
  const [chosen, setChosen] = useState<string[]>([]);
  const [detail, setDetail] = useState<HistoryCardTarget | null>(null);
  const [detailAvailable, setDetailAvailable] = useState(false);
  const detailTrigger = useRef<HTMLButtonElement | null>(null);
  const [reuse, setReuse] = useState<GenerationSeed | null>(null);
  const [deleting, setDeleting] = useState<HistoryCardTarget[] | null>(null);
  const [publishing, setPublishing] = useState<HistoryCardTarget[] | null>(
    null,
  );
  const [intent, setIntent] = useState<Command | null>(null);
  const [writing, setWriting] = useState(false);
  const [downloadFormat, setDownloadFormat] =
    useState<DocumentDownloadFormat>("pdf");
  const [downloadResults, setDownloadResults] = useState<
    HistoryDownloadResult[]
  >([]);
  const [notice, setNotice] = useState("");
  const [noticeTone, setNoticeTone] = useState<"error" | "info" | "success">(
    "error",
  );
  const busy = useRef(false);
  const actionFlight = useRef<AbortController | null>(null);
  const locked = writing || !!intent;
  const error = failure?.message;
  const nextCursor = page?.next_cursor;
  const tailError = !!(error && page && cursor);
  useEffect(
    () => () => {
      actionFlight.current?.abort();
      onLock(false);
      onBatchMode(false);
    },
    [onLock, onBatchMode],
  );
  useEffect(() => {
    const controller = new AbortController();
    const loaded = loadedCursors.current;
    if (!cursor) loaded.clear();
    listPersonalOperationHistory(
      {
        kind,
        ...historyFilterParams(filters),
        limit: DEFAULT_PAGE_SIZE,
        cursor,
      },
      { signal: controller.signal },
    )
      .then(requireGroupedPersonalHistory)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (cursor) loaded.add(cursor);
        const next = nextPageCursor(
          result.next_cursor,
          result.dayGroups.length,
          loaded,
        );
        setPage((previous) => {
          if (!cursor || !previous) return { ...result, next_cursor: next };
          const seen = new Set(
            previous.dayGroups.flatMap((day) =>
              day.items.map((item) => item.id),
            ),
          );
          const days = new Map(
            previous.dayGroups.map((day) => [day.date, day]),
          );
          for (const day of result.dayGroups) {
            const items = day.items.filter((item) => !seen.has(item.id));
            if (!items.length) continue;
            const received = days.get(day.date);
            days.set(day.date, {
              ...day,
              items: [...(received?.items ?? []), ...items],
            });
          }
          return { dayGroups: [...days.values()], next_cursor: next };
        });
        setFailure(null);
      })
      .catch((reason) => {
        if (controller.signal.aborted) return;
        const status = reason instanceof RequestError ? reason.status : 0;
        if (status === 401 || status === 403) {
          setPage(null);
          setDetail(null);
          setChosen([]);
        }
        setFailure({ message: readErrorMessage(reason), status });
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [kind, filters, cursor, retry]);
  const groups = (page?.dayGroups ?? []).map((day) => ({
    ...day,
    cards: historyCardTargets(day.items, kind, writable, team),
  }));
  const cards = groups.flatMap((day) => day.cards);
  const selected = cards.filter((card) => chosen.includes(card.key));
  const detailIndex = detail
    ? cards.findIndex((card) => card.key === detail.key)
    : -1;
  const previousDetail = detailIndex > 0 ? cards[detailIndex - 1] : undefined;
  const nextDetail = detailIndex >= 0 ? cards[detailIndex + 1] : undefined;

  function openDetail(card: HistoryCardTarget) {
    setDetailAvailable(false);
    setDetail(card);
  }
  const selectionLimit = kind === "image" || kind === "document" ? 200 : 50;
  const smallActionLimit = kind === "image" || kind === "document" ? 50 : 100;
  function toggle(card: HistoryCardTarget) {
    if (!chosen.includes(card.key) && chosen.length >= selectionLimit) {
      setNoticeTone("info");
      setNotice(`最多选择${selectionLimit}项内容。`);
      return;
    }
    setChosen((previous) =>
      previous.includes(card.key)
        ? previous.filter((key) => key !== card.key)
        : [...previous, card.key],
    );
  }
  function readHistory(cursor?: string) {
    setPending(true);
    setFailure(null);
    setCursor(cursor);
    setRetry((value) => value + 1);
  }
  async function command(
    action: "favorite" | "delete",
    targets: HistoryCardTarget[],
    favorited?: boolean,
  ) {
    if (busy.current || (!intent && (!targets.length || targets.length > 100)))
      return;
    const op: Command = intent ?? {
      key: crypto.randomUUID(),
      body: { action, favorited, targets: targets.map(historyCommandTarget) },
      cards: targets,
    };
    busy.current = true;
    setWriting(true);
    setIntent(op);
    setNoticeTone("error");
    setNotice("");
    onLock(true);
    const controller = new AbortController();
    actionFlight.current = controller;
    try {
      const response = await applyPersonalHistoryCommand(op.body, {
        headers: { "Idempotency-Key": op.key },
        signal: controller.signal,
      });
      const requested = op.body.targets ?? [];
      if (
        response.request_id !== op.key ||
        response.action !== op.body.action ||
        !Array.isArray(response.results) ||
        response.results.length !== requested.length
      )
        throw new RequestError("invalid_receipt");
      const expected = new Set(
        requested.map((item) =>
          resultTargetKey(item.operation_id!, item.output_id),
        ),
      );
      for (const item of response.results) {
        if (
          !expected.delete(
            resultTargetKey(item.operation_id!, item.output_id),
          ) ||
          typeof item.ok !== "boolean" ||
          !Number.isSafeInteger(item.revision) ||
          !Array.isArray(item.affected_output_ids)
        )
          throw new RequestError("invalid_receipt");
      }
      if (controller.signal.aborted) return;
      const outcomes = response.results.map((item) => {
        const key = resultTargetKey(item.operation_id!, item.output_id);
        return {
          key,
          ok: item.ok!,
          code: item.code ?? "",
        };
      });
      if (op.body.action === "delete" && outcomes.every((item) => item.ok)) {
        setBatch(false);
        onBatchMode(false);
      }
      setDetail(null);
      const label =
        op.body.action === "delete"
          ? "删除"
          : op.body.favorited
            ? "收藏"
            : "取消收藏";
      const failures = outcomes.filter((item) => !item.ok);
      const succeeded = outcomes.length - failures.length;
      setNoticeTone(failures.length ? "error" : "success");
      if (failures.length) {
        const reason =
          new Set(failures.map((item) => item.code)).size === 1
            ? assetActionFeedback(failures[0].code)
            : "请重试未完成的内容。";
        setNotice(
          `${succeeded ? `已${label}${succeeded}项，` : ""}${failures.length}项${label}失败。${reason}`,
        );
      } else setNotice(`已${label}${succeeded}项内容`);
      setChosen((previous) =>
        previous.filter(
          (key) => !outcomes.some((item) => item.key === key && item.ok),
        ),
      );
      setIntent(null);
      setDeleting(null);
      onLock(false);
      readHistory();
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (
        reason instanceof RequestError &&
        reason.status >= 400 &&
        reason.status < 500 &&
        reason.code !== "invalid_receipt"
      ) {
        setIntent(null);
        onLock(false);
        setNotice(readErrorMessage(reason));
      } else setNotice("操作结果尚未确认，请重试原操作。");
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setWriting(false);
    }
  }
  async function download(
    targets: HistoryCardTarget[],
    format = downloadFormat,
  ) {
    if (busy.current || locked || !canBatchDownload(targets, kind)) return;
    busy.current = true;
    setWriting(true);
    onLock(true);
    setNotice("");
    setDownloadResults([]);
    setNoticeTone("info");
    const controller = new AbortController();
    actionFlight.current = controller;
    try {
      const outcomes = await downloadHistoryCards(
        targets,
        format,
        controller.signal,
        (done, total) => setNotice(`正在准备下载 ${done}/${total}`),
      );
      if (controller.signal.aborted) return;
      if (
        kind === "audio" &&
        outcomes.length > 0 &&
        outcomes.every((item) => item.ok)
      ) {
        setBatch(false);
        onBatchMode(false);
      }
      setDownloadResults(outcomes);
      setNoticeTone(outcomes.some((item) => !item.ok) ? "error" : "success");
      setNotice(
        `已开始下载${outcomes.filter((item) => item.ok).length}项，失败${outcomes.filter((item) => !item.ok).length}项。`,
      );
      setChosen((previous) =>
        previous.filter(
          (key) =>
            outcomes.some((item) => item.key === key && !item.ok) ||
            !outcomes.some((item) => item.key === key),
        ),
      );
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) {
        setWriting(false);
        onLock(false);
      }
    }
  }
  async function startReuse(card: HistoryCardTarget, task?: Task) {
    if (busy.current || locked) return;
    busy.current = true;
    setWriting(true);
    onLock(true);
    setNotice("");
    setNoticeTone("error");
    const controller = new AbortController();
    actionFlight.current = controller;
    try {
      const [project, source] = await Promise.all([
        getProject(
          { pid: card.task.project_id },
          { signal: controller.signal },
        ).then((value) => requireProject(value)),
        task
          ? Promise.resolve(task)
          : getOperation(
              { id: card.task.id, project_id: card.task.project_id },
              { signal: controller.signal },
            ).then((value) => requireTask(value, card.task.project_id)),
      ]);
      if (project.id !== card.task.project_id || source.id !== card.task.id)
        throw new RequestError("invalid_receipt");
      if (!controller.signal.aborted) {
        setDetail(null);
        setReuse({
          prompt:
            source.inputs?.find((input) => input.role === "prompt")?.text ?? "",
          capability: kind === "document" ? "text" : kind,
          project,
          reuse: source,
        });
      }
    } catch (reason) {
      if (!controller.signal.aborted) setNotice(readErrorMessage(reason));
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) {
        setWriting(false);
        onLock(false);
      }
    }
  }
  const canFavorite =
    selected.length > 0 &&
    selected.every((card) => card.canFavorite) &&
    selected.length <= smallActionLimit;
  const canPublish =
    selected.length > 0 &&
    selected.every((card) => card.canPublish) &&
    (kind !== "image" || selected.length <= 7);
  const formatTargets = batch ? selected : cards;
  const originalOnly =
    kind === "document" &&
    formatTargets.length > 0 &&
    formatTargets.every(hasOriginalDocument);
  const canChooseFormat =
    kind === "document" && formatTargets.some(hasDocumentBody);
  const toolbar = (
    <Toolbar
      data-asset-batch
      data-selection-toolbar
      className="flex-wrap"
      aria-label="生成历史操作"
    >
      <Typeset as="span" variant="muted" role="status" className="tabular-nums">
        已选择{selected.length}项内容
      </Typeset>
      <Button
        size="lg"
        variant="ghost"
        disabled={
          locked ||
          !selected.length ||
          selected.some((card) => !card.canManage) ||
          selected.length > smallActionLimit
        }
        onClick={() => {
          setNotice("");
          setDeleting(selected);
        }}
      >
        <Trash2 data-icon="inline-start" />
        删除
      </Button>
      {canChooseFormat ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="lg"
              variant="ghost"
              disabled={locked || !canBatchDownload(selected, kind)}
            >
              <Download data-icon="inline-start" />
              下载
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              {(["pdf", "md"] as const).map((format) => (
                <DropdownMenuItem
                  key={format}
                  onSelect={() => void download(selected, format)}
                >
                  {format === "pdf" ? "下载 PDF" : "下载 Markdown"}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          size="lg"
          variant="ghost"
          disabled={locked || !canBatchDownload(selected, kind)}
          onClick={() => void download(selected)}
        >
          <Download data-icon="inline-start" />
          {originalOnly ? "下载原件" : "下载"}
        </Button>
      )}
      {(kind === "image" || kind === "video") && (
        <Button
          size="lg"
          variant="ghost"
          disabled={locked || !canPublish}
          title={
            kind === "image" && selected.length > 7
              ? "最多选择7项发布"
              : undefined
          }
          onClick={() => setPublishing(selected)}
        >
          <Send data-icon="inline-start" />
          发布
        </Button>
      )}
      <Button
        size="lg"
        variant="ghost"
        disabled={locked || !canFavorite}
        title={
          kind === "document" && selected.length > 50
            ? "文档一次最多收藏50项"
            : undefined
        }
        onClick={() =>
          void command(
            "favorite",
            selected,
            !selected.every((card) => card.favorite),
          )
        }
      >
        <Star data-icon="inline-start" />
        {selected.length > 0 && selected.every((card) => card.favorite)
          ? "取消收藏"
          : "收藏"}
      </Button>
      <Button
        size="lg"
        ref={batchToolbar}
        variant="ghost"
        disabled={locked}
        onClick={() => {
          setBatch(false);
          onBatchMode(false);
          setChosen([]);
        }}
      >
        <X data-icon="inline-start" />
        取消选择
      </Button>
    </Toolbar>
  );
  const batchAction = (
    <HeaderActionButton
      ref={batchToolbar}
      variant="ghost"
      size="icon-sm"
      data-size="toolbar-icon"
      label="批量操作"
      icon={ListChecks}
      disabled={locked || !page || (!!error && !tailError)}
      onClick={() => {
        setBatch(true);
        onBatchMode(true);
      }}
    />
  );
  return (
    <div className="grid min-w-0 gap-5">
      {writable && (
        <PageToolbar
          portal={!batch}
          slot={batch ? "actions" : "header-actions"}
        >
          {batch ? (
            toolbar
          ) : (
            <ToolbarGroup aria-label="生成历史操作">{batchAction}</ToolbarGroup>
          )}
        </PageToolbar>
      )}
      {intent && !deleting && (
        <Button
          disabled={writing}
          className="justify-self-start"
          onClick={() =>
            void command(
              intent.body.action as "favorite" | "delete",
              intent.cards,
              intent.body.favorited,
            )
          }
        >
          重试原操作
        </Button>
      )}
      {originalOnly && (
        <Typeset variant="muted">
          所选文档仅提供原件，不支持PDF或Markdown转换。
        </Typeset>
      )}
      {batch &&
        kind === "document" &&
        selected.some(hasOriginalDocument) &&
        selected.some(hasDocumentBody) && (
          <Typeset variant="muted">
            正文按所选格式导出，其余文档下载原件。
          </Typeset>
        )}
      {batch && kind === "document" && selected.length > 50 && (
        <Typeset variant="muted" role="status">
          文档一次最多收藏50项，请减少选择。
        </Typeset>
      )}

      {batch && kind === "image" && selected.length > 7 && (
        <Typeset variant="muted">最多选择7项发布</Typeset>
      )}
      {error && !tailError && (
        <ContentState
          state="error"
          title={
            failure?.status === 403
              ? "无权查看此空间的生成历史"
              : failure?.status === 401
                ? "请重新登录查看生成历史"
                : "暂时无法读取生成历史"
          }
          description={error}
          actions={
            <Button disabled={pending || locked} onClick={() => readHistory()}>
              重试读取
            </Button>
          }
        />
      )}
      {pending && !page && (
        <ContentState
          state="loading"
          loadingLayout="grid"
          title="正在读取生成历史"
        />
      )}
      {!pending && !error && !cards.length && (
        <ContentState
          className="asset-history-empty min-h-[clamp(20rem,50dvh,28.75rem)]"
          icon={null}
          title={
            hasAssetFilters(filters)
              ? "当前已开启筛选，部分内容可能被隐藏"
              : "暂无生成历史"
          }
          actions={
            hasAssetFilters(filters) ? (
              <Button variant="ghost" onClick={onClear}>
                清除全部条件
              </Button>
            ) : writable ? (
              <Button asChild className="rounded-full px-5">
                <Link href="/">开始创作</Link>
              </Button>
            ) : null
          }
        />
      )}
      {groups.map((group) => (
        <section
          key={group.date}
          aria-labelledby={`history-date-${group.date}`}
          className="grid min-w-0 gap-3"
        >
          <Typeset
            as="h2"
            id={`history-date-${group.date}`}
            className="text-xl leading-7 font-medium tracking-[-0.01em]"
          >
            {group.title}
          </Typeset>
          <div className="resource-card-grid asset-history-grid">
            {group.cards.map((card) => (
              <HistoryResultCard
                key={card.key}
                card={card}
                team={team}
                kind={kind}
                batch={batch}
                checked={chosen.includes(card.key)}
                disabled={
                  locked || (pending && !cursor) || (!!error && !tailError)
                }
                onOpen={(trigger) => {
                  detailTrigger.current = trigger;
                  openDetail(card);
                }}
                onToggle={() => toggle(card)}
                onFavorite={() =>
                  void command("favorite", [card], !card.favorite)
                }
                onDelete={() => {
                  setNotice("");
                  setDeleting([card]);
                }}
                onDownload={() => void download([card])}
                onPublish={() => setPublishing([card])}
                onReuse={() => void startReuse(card)}
              />
            ))}
          </div>
        </section>
      ))}
      <CollectionContinuation
        cursor={nextCursor}
        loading={pending}
        disabled={locked}
        error={tailError ? error : undefined}
        onContinue={() => readHistory(nextCursor ?? undefined)}
        onRetry={() => readHistory(cursor)}
        onRestart={
          tailError && (failure?.status === 400 || failure?.status === 422)
            ? () => readHistory()
            : undefined
        }
      />
      {writable && (
        <section
          aria-label="下载结果"
          aria-live="polite"
          className={downloadResults.length ? "grid gap-1 text-sm" : "sr-only"}
        >
          {downloadResults.map((item) => (
            <Typeset
              key={`${item.key}:${item.outputID}`}
              className="break-words"
            >
              {item.title} · {item.outputID.slice(0, 8)} ·{" "}
              {item.format === "original"
                ? "原件"
                : item.format === "pdf"
                  ? "PDF"
                  : "Markdown"}
              ：{item.ok ? "已开始下载" : item.message || "下载失败，请重试。"}
            </Typeset>
          ))}
        </section>
      )}
      <Dialog
        open={!!detail}
        onOpenChange={(open) => {
          if (!open && !locked) setDetail(null);
        }}
      >
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="h-[96dvh] w-[calc(100%-1rem)] max-w-[100rem] grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:h-[92dvh] sm:w-[calc(100%-2rem)] sm:max-w-[100rem]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            detailTrigger.current?.focus();
          }}
        >
          <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2 sm:px-5 sm:py-3">
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="返回生成历史"
                disabled={locked}
              >
                <ArrowLeft />
              </Button>
            </DialogClose>
            <DialogTitle>作品预览</DialogTitle>
            <div
              className="ms-auto flex items-center gap-0.5"
              role="group"
              aria-label="切换作品"
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="上一项"
                disabled={locked || !previousDetail}
                onClick={() => previousDetail && openDetail(previousDetail)}
              >
                <ChevronLeft />
              </Button>
              {detailIndex >= 0 && (
                <Typeset
                  as="span"
                  variant="caption"
                  className="min-w-12 text-center tabular-nums"
                >
                  {detailIndex + 1} / {cards.length}
                </Typeset>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="下一项"
                disabled={locked || !nextDetail}
                onClick={() => nextDetail && openDetail(nextDetail)}
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
          {detail && (
            <TaskDetail
              key={detail.key}
              projectID={detail.task.project_id}
              id={detail.task.id}
              outputID={detail.output?.id}
              presentation="asset"
              onAvailabilityChange={setDetailAvailable}
              onReuse={
                detail.canManage && detailAvailable && !locked
                  ? (task) => void startReuse(detail, task)
                  : undefined
              }
              readOnly={!detail.canManage}
              assetActions={
                !detail.canManage ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Typeset as="span" variant="muted">
                      {detail.task.author_name}
                    </Typeset>
                    {detail.canDownload && (
                      <Button
                        variant="secondary"
                        disabled={locked || !detailAvailable}
                        onClick={() => void download([detail])}
                      >
                        下载
                      </Button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <div
                      className="flex min-w-0 items-center gap-1"
                      role="group"
                      aria-label="结果管理"
                    >
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={
                          locked || !detailAvailable || !detail.canDownload
                        }
                        onClick={() => void download([detail])}
                      >
                        <Download data-icon="inline-start" />
                        {hasOriginalDocument(detail) ? "下载原件" : "下载"}
                      </Button>
                      {kind === "document" && hasDocumentBody(detail) && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              disabled={locked || !detailAvailable}
                            >
                              {downloadFormat === "pdf" ? "PDF" : "Markdown"}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            <DropdownMenuGroup>
                              {(["pdf", "md"] as const).map((format) => (
                                <DropdownMenuItem
                                  key={format}
                                  onSelect={() => setDownloadFormat(format)}
                                >
                                  {format === "pdf" ? "PDF" : "Markdown"}
                                </DropdownMenuItem>
                              ))}
                            </DropdownMenuGroup>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="ms-auto"
                        aria-label={detail.favorite ? "取消收藏" : "收藏"}
                        aria-pressed={detail.favorite}
                        disabled={
                          locked || !detailAvailable || !detail.canFavorite
                        }
                        onClick={() =>
                          void command("favorite", [detail], !detail.favorite)
                        }
                      >
                        <Star
                          className={
                            detail.favorite ? "fill-current" : undefined
                          }
                        />
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="更多操作"
                            disabled={locked || !detailAvailable}
                          >
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuGroup>
                            {(kind === "image" ||
                              (kind === "video" &&
                                !isVideoDubbing(detail))) && (
                              <DropdownMenuItem
                                disabled={!detail.canPublish}
                                onSelect={() => {
                                  setPublishing([detail]);
                                  setDetail(null);
                                }}
                              >
                                <Send />
                                发布
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => {
                                setNotice("");
                                setDeleting([detail]);
                                setDetail(null);
                              }}
                            >
                              <Trash2 />
                              删除
                            </DropdownMenuItem>
                          </DropdownMenuGroup>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    <Separator />
                  </div>
                )
              }
            />
          )}
        </DialogContent>
      </Dialog>
      {deleting && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !locked) setDeleting(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                删除 {deleting.length} 项历史记录？
              </AlertDialogTitle>
              <AlertDialogDescription>删除后无法恢复。</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={locked}>取消</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={writing}
                onClick={(event) => {
                  event.preventDefault();
                  void command("delete", deleting);
                }}
              >
                {writing ? "正在删除…" : intent ? "重试原操作" : "删除"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
      {publishing && (
        <HistoryPublicationDialog
          cards={publishing}
          onClose={() => setPublishing(null)}
          onLock={onLock}
          onPublished={(failed) => setChosen(failed)}
        />
      )}
      {reuse && (
        <GenerationDialog seed={reuse} onClose={() => setReuse(null)} />
      )}
      {notice && <FeedbackToast message={notice} tone={noticeTone} />}
    </div>
  );
}
