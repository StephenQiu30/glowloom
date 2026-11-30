"use client";
import { useEffect, useRef, useState } from "react";
import { Heart, LoaderCircle } from "lucide-react";
import { getSubjectVersion } from "@/api/subjects";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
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
  actorID,
  scopeID,
  onClose,
}: {
  client: CanvasYjsLiveSession;
  nodeID: string;
  actorID: string;
  scopeID: string;
  onClose: () => void;
}) {
  const { context, current } = useRequestDialogContext(onClose, scopeID);
  const available = current && context.scopeID === scopeID;
  const [query, setQuery] = useState("");
  const [favorite, setFavorite] = useState(false);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<UnifiedSubject[]>([]);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const [applied, setApplied] = useState<AppliedImport | null>(null);
  const selectionLocked = busy || !!applied;
  const listing = useSubjectPage(context, {
    actorID,
    scopeID,
    query: query.trim(),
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
        const baseline = initial ? canonical(subjectConfig(initial)) : null;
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
        const graph = client.getSnapshot().document;
        const target = graph?.nodes.find((node) => node.id === nodeID);
        if (!graph || !target || canonical(subjectConfig(target)) !== baseline)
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
        showCloseButton={!busy}
        onPointerDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => {
          if (saving) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>主体导入</DialogTitle>
        </DialogHeader>
        <div className="canvas-subject-import-tools">
          <Input
            aria-label="搜索主体"
            placeholder="搜索主体"
            value={query}
            disabled={selectionLocked}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(1);
            }}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label="只看收藏主体"
            aria-pressed={favorite}
            disabled={selectionLocked}
            onClick={() => {
              setFavorite((value) => !value);
              setPage(1);
            }}
          >
            <Heart fill={favorite ? "currentColor" : "none"} />
          </Button>
        </div>
        <div className="canvas-subject-import-grid">
          {listing.page?.items.map((subject) => (
            <Label key={subject.id} className="canvas-subject-import-card">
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
                  (!selected.some((item) => item.id === subject.id) &&
                    selected.length >= MAX_SUBJECTS_PER_IMPORT)
                }
                checked={selected.some((item) => item.id === subject.id)}
                onCheckedChange={(value) =>
                  setSelected((items) =>
                    value
                      ? [...items, subject]
                      : items.filter((item) => item.id !== subject.id),
                  )
                }
              />
            </Label>
          ))}
        </div>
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
        {error && <FeedbackToast message={error} />}
        <DialogFooter>
          <span className="mr-auto text-sm text-muted-foreground">
            已选择 {selected.length} 个主体
          </span>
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
          <Button variant="outline" disabled={saving} onClick={close}>
            取消
          </Button>
          <Button
            disabled={busy || !selected.length}
            onClick={() => void confirm()}
          >
            {busy ? (
              <>
                <LoaderCircle className="animate-spin" />
                {saving ? "正在保存…" : "正在导入…"}
              </>
            ) : applied ? (
              "检查保存状态"
            ) : (
              "导入"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
