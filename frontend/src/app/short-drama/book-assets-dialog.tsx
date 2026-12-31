"use client";

import { useEffect, useId, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { planningModelAvailable } from "@/components/conversations/conversation-state";
import { useRefreshDefinitions } from "@/components/projects/use-refresh-definitions";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { Typeset } from "@/components/ui/typeset";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import { captureRequestContext, RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import {
  analyzeBook,
  bookRetries,
  inspectBookTasks,
  type BookTask,
  groupSize,
  batchWidth,
  type EpisodeResult,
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

function SessionLink({
  pid,
  row,
}: {
  pid: string;
  row: { no: number; sid?: string; canvas?: string };
}) {
  if (!row.sid || !row.canvas) return null;
  return (
    <a
      className="underline underline-offset-2"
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
  );
}

export function BookReviewList({
  pid,
  rows,
}: {
  pid: string;
  rows: EpisodeResult[];
}) {
  const issues = rows
    .filter((row) => row.review.length || row.error)
    .sort((a, b) => Number(Boolean(b.error)) - Number(Boolean(a.error)));
  if (!issues.length) return null;
  const toCheck = issues.filter((row) => row.review.length);
  return (
    <section aria-label="核对清单" className="grid min-w-0 gap-2 text-sm">
      {toCheck.length > 0 && (
        <Typeset variant="muted" className="tabular-nums">
          待核对 {toCheck.reduce((total, row) => total + row.review.length, 0)}{" "}
          张卡 · 涉及 {toCheck.length} 集
        </Typeset>
      )}
      <div className="grid max-h-48 min-w-0 gap-3 overflow-y-auto pr-1">
        {issues.map((row) => (
          <div key={row.no} className="grid min-w-0 gap-1 wrap-anywhere">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <span className="font-medium tabular-nums">
                第 {row.no} 集
                {!row.error
                  ? " · " + row.review.length + " 张待核对"
                  : row.cards
                    ? " · 已写卡，关联待核对"
                    : row.retryRun
                      ? " · 任务失败"
                      : " · 未完成"}
              </span>
              <SessionLink pid={pid} row={row} />
            </div>
            {row.error && (
              <Typeset className="text-destructive">{row.error}</Typeset>
            )}
            {row.review.length > 0 && (
              <ul
                aria-label={"第 " + row.no + " 集待核对卡片"}
                className="list-disc space-y-0.5 pl-5 text-muted-foreground"
              >
                {row.review.map((name, i) => (
                  <li key={i}>{name}</li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function TaskHistory({
  pid,
  tasks,
}: {
  pid: string;
  tasks: BookTask[];
}) {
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
  return (
    <Collapsible className="grid min-w-0 gap-2 rounded-lg bg-muted/50 p-3">
      <Typeset role="status" className="font-medium tabular-nums">
        找到 {tasks.length} 集任务 · 已写卡 {written.length} 集
        {retryable ? " · 失败 " + retryable + " 集" : ""}
      </Typeset>
      <Typeset variant="caption">
        其中 {written.filter((t) => (t.currentReferences ?? 0) > 0).length}{" "}
        集已有引用，共{" "}
        {written.reduce((n, t) => n + (t.currentReferences ?? 0), 0)}{" "}
        次，包含手动添加的内容。
        {unverified ? "另有 " + unverified + " 集的引用未核实。" : ""}
        已写卡 {written.reduce((n, t) => n + t.cards, 0)}{" "}
        张。此次只读取回执，未发起生成。
      </Typeset>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="justify-self-start">
          查看任务明细
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="grid max-h-44 gap-2 overflow-y-auto pr-1 text-sm tabular-nums">
          {tasks.map((t) => (
            <li
              key={t.no}
              className="flex flex-wrap items-center justify-between gap-1"
            >
              <span className="wrap-anywhere">
                第 {t.no} 集 · {t.status}
                {t.cards
                  ? " · " +
                    t.cards +
                    " 张卡 · " +
                    (t.currentReferences === undefined
                      ? "引用未核实"
                      : t.currentReferences + " 条引用")
                  : ""}
              </span>
              <SessionLink pid={pid} row={t} />
            </li>
          ))}
        </ol>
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
  const { mutate } = useSWRConfig();
  const refresh = useRefreshDefinitions(owner, pid);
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
  const select = useId();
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
  const done = rows.filter((r) => r.linked).length;
  const failures = rows.filter((r) => r.error).length;
  const model = models.data?.find((m) => m.key === choice);
  const needsScript = !version || !total;
  const ready = canvas && digest && version && model?.key && !models.error;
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
    if (!ready || !canvas || !version || !digest || !model?.key || task.current)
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
          model: model.key,
          signal,
        },
        rows,
        setRows,
        allowedRetries,
      );
    } catch (cause) {
      setWarning(
        signal.aborted
          ? "已暂停派发。已受理的请求仍会结算，继续时先核对回执。"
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
        className="max-h-[90dvh] gap-5 overflow-y-auto sm:max-w-lg"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>全剧资产拆解</DialogTitle>
          <DialogDescription>
            {needsScript
              ? "先采用剧本并确认分集，再按原文拆解角色、场景和道具。"
              : "按已确认的 " +
                total +
                " 集提取角色、场景和道具，自动入库并关联分集。新设定引用原文，角色造型标明适用集数。模型建议保留在画布。已有设定保持不变，依据不足或冲突的卡片留待核对。"}
          </DialogDescription>
        </DialogHeader>
        {!needsScript &&
          (!digest || !canvas ? (
            <Typeset role="alert">
              请检查项目画布和「提取本场制作资产」技能是否可用。
            </Typeset>
          ) : (
            <div className="grid min-w-0 gap-3">
              <Label htmlFor={select}>解析模型</Label>
              <NativeSelect
                id={select}
                className="w-full min-w-0"
                disabled={busy || !models.data?.length}
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
              >
                <NativeSelectOption value="">
                  {models.isLoading ? "正在读取项目模型…" : "选择解析模型"}
                </NativeSelectOption>
                {models.data?.map((m) => (
                  <NativeSelectOption key={m.key} value={m.key}>
                    {m.provider_name} · {m.display_name}（{m.key}）
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              {models.error || (!models.isLoading && !models.data?.length) ? (
                <Button variant="outline" onClick={() => void models.mutate()}>
                  暂无可用模型，重新读取
                </Button>
              ) : null}
              <Typeset variant="muted">
                每集一次 Agent 任务，最多同时处理{" "}
                {Math.min(batchWidth, Math.ceil(total / groupSize))} 集。每{" "}
                {groupSize}{" "}
                集共用一张项目画布，首组使用主画布。按模型实际用量计费，不生成图片或视频。
              </Typeset>
              {checking && (
                <Typeset role="status" className="tabular-nums">
                  {checking}
                </Typeset>
              )}
              {history && <TaskHistory pid={pid} tasks={history} />}
              {((busy && !checking) || rows.length > 0) && (
                <div className="grid gap-2 rounded-lg bg-muted/50 p-3">
                  <Typeset role="status" className="font-medium tabular-nums">
                    {busy && !checking
                      ? prior
                        ? "本次已核验并关联 "
                        : "正在解析 · 已关联 "
                      : "已关联 "}
                    {done} / {total} 集
                    {failures > 0 ? " · " + failures + " 集未完成" : ""}
                  </Typeset>
                  {prior > 0 && done < total && (
                    <Typeset variant="caption">
                      续跑前已有 {prior}{" "}
                      集包含引用。当前进度按本次重新核验的回执统计。
                    </Typeset>
                  )}
                  <Progress
                    value={(100 * done) / total}
                    aria-label="已关联分集"
                  />
                  <Typeset variant="caption">
                    已核验 {rows.reduce((s, r) => s + r.cards, 0)} 张卡 ·
                    本页新建 {rows.reduce((s, r) => s + r.created, 0)} 条 ·
                    分集引用 {rows.reduce((s, r) => s + r.linked, 0)} 次
                    （含原文补充{" "}
                    {rows.reduce((s, r) => s + (r.supplemental ?? 0), 0)} 次）
                  </Typeset>
                  {busy && !checking && (
                    <Typeset variant="caption">
                      请保持页面打开。暂停后可继续核对已提交任务。
                    </Typeset>
                  )}
                </div>
              )}
              {(failures > 0 || allowedRetries.size > 0) && !busy && (
                <Typeset variant="muted">
                  继续时复用已写卡的回执。
                  {allowedRetries.size > 0 &&
                    `将重试已确认失败的 ${allowedRetries.size} 集。`}
                  重试及尚未解析的分集按实际用量计费。
                </Typeset>
              )}
              <BookReviewList pid={pid} rows={rows} />
              {done > 0 && (
                <Collapsible className="min-w-0 text-sm">
                  <CollapsibleTrigger asChild>
                    <Button variant="ghost" size="sm">
                      查看已关联分集（{done}）
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    <ol className="mt-2 grid max-h-40 gap-2 overflow-y-auto pr-1 tabular-nums">
                      {rows
                        .filter((r) => r.linked)
                        .map((r) => (
                          <li
                            className="flex flex-wrap items-center justify-between gap-1"
                            key={r.no}
                          >
                            <span>
                              第 {r.no} 集 · {r.cards} 张卡 · {r.linked} 条引用
                              {r.supplemental
                                ? "（原文补充 " + r.supplemental + " 条）"
                                : ""}
                            </span>
                            <SessionLink pid={pid} row={r} />
                          </li>
                        ))}
                    </ol>
                  </CollapsibleContent>
                </Collapsible>
              )}
              {warning && <Typeset role="alert">{warning}</Typeset>}
            </div>
          ))}
        <DialogFooter>
          {busy ? (
            <Button variant="outline" onClick={() => task.current?.abort()}>
              {checking ? "停止核对" : "暂停派发"}
            </Button>
          ) : needsScript ? (
            <Button
              onClick={() => {
                onOpenChange(false);
                onScript();
              }}
            >
              前往剧本
            </Button>
          ) : done === total ? (
            <Button onClick={() => onOpenChange(false)}>完成</Button>
          ) : (
            <>
              {canvas && digest && (
                <Button variant="outline" onClick={() => void inspect()}>
                  核对已有任务
                </Button>
              )}
              <Button disabled={!ready} onClick={() => void start()}>
                {allowedRetries.size
                  ? "重试失败并继续入库"
                  : rows.length || history?.length
                    ? "继续解析并入库"
                    : "确认解析并自动入库"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
