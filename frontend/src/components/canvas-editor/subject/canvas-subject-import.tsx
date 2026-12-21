"use client";
import { useEffect, useRef, useState } from "react";
import { ListFilter, Search, Star, X } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TaskStatusIcon } from "@/components/feedback/task-status-icon";
import { batchSubjects, getSubjectVersion } from "@/api/subjects";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogClose,
  DialogTitle,
  DialogFooter,
  DialogContent,
} from "@/components/ui/dialog";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import {
  selectedSubjectMedia,
  requireSubjectBatchResult,
  subjectBatchError,
  subjectTypes,
  type SubjectType,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { useSubjectPage } from "@/components/subjects/use-subject-page";
import { requireCanvasSubjectVersion } from "@/components/canvas/lib/canvas-subject-source";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { canonical } from "@/components/generation/draft-save";
import {
  importCanvasSubjects,
  MAX_SUBJECTS_PER_IMPORT,
  subjectConfig,
  type ImportedSubjectPin,
} from "./subject-node-state.ts";

type AppliedImport = {
  epoch: string;
  pins: ImportedSubjectPin[];
};

export function CanvasSubjectImport({
  client,
  nodeID,
  onChoose,
  actorID,
  scopeID,
  onClose,
}: {
  client: CanvasYjsLiveSession;
  nodeID?: string;
  onChoose?: (subject: UnifiedSubject) => void;
  actorID: string;
  scopeID: string;
  onClose: () => void;
}) {
  const { context, current } = useRequestDialogContext(onClose, scopeID);
  const available = current && context.scopeID === scopeID;
  const [query, setQuery] = useState("");
  const [favorite, setFavorite] = useState(false);
  const [type, setType] = useState<SubjectType>();
  const [revision, refresh] = useState(0);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const favoriteCommand = useRef<{ key: string; body: API.BatchInput } | null>(
    null,
  );
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<UnifiedSubject[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const [applied, setApplied] = useState<AppliedImport | null>(null);
  const selectionLocked = busy || !!applied || favoriteBusy;
  const listing = useSubjectPage(context, {
    actorID,
    scopeID,
    query: query.trim(),
    type,
    revision,
    favorite,
    page,
    pageSize,
    debounceMs: 200,
    enabled: available,
  });
  useEffect(() => () => flight.current?.abort(), []);
  const close = () => {
    if (saving) return;
    flight.current?.abort();
    onClose();
  };
  async function toggleFavorite(subject: UnifiedSubject) {
    if (!context.isCurrent() || selectionLocked || flight.current) return;
    const action = subject.favorite ? "unfavorite" : "favorite";
    const existing = favoriteCommand.current;
    const command =
      existing &&
      existing.body.action === action &&
      existing.body.items?.[0]?.id === subject.id &&
      existing.body.items[0].expected_revision === subject.revision
        ? existing
        : {
            key: crypto.randomUUID(),
            body: {
              action,
              items: [{ id: subject.id, expected_revision: subject.revision }],
            },
          };
    favoriteCommand.current = command;
    const controller = new AbortController();
    flight.current = controller;
    const { signal, isCurrent } = context.withSignal(controller.signal);
    setFavoriteBusy(true);
    setError("");
    try {
      const response = await batchSubjects(command.body, {
        signal,
        headers: { "Idempotency-Key": command.key },
      });
      if (!isCurrent()) return;
      const result = requireSubjectBatchResult(response, [
        { id: subject.id, expected_revision: subject.revision },
      ]);
      favoriteCommand.current = null;
      const item = result.items[0];
      if (item.status !== "succeeded") setError(subjectBatchError(item.code));
      if (favorite && page > 1 && listing.page?.items.length === 1)
        setPage(page - 1);
      refresh((value) => value + 1);
    } catch {
      if (isCurrent()) setError("收藏状态尚未确认，请重试");
    } finally {
      if (flight.current === controller) flight.current = null;
      if (isCurrent()) setFavoriteBusy(false);
      controller.abort();
    }
  }
  async function confirm() {
    if (
      !available ||
      !context.isCurrent() ||
      flight.current ||
      !selected.length
    )
      return;
    const controller = new AbortController();
    const { signal, isCurrent } = context.withSignal(controller.signal);
    flight.current = controller;
    setBusy(true);
    setError("");
    const epoch = applied?.epoch ?? client.getDocumentEpoch();
    const checkEpoch = () => {
      if (!epoch || client.getDocumentEpoch() !== epoch)
        throw new Error("画布历史版本已变化，请重新确认导入");
      return epoch;
    };
    try {
      const originalEpoch = checkEpoch();
      let submission = applied;
      if (!submission) {
        const initial = client
          .getSnapshot()
          .document?.nodes.find((node) => node.id === nodeID);
        const baseline = initial
          ? canonical([initial.title, subjectConfig(initial)])
          : null;
        const verified = await Promise.all(
          selected.map(async (subject) =>
            requireCanvasSubjectVersion(
              await getSubjectVersion(
                { id: subject.id, version: subject.version_id },
                { signal },
              ),
              scopeID,
              { subject_id: subject.id, version_id: subject.version_id },
            ),
          ),
        );
        if (!isCurrent()) return;
        checkEpoch();
        if (onChoose) {
          onChoose(verified[0]);
          return;
        }
        if (!nodeID) throw new Error("导入目标已不存在");
        const graph = client.getSnapshot().document;
        const target = graph?.nodes.find((node) => node.id === nodeID);
        if (
          !graph ||
          !target ||
          canonical([target.title, subjectConfig(target)]) !== baseline
        )
          throw new Error("主体节点已变化，请重新确认导入");
        const { graph: next, pins } = importCanvasSubjects(
          graph,
          nodeID,
          verified,
        );
        if (!client.canAccept(next))
          throw new Error("画布当前不可编辑，选择已保留");
        submission = { epoch: originalEpoch, pins };
        client.change(next, true);
        setApplied(submission);
      }
      setSaving(true);
      const saved = await client.waitForSaved(checkEpoch, signal);
      if (!isCurrent()) return;
      const pinsByNode = new Map(
        saved.nodes?.map((node) => [node.id, node.config?.subject]),
      );
      if (
        !submission.pins.every(({ nodeID, subjectID, versionID }) => {
          const pin = pinsByNode.get(nodeID);
          return pin?.subject_id === subjectID && pin.version_id === versionID;
        })
      )
        throw new Error("保存回执尚未确认所选主体版本");
      onClose();
    } catch (cause) {
      if (isCurrent())
        setError(cause instanceof Error ? cause.message : "导入尚未确认");
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        if (isCurrent()) {
          setBusy(false);
          setSaving(false);
        }
      }
      controller.abort();
    }
  }
  if (!available) return null;
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogContent
        aria-describedby={undefined}
        className="canvas-subject-import"
        onMouseDown={(event) => event.stopPropagation()}
        showCloseButton={false}
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        onPointerDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => {
          if (saving) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>主体</DialogTitle>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭"
              disabled={saving}
            >
              <X />
            </Button>
          </DialogClose>
        </DialogHeader>
        <div className="canvas-subject-import-tools">
          <Tabs
            value={type ?? "all"}
            onValueChange={(value) => {
              setType(subjectTypes.find((item) => item.value === value)?.value);
              setPage(1);
            }}
          >
            <TabsList aria-label="主体类型" variant="line">
              {[{ value: "all", label: "全部" }, ...subjectTypes].map(
                (item) => (
                  <TabsTrigger
                    key={item.value}
                    value={item.value}
                    disabled={selectionLocked}
                  >
                    {item.label}
                  </TabsTrigger>
                ),
              )}
            </TabsList>
          </Tabs>
          <div className="canvas-subject-search">
            <Search aria-hidden />
            <Input
              aria-label="搜索主体"
              placeholder="搜索"
              value={query}
              disabled={selectionLocked}
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label="筛选主体"
                aria-pressed={favorite}
                disabled={selectionLocked}
              >
                <ListFilter />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="z-[120]">
              <DropdownMenuCheckboxItem
                checked={favorite}
                onCheckedChange={(value) => {
                  setFavorite(value);
                  setPage(1);
                }}
              >
                收藏
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="canvas-subject-import-grid">
          {listing.page?.items.map((subject) => (
            <div key={subject.id} className="canvas-subject-import-card">
              <Label>
                <div>
                  <UnifiedSubjectMedia
                    scopeID={scopeID}
                    media={selectedSubjectMedia(subject, subject.primary)}
                    label={subject.name}
                  />
                </div>
                <span>{subject.name}</span>
                <Checkbox
                  aria-label={`选择主体 ${subject.name}`}
                  disabled={
                    selectionLocked ||
                    (!onChoose &&
                      !selected.some((item) => item.id === subject.id) &&
                      selected.length >= MAX_SUBJECTS_PER_IMPORT)
                  }
                  checked={selected.some((item) => item.id === subject.id)}
                  onCheckedChange={(value) =>
                    setSelected((items) =>
                      value
                        ? onChoose
                          ? [subject]
                          : [...items, subject]
                        : items.filter((item) => item.id !== subject.id),
                    )
                  }
                />
              </Label>
              <Button
                variant="ghost"
                size="icon-xs"
                className="canvas-subject-favorite"
                aria-label={`${subject.favorite ? "取消收藏" : "收藏"} ${subject.name}`}
                aria-pressed={subject.favorite}
                disabled={selectionLocked}
                onClick={() => void toggleFavorite(subject)}
              >
                <Star fill={subject.favorite ? "currentColor" : "none"} />
              </Button>
            </div>
          ))}
          {listing.loading && <p role="status">正在读取主体…</p>}
          {listing.failure && <FeedbackToast message="暂时无法读取主体库" />}
          {listing.page?.total === 0 && (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>暂无主体</EmptyTitle>
                <EmptyDescription>
                  可调整搜索条件，或先在主体库添加主体。
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
        {error && <FeedbackToast message={error} />}
        <DialogFooter>
          <span className="mr-auto text-sm text-muted-foreground">
            已选择 {selected.length} 个素材
          </span>
          {(page > 1 || (listing.page?.total ?? 0) > pageSize) && (
            <>
              <PageSizeSelect
                label="主体每页数量"
                value={pageSize}
                disabled={selectionLocked}
                onChange={(size) => {
                  setPageSize(size);
                  setPage(1);
                }}
              />
              <Button
                variant="ghost"
                disabled={selectionLocked || page <= 1}
                onClick={() => setPage((value) => value - 1)}
              >
                上一页
              </Button>
              <Button
                variant="ghost"
                disabled={
                  selectionLocked ||
                  !listing.page ||
                  page * pageSize >= listing.page.total
                }
                onClick={() => setPage((value) => value + 1)}
              >
                下一页
              </Button>
            </>
          )}
          <Button
            disabled={busy || favoriteBusy || !selected.length}
            onClick={() => void confirm()}
          >
            {busy ? (
              <>
                <TaskStatusIcon />
                {saving ? "正在保存…" : "正在导入…"}
              </>
            ) : applied ? (
              "检查保存状态"
            ) : (
              "确认"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
