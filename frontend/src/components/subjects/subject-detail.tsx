"use client";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useRef, useState } from "react";
import { toast } from "@/components/feedback/notification";
import { Dialog, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import { Button } from "@/components/ui/button";
import { ProjectMediaPreview } from "@/components/media/project-media";
import { RequestError } from "@/lib/request";
import { useRequestDialogContext } from "@/hooks/use-request-dialog-context";
import { flowError } from "@/components/generation/contracts";
import {
  deleteBibleEntry,
  restoreBibleEntry,
  confirmBibleEntry,
  listBibleVersions,
  getBibleEntry,
} from "@/api/bible";
import {
  subjectImage,
  subjectText,
  requireSubjectReceipt,
  requireSubject,
  impactProof,
  type Subject,
} from "./contracts";
import { SubjectEditor } from "./subject-editor";
function deletionImpact(error: unknown) {
  return error instanceof RequestError &&
    error.code === "impact_acknowledgment_required"
    ? impactProof(error.meta)
    : undefined;
}

function hasReferences(proof: API.ImpactProof) {
  return Boolean(
    proof.current_lines || proof.historical_lines || proof.aliases,
  );
}

export function SubjectDetail({
  subject,
  onClose,
  onChanged,
}: {
  subject: Subject;
  onClose: () => void;
  onChanged: (s: Subject) => void;
}) {
  const { current, lifetime } = useRequestDialogContext(onClose);
  const [value, setValue] = useState(subject),
    [edit, setEdit] = useState(false),
    [action, setAction] = useState<"delete" | "restore" | "confirm" | null>(
      null,
    ),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false),
    [refreshing, setRefreshing] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [stale, setStale] = useState(false),
    [proof, setProof] = useState<API.ImpactProof>(),
    [history, setHistory] = useState<API.Version[] | null>(null),
    [cursor, setCursor] = useState<string | undefined>(),
    [historyPending, setHistoryPending] = useState(false);
  const op = useRef<{ key: string; body: API.ControlRequest } | null>(null),
    busy = useRef(false);
  const params = {
    pid: value.head.project_id,
    kind: value.head.kind,
    id: value.head.id,
  };
  function changed(s: Subject) {
    setValue(s);
    onChanged(s);
  }
  async function control() {
    const signal = lifetime.current;
    if (!action || busy.current || !signal || signal.aborted) return;
    busy.current = true;
    setPending(true);
    setError("");
    let t = op.current ?? {
      key: crypto.randomUUID(),
      body: {
        expected_revision: value.head.revision,
        ...(proof ? { acknowledged_impact: proof } : {}),
      },
    };
    op.current = t;
    try {
      const fn =
        action === "delete"
          ? deleteBibleEntry
          : action === "restore"
            ? restoreBibleEntry
            : confirmBibleEntry;
      const response = await fn(params, t.body, {
        signal,
        headers: { "Idempotency-Key": t.key },
      }).catch((error: unknown) => {
        signal.throwIfAborted();
        const impact = deletionImpact(error);
        if (
          action !== "delete" ||
          t.body.acknowledged_impact ||
          !impact ||
          hasReferences(impact)
        )
          throw error;
        // The confirmed deletion can proceed without a separate prompt when no references are affected.
        t = {
          key: crypto.randomUUID(),
          body: { ...t.body, acknowledged_impact: impact },
        };
        op.current = t;
        return fn(params, t.body, {
          signal,
          headers: { "Idempotency-Key": t.key },
        });
      });
      signal.throwIfAborted();
      const receipt = requireSubjectReceipt(
        response,
        value.head.kind,
        value.head.id,
      );
      if (receipt.revision !== t.body.expected_revision! + 1)
        throw new RequestError("invalid_receipt");
      const s = requireSubject(
        await getBibleEntry(params, { signal }),
        params.pid,
        params.kind,
        params.id,
      );
      signal.throwIfAborted();
      if (
        s.head.revision < receipt.revision ||
        (s.head.revision === receipt.revision &&
          (s.head.current_version_id !== receipt.version_id ||
            (action === "delete" && !s.head.deleted) ||
            (action === "restore" && s.head.deleted) ||
            (action === "confirm" &&
              s.head.confirmed_version_id !== s.current.id)))
      )
        throw new RequestError("invalid_receipt");
      if (action === "delete") toast.success("主体已删除");
      else if (action === "restore") toast.success("主体已恢复");
      changed(s);
      if (s.head.revision > receipt.revision)
        setError("操作已完成，主体随后又有更新。当前显示的是最新状态。");
      setAction(null);
      setProof(undefined);
      setUncertain(false);
      op.current = null;
    } catch (e) {
      if (signal.aborted) return;
      const impact = deletionImpact(e);
      if (impact) {
        setError(
          t.body.acknowledged_impact ? "引用已发生变化，请重新确认。" : "",
        );
        setProof(impact);
        setUncertain(false);
        op.current = null;
      } else {
        const conflict =
          e instanceof RequestError && e.code === "revision_conflict";
        setStale(conflict);
        setError(
          conflict
            ? "主体已在其他窗口更新，请刷新后重新确认操作。"
            : flowError(e),
        );
        const unknown = !(
          e instanceof RequestError &&
          e.status >= 400 &&
          e.status < 500
        );
        setUncertain(unknown);
        if (!unknown) op.current = null;
      }
    } finally {
      busy.current = false;
      if (!signal.aborted) setPending(false);
    }
  }
  async function versions(next?: string) {
    const signal = lifetime.current;
    if (historyPending || !signal || signal.aborted) return;
    setHistoryPending(true);
    setError("");
    try {
      const r = await listBibleVersions(
        { ...params, limit: 20, cursor: next },
        { signal },
      );
      signal.throwIfAborted();
      if (
        !Array.isArray(r.versions) ||
        r.versions.some(
          (v) => v.entry_id !== params.id || v.project_id !== params.pid,
        )
      )
        throw new RequestError("invalid_receipt");
      setHistory((h) => (next ? [...(h ?? []), ...r.versions!] : r.versions!));
      setCursor(r.next_cursor);
    } catch (e) {
      if (!signal.aborted) setError(flowError(e));
    } finally {
      if (!signal.aborted) setHistoryPending(false);
    }
  }
  async function refresh() {
    const signal = lifetime.current;
    if (busy.current || !signal || signal.aborted) return;
    busy.current = true;
    setRefreshing(true);
    setError("");
    try {
      const s = requireSubject(
        await getBibleEntry(params, { signal }),
        params.pid,
        params.kind,
        params.id,
      );
      signal.throwIfAborted();
      changed(s);
      if (!uncertain) {
        setStale(false);
        setAction(null);
        setProof(undefined);
        op.current = null;
      }
    } catch (e) {
      if (!signal.aborted) setError(flowError(e));
    } finally {
      busy.current = false;
      if (!signal.aborted) setRefreshing(false);
    }
  }
  const text = subjectText(value),
    image = subjectImage(value);
  function cancelAction() {
    if (pending || uncertain) return;
    setAction(null);
    setProof(undefined);
    setError("");
    setStale(false);
    op.current = null;
  }
  if (!current) return null;
  return (
    <>
      <Dialog
        open
        onOpenChange={(v) => {
          if (!v && !pending && !uncertain) {
            if (action) cancelAction();
            else onClose();
          }
        }}
      >
        <DialogContent
          className={
            action ? "subject-control" : "subject-detail sm:max-w-[680px]"
          }
          data-action={action ?? undefined}
          showCloseButton={!pending && !uncertain}
          overlayClassName={action ? "bg-cover-overlay" : undefined}
          onInteractOutside={(e) => e.preventDefault()}
        >
          {!action && (
            <>
              <DialogTitle>{text.name}</DialogTitle>
              <DialogDescription>
                版本 {value.current.number} ·{" "}
                {value.head.deleted
                  ? "已删除"
                  : value.head.confirmed_version_id === value.current.id
                    ? "已确认"
                    : "待确认"}
              </DialogDescription>
              {image && (
                <div className="subject-detail-image">
                  <ProjectMediaPreview
                    projectID={params.pid}
                    id={image}
                    large
                  />
                </div>
              )}
              <p className="break-words whitespace-pre-wrap">
                {text.description || "还没有描述。"}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={
                    pending || refreshing || uncertain || !!value.head.deleted
                  }
                  onClick={() => setEdit(true)}
                >
                  编辑主体
                </Button>
                <Button
                  variant="outline"
                  disabled={pending || refreshing || uncertain}
                  onClick={() => {
                    setError("");
                    setAction(value.head.deleted ? "restore" : "delete");
                  }}
                >
                  {" "}
                  {value.head.deleted ? "恢复主体" : "删除主体"}
                </Button>
                {!value.head.deleted &&
                  value.head.confirmed_version_id !== value.current.id && (
                    <Button
                      variant="outline"
                      disabled={pending || refreshing || uncertain}
                      onClick={() => setAction("confirm")}
                    >
                      确认当前版本
                    </Button>
                  )}
                <Button
                  variant="ghost"
                  disabled={historyPending}
                  onClick={() => void versions()}
                >
                  {historyPending ? "正在读取…" : "版本历史"}
                </Button>
                <Button
                  variant="ghost"
                  disabled={pending || refreshing}
                  onClick={() => void refresh()}
                >
                  刷新
                </Button>
              </div>
              {error && <FeedbackToast message={error} />}
            </>
          )}
          {action && (
            <>
              <DialogTitle>
                <span className="subject-control-copy">
                  {action === "delete"
                    ? `删除“${text.name}”？`
                    : action === "restore"
                      ? `恢复“${text.name}”？`
                      : "确认当前主体版本？"}
                </span>
              </DialogTitle>
              <DialogDescription>
                <span className="subject-control-copy">
                  {action === "delete"
                    ? proof && hasReferences(proof)
                      ? "此主体仍被引用。删除后，新创作需重新选择主体。"
                      : "删除后可在「已删除」中恢复。"
                    : action === "restore"
                      ? "恢复后可继续编辑和引用，历史版本与确认记录保留。"
                      : "将当前内容设为可引用的确认版本。"}
                </span>
              </DialogDescription>
              {(action !== "delete" || error || uncertain) && (
                <div className="subject-control-body" aria-live="polite">
                  {error && <FeedbackToast message={error} />}
                  {error && !uncertain && (
                    <Button
                      variant="link"
                      disabled={pending || refreshing}
                      onClick={() => void refresh()}
                    >
                      刷新主体后重试
                    </Button>
                  )}
                  {uncertain && (
                    <p>尚未确认操作结果。重试会核对同一请求，不会重复执行。</p>
                  )}
                </div>
              )}
              <div className="subject-control-actions">
                <Button
                  variant="outline"
                  disabled={pending || uncertain}
                  onClick={cancelAction}
                >
                  取消
                </Button>
                <Button
                  variant={action === "delete" ? "destructive" : "default"}
                  disabled={pending || refreshing || stale}
                  onClick={() => void control()}
                >
                  {pending
                    ? "正在处理…"
                    : uncertain
                      ? "重试原操作"
                      : action === "delete"
                        ? "删除"
                        : action === "restore"
                          ? "恢复主体"
                          : "确认"}
                </Button>
              </div>
            </>
          )}
          {!action && history && (
            <section className="subject-history">
              <h3>版本历史</h3>
              {history.map((v) => (
                <article key={v.id}>
                  <strong>
                    版本 {v.number} · {v[v.kind!]?.name}
                  </strong>
                  <small>
                    {v.created_at
                      ? new Date(v.created_at).toLocaleString("zh-CN")
                      : ""}
                  </small>
                  <p>{v[v.kind!]?.description || "无描述"}</p>
                </article>
              ))}
              {cursor && (
                <Button
                  variant="ghost"
                  disabled={historyPending}
                  onClick={() => void versions(cursor)}
                >
                  更多版本
                </Button>
              )}
            </section>
          )}
        </DialogContent>
      </Dialog>
      {edit && (
        <SubjectEditor
          projectID={params.pid}
          kind={params.kind}
          initial={value}
          onClose={() => setEdit(false)}
          onSaved={(s) => {
            changed(s);
            setEdit(false);
          }}
        />
      )}
    </>
  );
}
