"use client";

import { useEffect, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { billingSections } from "@/components/billing/billing-sections";
import { useRefreshCreditWallet } from "@/components/billing/use-credit-wallet";
import { planningModelAvailable } from "@/components/conversations/conversation-state";
import { useRefreshDefinitions } from "@/components/projects/use-refresh-definitions";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { ChevronRight } from "lucide-react";
import { Field, FieldTitle } from "@/components/ui/field";
import { ModelPicker } from "@/components/generation/model-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Typeset } from "@/components/ui/typeset";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import { captureRequestContext, RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import { assetNameKey } from "./script-assets";
import { useAnalysisDialogFocus } from "./use-analysis-dialog-focus";
import {
  analyzeBook,
  assetFailure,
  bookRetries,
  bookArchiveRuns,
  inspectBookTasks,
  type BookTask,
  type EpisodeResult,
  type ReviewCard,
} from "./book-assets";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owner: string;
  pid: string;
  canvas?: string;
  version?: string;
  episodes: API.Episode[];
  digest?: string;
  onScript: () => void;
};

function fundsDenied(row: { failureCode?: string }) {
  return row.failureCode === "insufficient_funds";
}

function FundsNotice() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Typeset role="alert" className="text-destructive">
        {assetFailure("insufficient_funds")}
      </Typeset>
      <Button asChild variant="link" size="sm">
        <a
          href={billingSections.overview.href}
          target="_blank"
          rel="noreferrer"
        >
          查看积分
        </a>
      </Button>
    </div>
  );
}

function SessionLink({
  pid,
  row,
}: {
  pid: string;
  row: { no: number; sid?: string; canvas?: string };
}) {
  if (!row.sid || !row.canvas) return null;
  return (
    <Button asChild variant="link" size="sm">
      <a
        aria-label={"查看第 " + row.no + " 集会话"}
        target="_blank"
        rel="noreferrer"
        href={
          "/short-drama/" +
          pid +
          "?" +
          new URLSearchParams({
            tab: "assets",
            session: row.sid,
            canvas: row.canvas,
          })
        }
      >
        查看会话
      </a>
    </Button>
  );
}

const reviewHints: Record<ReviewCard["reason"], string> = {
  设备归属: "请区分物主、操作人和接听人。使用或接听不一定代表拥有设备。",
  道具归属: "请对照原文核对物主。拿取、穿戴或使用道具不一定代表拥有。",
  核对出场:
    "对照场次和台词，区分出镜、发声与仅被提及。来电显示不能单独证明出场。",
  核对场景: "对照本集场头，确认地点和场景名称是否一致。",
  缺少依据: "卡片缺少可在本集定位的原文依据。请在会话中核对道具名称和出处。",
  名称不符: "卡片名称与原任务不一致。请在会话中核对最新名称。",
  版本有变: "无法确认卡片与正式资产的版本一致。请查看当前资产版本。",
  同名资产: "有多个匹配的资产。请核对具体对象，避免引用错人或错物。",
  核对卡片: "已有原文片段，请核对卡片名称、描述与实际出场的物件是否相符。",
};

function ReviewCards({ no, cards }: { no: number; cards?: ReviewCard[] }) {
  if (!cards?.length) return null;
  return (
    <ul
      aria-label={"第 " + no + " 集待核对卡片"}
      className="grid min-w-0 gap-0.5"
    >
      {cards.map(({ node, title, reason }) => (
        <li key={node} className="min-w-0">
          <Collapsible className="grid min-w-0">
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-auto min-h-8 min-w-0 justify-start gap-1.5 px-1 text-left whitespace-normal aria-expanded:[&>svg]:rotate-90"
              >
                <ChevronRight aria-hidden data-icon="inline-start" />
                <span className="min-w-0 flex-1 font-normal wrap-anywhere">
                  {title}
                </span>
                <Typeset as="span" variant="caption" className="shrink-0">
                  {reason}
                </Typeset>
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <Typeset variant="muted" className="pb-2 pl-6">
                {reviewHints[reason]}
              </Typeset>
            </CollapsibleContent>
          </Collapsible>
        </li>
      ))}
    </ul>
  );
}

export function BookReviewList({
  pid,
  rows,
  byTitle = false,
}: {
  pid: string;
  rows: EpisodeResult[];
  byTitle?: boolean;
}) {
  const issues = rows
    .filter((row) => row.review.length || row.error)
    .sort((a, b) => Number(Boolean(b.error)) - Number(Boolean(a.error)));
  if (!issues.length) return null;
  const toCheck = issues.filter((row) => row.review.length);
  return (
    <section aria-label="核对清单" className="grid min-w-0 gap-2 text-sm">
      {!byTitle && toCheck.length > 0 && (
        <Typeset variant="muted" className="tabular-nums">
          待核对 {toCheck.reduce((total, row) => total + row.review.length, 0)}{" "}
          张卡 · 涉及 {toCheck.length} 集
        </Typeset>
      )}
      <div className="grid min-w-0 gap-3">
        {issues.map((row) => (
          <div key={row.no} className="grid min-w-0 gap-1 wrap-anywhere">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <Typeset as="span" variant="label" className="tabular-nums">
                第 {row.no} 集
                {fundsDenied(row)
                  ? " · 积分不足"
                  : !row.error
                    ? " · " +
                      row.review.length +
                      (byTitle ? " 张匹配" : " 张待核对")
                    : row.cards
                      ? " · 已写卡，关联待核对"
                      : row.retryRun
                        ? " · 任务失败"
                        : " · 未完成"}
              </Typeset>
              <SessionLink pid={pid} row={row} />
            </div>
            {row.linked > 0 && (
              <Typeset variant="caption">
                {row.cards} 张卡 · {row.linked} 条引用
                {row.supplemental ? `（原文补充 ${row.supplemental} 条）` : ""}
              </Typeset>
            )}
            {row.error && !fundsDenied(row) && (
              <Typeset className="text-destructive">{row.error}</Typeset>
            )}
            <ReviewCards no={row.no} cards={row.review} />
          </div>
        ))}
      </div>
    </section>
  );
}

function reviewSearchKey(text: string) {
  return assetNameKey(text).replaceAll("’", "'");
}

function useTaskFilter<T extends { no: number; review?: ReviewCard[] }>(
  rows: T[],
) {
  const [filter, setFilter] = useState("");
  const query = reviewSearchKey(filter);
  const episode = /^(?:第\s*)?(\d+)\s*集?$/u.exec(query)?.[1];
  // Keep the original receipts and the totals intact while narrowing card names.
  const visible = !query
    ? rows
    : rows.flatMap((row) => {
        if (episode) return row.no === Number(episode) ? [row] : [];
        const review = row.review?.filter(
          ({ title, reason }) =>
            reviewSearchKey(title).includes(query) || reason.includes(query),
        );
        return review?.length ? [{ ...row, review }] : [];
      });
  const search = (rows.length > 1 || !!filter) && (
    <>
      <Input
        type="search"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        aria-label="筛选分集或待核对卡片"
        placeholder="搜索集号、卡名或核对原因"
      />
      {query && (!visible.length || !episode) && (
        <Typeset role="status" variant="caption" className="tabular-nums">
          {!visible.length
            ? "未找到匹配的分集或卡片。"
            : `匹配 ${visible.length} 集 · ${visible.reduce((n, row) => n + (row.review?.length ?? 0), 0)} 张卡`}
        </Typeset>
      )}
    </>
  );
  return { visible, search, byTitle: !!query && !episode };
}

export function TaskHistory({
  pid,
  tasks,
}: {
  pid: string;
  tasks: BookTask[];
}) {
  const { visible, search, byTitle } = useTaskFilter(tasks);
  if (!tasks.length)
    return (
      <Typeset role="status" variant="muted">
        尚未找到这版剧本的全剧拆解任务。
      </Typeset>
    );
  const written = tasks.filter((t) => t.cards > 0);
  const unverified = written.filter(
    (t) => t.currentReferences === undefined,
  ).length;
  const retryable = tasks.filter((t) => t.retryRun).length;
  const pending = written.reduce((n, t) => n + (t.review?.length ?? 0), 0);
  const unread = written.filter((t) => t.review === undefined).length;
  return (
    <Collapsible className="grid min-w-0 gap-2">
      <Typeset variant="muted" role="status" className="tabular-nums">
        {written.length} 集已写卡，共 {written.reduce((n, t) => n + t.cards, 0)}{" "}
        张。
        {written.filter((t) => (t.currentReferences ?? 0) > 0).length}{" "}
        集已有引用，共{" "}
        {written.reduce((n, t) => n + (t.currentReferences ?? 0), 0)}{" "}
        次（含手动添加）。
        {unread ? unread + " 集卡片未核实。" : ""}
      </Typeset>
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-auto justify-between text-left whitespace-normal aria-expanded:[&>svg]:rotate-90"
        >
          <Typeset as="span" className="tabular-nums">
            任务明细 · {tasks.length} 集
            {retryable ? " · " + retryable + " 集失败" : ""}
            {unverified ? " · " + unverified + " 集引用未核实" : ""}
            {pending ? " · " + pending + " 张待核对" : ""}
          </Typeset>
          <ChevronRight aria-hidden data-icon="inline-end" />
        </Button>
      </CollapsibleTrigger>
      {tasks.some(fundsDenied) && <FundsNotice />}
      <CollapsibleContent className="grid min-w-0 gap-2">
        {search}
        <ol className="grid max-h-[min(42dvh,24rem)] min-w-0 gap-3 overflow-y-auto tabular-nums">
          {visible.map((t) => (
            <li
              key={t.no}
              aria-label={`第 ${t.no} 集任务`}
              className="grid min-w-0 gap-1"
            >
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <Typeset as="span" variant="label" className="wrap-anywhere">
                  第 {t.no} 集 · {fundsDenied(t) ? "积分不足" : t.status}
                  {t.cards && !t.review ? " · 卡片未核实" : ""}
                  {t.review?.length
                    ? " · " +
                      t.review.length +
                      (byTitle ? " 张匹配" : " 张待核对")
                    : ""}
                </Typeset>
                <SessionLink pid={pid} row={t} />
              </div>
              {t.cards > 0 && (
                <Typeset variant="caption">
                  {t.cards} 张卡 ·{" "}
                  {t.currentReferences === undefined
                    ? "引用未核实"
                    : t.currentReferences + " 条引用"}
                </Typeset>
              )}
              <ReviewCards no={t.no} cards={t.review} />
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function BookProgress({
  pid,
  rows,
  prior,
  total,
}: {
  pid: string;
  rows: EpisodeResult[];
  prior: number;
  total: number;
}) {
  const linked = rows.filter((row) => row.linked);
  const { visible, search, byTitle } = useTaskFilter(rows);
  const resolved = visible.filter(
    (row) => row.linked && !row.review.length && !row.error,
  );
  const failures = rows.filter((row) => row.error).length;
  const review = rows.reduce((sum, row) => sum + row.review.length, 0);
  const supplemental = rows.reduce(
    (sum, row) => sum + (row.supplemental ?? 0),
    0,
  );
  const progress = `本次已关联 ${linked.length} / ${total} 集`;
  const summary = [
    failures && `${failures} 集未完成`,
    review && `${review} 张待核对`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Collapsible className="grid min-w-0 gap-2">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-2">
        <Typeset role="status" variant="muted" className="tabular-nums">
          {progress}
        </Typeset>
        {(rows.length > 0 || prior > 0) && (
          <CollapsibleTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="aria-expanded:[&>svg]:rotate-90"
            >
              {summary || "解析详情"}
              <ChevronRight aria-hidden data-icon="inline-end" />
            </Button>
          </CollapsibleTrigger>
        )}
      </div>
      <Progress
        value={(100 * linked.length) / total}
        aria-label="已关联分集"
        aria-valuetext={progress}
      />
      {rows.some(fundsDenied) && <FundsNotice />}
      <CollapsibleContent className="grid min-w-0 gap-2 pt-2">
        <Typeset variant="caption" className="tabular-nums">
          {prior > 0 && `继续前已有 ${prior} 集包含引用。`}
          已核验 {rows.reduce((s, r) => s + r.cards, 0)} 张卡 · 新建{" "}
          {rows.reduce((s, r) => s + r.created, 0)} 项资产 · 分集引用{" "}
          {rows.reduce((s, r) => s + r.linked, 0)} 次
          {supplemental > 0 && `（原文补充 ${supplemental} 次）`}
        </Typeset>
        {search}
        <div className="grid max-h-[min(42dvh,24rem)] min-w-0 gap-3 overflow-y-auto">
          <BookReviewList pid={pid} rows={visible} byTitle={byTitle} />
          {resolved.length > 0 && (
            <ol aria-label="已关联分集" className="grid gap-1 tabular-nums">
              {resolved.map((row) => (
                <li
                  key={row.no}
                  className="flex flex-wrap items-center justify-between gap-1"
                >
                  <Typeset as="span">
                    第 {row.no} 集 · {row.cards} 张卡 · {row.linked} 条引用
                    {row.supplemental
                      ? `（原文补充 ${row.supplemental} 条）`
                      : ""}
                  </Typeset>
                  <SessionLink pid={pid} row={row} />
                </li>
              ))}
            </ol>
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function BookAssetsDialog({
  open,
  onOpenChange,
  owner,
  pid,
  canvas,
  version,
  episodes,
  digest,
  onScript,
}: Props) {
  const dialogFocus = useAnalysisDialogFocus();
  const { mutate } = useSWRConfig();
  const refresh = useRefreshDefinitions(owner, pid);
  const refreshWallet = useRefreshCreditWallet();
  const models = useSWR(
    open && version && episodes.length && digest
      ? [owner, pid, "book-planners"]
      : null,
    async () =>
      (
        await readProjectModelCatalog({
          project_id: pid,
          capability: "text.generate",
          mode: "text_to_text",
          limit: 200,
        })
      ).filter(planningModelAvailable),
  );
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState("");
  const [history, setHistory] = useState<BookTask[]>();
  const [prior, setPrior] = useState(0);
  const [rows, setRows] = useState<EpisodeResult[]>([]);
  const [warning, setWarning] = useState("");
  const [choice, setChoice] = useState("");
  const total = episodes.length;
  const complete = total > 0 && rows.filter((r) => r.linked).length === total;
  const running = busy && !checking;
  const failures = rows.filter((r) => r.error).length;
  const model = models.data?.find((m) => m.key === choice);
  const needsScript = !version || !total;
  const archiveRuns = bookArchiveRuns(history, total);
  const ready =
    canvas &&
    digest &&
    version &&
    (archiveRuns || (model?.key && !models.error));
  const allowedRetries = bookRetries(rows, history);
  async function inspect() {
    if (!canvas || !version || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = captureRequestContext(controller.signal);
    setBusy(true);
    setWarning("");
    setChecking("正在读取已有会话…");
    setHistory(undefined);
    try {
      const latest = await inspectBookTasks(
        { owner, pid, canvas, version, episodes, signal },
        (done, count) =>
          setChecking("正在核对 " + done + " / " + count + " 集任务"),
      );
      signal.throwIfAborted();
      setHistory(latest);
    } catch (cause) {
      if (!signal.aborted)
        setWarning(
          cause instanceof RequestError
            ? readErrorMessage(cause)
            : "暂时无法核对已有任务，请稍后重试。",
        );
    } finally {
      task.current = null;
      setChecking("");
      setBusy(false);
    }
  }
  async function start() {
    if (
      !ready ||
      !canvas ||
      !version ||
      !digest ||
      (!model?.key && !archiveRuns) ||
      task.current
    )
      return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = captureRequestContext(controller.signal);
    setBusy(true);
    setWarning("");
    try {
      if (history)
        setPrior(history.filter((t) => (t.currentReferences ?? 0) > 0).length);
      setHistory(undefined);
      await analyzeBook(
        {
          owner,
          pid,
          canvas,
          version,
          episodes,
          digest,
          model: model?.key ?? "",
          ...(archiveRuns ? { archiveRuns } : {}),
          signal,
        },
        rows,
        setRows,
        allowedRetries,
      );
    } catch (cause) {
      setWarning(
        signal.aborted
          ? "已暂停。已提交的任务仍会计费，继续前请先核对已有任务。"
          : cause instanceof RequestError
            ? readErrorMessage(cause)
            : cause instanceof Error
              ? cause.message
              : "读取失败，请稍后再试。",
      );
    } finally {
      task.current = null;
      setBusy(false);
      refresh();
      refreshWallet();
      void mutate(
        (key) =>
          Array.isArray(key) &&
          key[0] === owner &&
          key[1] === pid &&
          (key[2] === "drama-canvases" ||
            key[3] === "episode-production" ||
            key[3] === "batch-episodes"),
      );
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent
        {...dialogFocus}
        className="flex min-w-0 flex-col overflow-hidden sm:max-w-md"
        showCloseButton={!busy}
      >
        <DialogHeader className="shrink-0 pr-6">
          <DialogTitle>
            {checking
              ? "核对已有任务"
              : running
                ? "正在解析剧本"
                : complete
                  ? "解析完成"
                  : archiveRuns
                    ? "核对拆解结果"
                    : "全剧资产拆解"}
          </DialogTitle>
          <DialogDescription
            className={running || checking || complete ? "sr-only" : undefined}
          >
            {needsScript
              ? "请先采用剧本并确认分集。"
              : archiveRuns
                ? "用已有卡片补充入库和分集引用，不调用模型。"
                : `${total} 集 · 角色、场景和道具自动入库并关联分集`}
          </DialogDescription>
        </DialogHeader>
        {!needsScript && (
          <div className="grid min-h-0 min-w-0 gap-3 overflow-y-auto overscroll-contain">
            {checking ? (
              <Typeset role="status" variant="muted" className="tabular-nums">
                {checking}
              </Typeset>
            ) : (
              <>
                {!history && (running || rows.length > 0) && (
                  <BookProgress
                    pid={pid}
                    rows={rows}
                    prior={prior}
                    total={total}
                  />
                )}
                {history && <TaskHistory pid={pid} tasks={history} />}
                {!busy &&
                  !complete &&
                  !archiveRuns &&
                  (!digest || !canvas ? (
                    <Typeset role="alert">
                      请检查项目画布和「提取本场制作资产」技能是否可用。
                    </Typeset>
                  ) : (
                    <>
                      <Field orientation="horizontal" className="min-w-0">
                        <FieldTitle className="shrink-0">解析模型</FieldTitle>
                        <ModelPicker
                          label="解析模型"
                          compact
                          compactRows
                          mode="text_to_text"
                          models={models.data ?? []}
                          value={model?.current_version?.id}
                          describe={(item) => item.provider_name ?? ""}
                          disabled={!!models.error || !models.data?.length}
                          unavailableLabel={
                            models.isLoading ? "正在读取模型…" : "暂无可用模型"
                          }
                          triggerClassName="min-w-0 max-w-full shrink"
                          onSelect={(item) => setChoice(item.key ?? "")}
                        />
                      </Field>
                      {(models.error ||
                        (!models.isLoading && !models.data?.length)) && (
                        <Button
                          variant="outline"
                          onClick={() => void models.mutate()}
                        >
                          重新读取模型
                        </Button>
                      )}
                      <Typeset variant="caption">
                        {failures > 0 || allowedRetries.size > 0
                          ? `已写卡的分集沿用原结果。${allowedRetries.size ? `将重试失败的 ${allowedRetries.size} 集。` : ""}重试和新解析按实际用量计费。`
                          : "按模型实际用量计费，不生成图片或视频。"}
                      </Typeset>
                    </>
                  ))}
              </>
            )}
            {warning && <Typeset role="alert">{warning}</Typeset>}
          </div>
        )}
        <DialogFooter className="shrink-0 max-sm:flex-row max-sm:flex-wrap max-sm:items-center max-sm:justify-end">
          {busy ? (
            <>
              {running && (
                <Typeset variant="caption" className="mr-auto self-center">
                  解析期间请保持页面打开
                </Typeset>
              )}
              <Button
                key="stop"
                variant="outline"
                onClick={() => task.current?.abort()}
              >
                {checking ? "停止核对" : "暂停派发"}
              </Button>
            </>
          ) : needsScript ? (
            <Button
              onClick={() => {
                onOpenChange(false);
                onScript();
              }}
            >
              前往剧本
            </Button>
          ) : complete || archiveRuns ? (
            <>
              {archiveRuns && !complete && (
                <Button
                  variant="outline"
                  disabled={!ready}
                  onClick={() => void start()}
                >
                  补充入库与关联
                </Button>
              )}
              <Button onClick={() => onOpenChange(false)}>完成</Button>
            </>
          ) : (
            <>
              {canvas && digest && (
                <Button variant="ghost" onClick={() => void inspect()}>
                  核对已有任务
                </Button>
              )}
              <Button
                key="submit"
                disabled={!ready}
                onClick={() => void start()}
              >
                {allowedRetries.size
                  ? "重试失败并继续入库"
                  : rows.length || history?.length
                    ? "继续解析并入库"
                    : "解析并入库"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
