"use client";
import {
  createContext,
  useContext,
  useState,
  useRef,
  useEffect,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { billingSections } from "@/components/billing/billing-sections";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Typeset } from "@/components/ui/typeset";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChevronRight, X } from "lucide-react";
import { AssetDraftAction } from "@/components/conversations/asset-draft-action";
import { isProjectID } from "@/components/projects/project";
import { assetNameKey } from "./script-assets";
import {
  assetFailure,
  type ReviewCard,
  type BookTask,
  type EpisodeResult,
} from "./book-assets";

export const BookInspection = createContext<{
  host: HTMLElement | null;
  openEpisode: (no: number, excerpt?: string) => void;
  adoption?: { owner: string; pid: string; onAdopted: () => void };
} | null>(null);

function Inspection({
  children,
  trigger,
}: {
  children: ReactNode;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const target = useContext(BookInspection);
  const close = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  useEffect(() => {
    if (!target?.host || !close.current) return;
    const button = trigger.current;
    close.current.focus({ preventScroll: true });
    return () => {
      // The trigger becomes visible again when the portal leaves the stage.
      // Opening a source or switching projects must not steal focus back.
      if (restore.current && button?.isConnected)
        button.focus({ preventScroll: true });
    };
  }, [target?.host, trigger]);
  const inspection = (
    <section
      aria-label="拆解详情"
      className="mx-auto flex size-full max-w-4xl flex-col gap-3 px-4 py-3 sm:px-6"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.stopPropagation();
          close.current?.click();
        }
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
        <Typeset as="h2" variant="section">
          分集拆解明细
        </Typeset>
        <CollapsibleTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            ref={close}
            onClick={() => {
              restore.current = true;
            }}
          >
            <X aria-hidden />
            收起明细
          </Button>
        </CollapsibleTrigger>
      </div>
      {children}
    </section>
  );
  return target?.host ? (
    createPortal(inspection, target.host)
  ) : (
    <div className="grid min-w-0 gap-2">{children}</div>
  );
}

function statusText(row: { failureCode?: string }, text: string) {
  if (row.failureCode === "domain_contract_mismatch")
    return "本集返回的内容不完整或格式不符，未入库。";
  if (
    row.failureCode === "domain_dependency_unavailable" &&
    !text.startsWith("无法核实")
  )
    return "暂时无法核实原稿或保存结果，请先查看会话。";
  return text;
}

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
  const target = useContext(BookInspection);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1">
      {target && (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`查看第 ${row.no} 集原文`}
          onClick={() => target.openEpisode(row.no)}
        >
          看原文
        </Button>
      )}
      {row.sid && row.canvas && (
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
      )}
    </div>
  );
}

const reviewHints: Record<ReviewCard["reason"], string> = {
  设备归属: "请区分物主、操作人和接听人。使用或接听不一定代表拥有设备。",
  道具归属: "请对照原文核对物主。拿取、穿戴或使用道具不一定代表拥有。",
  核对出场: "对照本集的动作和台词，确认角色是出镜、发声，还是仅被提及。",
  核对类型:
    "这张道具卡与角色或场景同名。请核对原文和会话中的卡片类型，原有资产会保留。",
  核对场景: "对照本集场头，确认地点和场景名称是否一致。",
  区分物主:
    "全剧出现了不同人物的同类车辆。这张卡只写了通用名称，请核对本集原文后再选择已有设定或单独入库。",
  缺少依据: "原文还不足以确认这件道具。请核对名称和出处。",
  名称不符: "卡片名称与原任务不一致。请在会话中核对最新名称。",
  版本有变: "无法确认卡片与正式资产的版本一致。请查看当前资产版本。",
  同名资产: "有多个匹配的资产。请核对具体对象，避免引用错人或错物。",
  核对卡片: "已有原文片段，请核对卡片名称、描述与实际出场的物件是否相符。",
};

function ReviewSource({ card, no }: { card: ReviewCard; no?: number }) {
  const target = useContext(BookInspection);
  const { matches, evidence, clue } = card;
  if (!matches?.length && !evidence && !clue) return null;
  return (
    <>
      <Typeset variant="caption">
        {evidence
          ? "本集原文"
          : matches?.length
            ? `${matches.length} 段原文提到${card.reason === "区分物主" ? "同类车辆" : "同名设备"}，归属待核对`
            : "原文线索 · 仅供核对"}
      </Typeset>
      {(matches ?? [evidence ?? clue]).map((quote, index) => (
        <Typeset
          key={index}
          as="blockquote"
          className="my-1 border-l-2 pl-3 text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap"
          aria-label={evidence ? "本集原文" : "本集原文线索"}
        >
          {quote}
          {no && quote && target && (
            <Button
              variant="link"
              size="sm"
              className="ml-1 h-auto px-1 py-0"
              aria-label={`定位第 ${no} 集第 ${index + 1} 条原文`}
              onClick={() => target.openEpisode(no, quote)}
            >
              定位原句
            </Button>
          )}
        </Typeset>
      ))}
    </>
  );
}

function ReviewCards({ row }: { row: BookTask | EpisodeResult }) {
  const { no, sid, rid, canvas, review: cards } = row;
  const adoption = useContext(BookInspection)?.adoption;
  if (!cards?.length) return null;
  return (
    <ul
      aria-label={"第 " + no + " 集待核对卡片"}
      className="grid min-w-0 gap-0.5"
    >
      {cards.map((card) => {
        const { node, title, reason, kind, candidateDigest } = card;
        const siblings = cards.filter(
          (other) =>
            other.kind === kind &&
            assetNameKey(other.title) === assetNameKey(title),
        );
        return (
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
                    {siblings.length > 1 && (
                      <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                        {siblings.indexOf(card) + 1}/{siblings.length}
                      </span>
                    )}
                  </span>
                  <Typeset as="span" variant="caption" className="shrink-0">
                    {reason}
                  </Typeset>
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="pl-6">
                  <ReviewSource card={card} no={no} />
                </div>
                <Typeset variant="muted" className="pb-2 pl-6">
                  {reviewHints[reason]}
                </Typeset>
                {adoption &&
                  reason !== "核对类型" &&
                  kind &&
                  isProjectID(sid) &&
                  isProjectID(rid) &&
                  isProjectID(node) &&
                  isProjectID(canvas) && (
                    <div className="pb-2 pl-6">
                      <AssetDraftAction
                        owner={adoption.owner}
                        title={title}
                        kind={kind}
                        canvasID={canvas}
                        params={{ pid: adoption.pid, sid, rid, node }}
                        fromBook
                        review={
                          candidateDigest
                            ? {
                                digest: candidateDigest,
                                source:
                                  card.evidence ||
                                  card.clue ||
                                  card.matches?.length ? (
                                    <ReviewSource card={card} />
                                  ) : (
                                    <Typeset variant="muted">
                                      未定位到对应原句。请先返回本集核对。
                                    </Typeset>
                                  ),
                              }
                            : undefined
                        }
                        onAdopted={adoption.onAdopted}
                      />
                    </div>
                  )}
              </CollapsibleContent>
            </Collapsible>
          </li>
        );
      })}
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
          <div
            key={row.no}
            className="grid min-w-0 gap-1 border-b pb-3 wrap-anywhere last:border-0"
          >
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
                      ? " · 已解析，关联待核对"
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
              <Typeset variant="muted">{statusText(row, row.error)}</Typeset>
            )}
            <ReviewCards row={row} />
          </div>
        ))}
      </div>
    </section>
  );
}

function reviewSearchKey(text: string) {
  return assetNameKey(text).replaceAll("’", "'");
}

function useTaskFilter<T extends BookTask | EpisodeResult>(rows: T[]) {
  const [group, selectGroup] = useState("全部");
  const [filter, setFilter] = useState("");
  const groups = ["全部", "未完成", "待核对", "已核清"];
  function accepts(row: T, category: string) {
    if (category === "全部") return true;
    const linked =
      "linked" in row
        ? row.linked > 0 && !row.error
        : (row.currentReferences ?? 0) > 0 && !row.needsReview;
    if (category === "未完成") return !linked;
    if (category === "待核对") return Boolean(row.review?.length);
    return linked && row.review?.length === 0;
  }
  const pool = rows.filter((row) => accepts(row, group));
  const query = reviewSearchKey(filter);
  const episode = /^(?:第\s*)?(\d+)\s*集?$/u.exec(query)?.[1];
  // Keep the original receipts and the totals intact while narrowing card names.
  const visible = !query
    ? pool
    : pool.flatMap((row) => {
        if (episode) return row.no === Number(episode) ? [row] : [];
        const review = row.review?.filter(
          ({ title, reason }) =>
            reviewSearchKey(title).includes(query) || reason.includes(query),
        );
        return review?.length ? [{ ...row, review }] : [];
      });
  const search = (rows.length > 1 || !!filter) && (
    <div className="grid min-w-0 shrink-0 gap-2">
      <ToggleGroup
        type="single"
        size="sm"
        spacing={1}
        aria-label="筛选处理状态"
        value={group}
        onValueChange={(v) => {
          if (v) selectGroup(v);
        }}
        className="w-full flex-wrap justify-start"
      >
        {groups.map((key) => (
          <ToggleGroupItem
            key={key}
            value={key}
            className="min-w-0 gap-1 px-1.5 text-xs"
          >
            {key}
            <span className="text-muted-foreground tabular-nums">
              {rows.filter((row) => accepts(row, key)).length}
            </span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Input
        type="search"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        aria-label="筛选分集或待核对卡片"
        placeholder="搜索集号、卡名或核对原因"
      />
      {!query && !visible.length && (
        <Typeset role="status" variant="caption">
          这个分类暂无分集。
        </Typeset>
      )}
      {query && (!visible.length || !episode) && (
        <Typeset role="status" variant="caption" className="tabular-nums">
          {!visible.length
            ? "未找到匹配的分集或卡片。"
            : `匹配 ${visible.length} 集 · ${visible.reduce((n, row) => n + (row.review?.length ?? 0), 0)} 张卡`}
        </Typeset>
      )}
    </div>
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
  const trigger = useRef<HTMLButtonElement>(null);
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
        {written.length} 集有解析结果，共{" "}
        {written.reduce((n, t) => n + t.cards, 0)} 张候选卡。
        {written.filter((t) => (t.currentReferences ?? 0) > 0).length}{" "}
        集已有引用，共{" "}
        {written.reduce((n, t) => n + (t.currentReferences ?? 0), 0)}{" "}
        次（按当前分集统计）。
        {unread ? unread + " 集卡片未核实。" : ""}
      </Typeset>
      <CollapsibleTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          ref={trigger}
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
      <CollapsibleContent className="min-w-0">
        <Inspection trigger={trigger}>
          {search}
          <ol className="grid min-h-0 min-w-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain pr-1 tabular-nums">
            {visible.map((t) => (
              <li
                key={t.no}
                aria-label={`第 ${t.no} 集任务`}
                className="grid min-w-0 gap-1 border-b pb-3 last:border-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <Typeset as="span" variant="label" className="wrap-anywhere">
                    第 {t.no} 集 ·{" "}
                    {fundsDenied(t) ? "积分不足" : statusText(t, t.status)}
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
                <ReviewCards row={t} />
              </li>
            ))}
          </ol>
        </Inspection>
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
  const trigger = useRef<HTMLButtonElement>(null);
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
  const progress = `已关联 ${linked.length} / ${total} 集`;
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
              ref={trigger}
              className="h-auto min-h-8 max-w-full whitespace-normal aria-expanded:[&>svg]:rotate-90"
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
      <CollapsibleContent className="min-w-0">
        <Inspection trigger={trigger}>
          <Typeset variant="caption" className="tabular-nums">
            {prior > 0 && `继续前已有 ${prior} 集包含引用。`}
            收到 {rows.reduce((s, r) => s + r.cards, 0)} 张候选卡 · 新建{" "}
            {rows.reduce((s, r) => s + r.created, 0)} 项资产 · 分集引用{" "}
            {rows.reduce((s, r) => s + r.linked, 0)} 次
            {supplemental > 0 && `（原文补充 ${supplemental} 次）`}
          </Typeset>
          {search}
          <div className="grid min-h-0 min-w-0 flex-1 content-start gap-3 overflow-y-auto overscroll-contain pr-1">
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
        </Inspection>
      </CollapsibleContent>
    </Collapsible>
  );
}
