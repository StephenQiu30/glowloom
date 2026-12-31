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
  const [rows, setRows] = useState<EpisodeResult[]>([]);
  const [warning, setWarning] = useState("");
  const [choice, setChoice] = useState("");
  const total = episodes.length;
  const done = rows.filter((r) => r.linked).length;
  const failures = rows.filter((r) => r.error).length;
  const reviews = rows.filter((r) => r.review.length || r.error);
  const model = models.data?.find((m) => m.key === choice);
  const needsScript = !version || !total;
  const ready = canvas && digest && version && model?.key && !models.error;
  async function start() {
    if (!ready || !canvas || !version || !digest || !model?.key || task.current)
      return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = captureRequestContext(controller.signal);
    setBusy(true);
    setWarning("");
    try {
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
        !!failures,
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
                " 集逐集读取原文，核对后自动建立项目设定和分集引用。根据发言人、场头和明确归属的道具补充引用已确认资产。有歧义的留待核对。"}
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
              {(busy || rows.length > 0) && (
                <div className="grid gap-2 rounded-lg bg-muted/50 p-3">
                  <Typeset role="status" className="font-medium tabular-nums">
                    {busy ? "正在解析 · " : ""}已关联 {done} / {total} 集
                    {failures > 0 ? " · " + failures + " 集未完成" : ""}
                  </Typeset>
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
                  {busy && (
                    <Typeset variant="caption">
                      请保持页面打开。暂停后可继续核对已提交任务。
                    </Typeset>
                  )}
                </div>
              )}
              {failures > 0 && !busy && (
                <Typeset variant="muted">
                  继续时会先核对已有回执。重新请求模型会产生费用，已关联的分集不会重新生成。
                </Typeset>
              )}
              {reviews.length > 0 && (
                <div className="grid max-h-44 gap-2 overflow-y-auto text-sm">
                  {reviews.map((r) => (
                    <div key={r.no} className="wrap-anywhere">
                      第 {r.no} 集 · {r.error ?? "待核对"} {r.review.join("、")}{" "}
                      {r.sid && (
                        <a
                          className="underline"
                          target="_blank"
                          rel="noreferrer"
                          href={
                            "/short-drama/" +
                            pid +
                            "?" +
                            new URLSearchParams({
                              tab: "assets",
                              session: r.sid,
                              canvas: r.canvas!,
                            })
                          }
                        >
                          查看会话
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}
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
                            {r.sid && (
                              <a
                                className="underline"
                                aria-label={"查看第 " + r.no + " 集会话"}
                                target="_blank"
                                rel="noreferrer"
                                href={
                                  "/short-drama/" +
                                  pid +
                                  "?" +
                                  new URLSearchParams({
                                    tab: "assets",
                                    session: r.sid,
                                    canvas: r.canvas!,
                                  })
                                }
                              >
                                查看会话
                              </a>
                            )}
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
              暂停派发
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
            <Button disabled={!ready} onClick={() => void start()}>
              {failures
                ? "重试失败并继续入库"
                : rows.length
                  ? "继续解析并入库"
                  : "确认解析并自动入库"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
