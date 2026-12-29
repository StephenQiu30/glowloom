import { CircleHelp } from "lucide-react";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverTitle,
} from "@/components/ui/popover";
import { Button } from "@/components/ui/button";
import { modelPickerLabel } from "@/components/generation/model-picker-label";
import { terminalStatuses } from "./conversation-state";
import { readContextUsage } from "./context-usage";

type ContextRun = Pick<
  API.RunSnapshot,
  | "root_run_id"
  | "session_id"
  | "events"
  | "manifest"
  | "state"
  | "history_incomplete"
> &
  Partial<Pick<API.RunSnapshot, "messages_page">>;
type Reading = NonNullable<ReturnType<typeof readContextUsage>>;
const format = new Intl.NumberFormat("zh-CN").format;

function Details({ data, model }: { data: Reading; model?: string }) {
  const { used, limit, percent, history, summaries, ratio } = data;
  const numbers =
    format(used) + (limit ? " / " + format(limit) : "") + " Token";
  const over = limit && used > limit ? used - limit : 0;
  return (
    <>
      <div>
        <div className="text-sm tabular-nums">{numbers}</div>
        {limit && ratio !== undefined ? (
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted-foreground/20"
            role="meter"
            aria-label="上下文输入预算"
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={Math.min(used, limit)}
            aria-valuetext={numbers + "，" + percent}
          >
            <div
              className="h-full rounded-full bg-foreground"
              style={{ width: ratio * 100 + "%" }}
            />
          </div>
        ) : (
          <p className="text-muted-foreground">输入预算未知</p>
        )}
      </div>
      <div className="space-y-1 border-t pt-2 text-sm">
        <p>
          {history === undefined
            ? "历史范围未记录"
            : history === 0
              ? "未带入历史问答"
              : "带入 " + format(history) + " 轮问答"}
          {!!summaries && "，另含 " + format(summaries) + " 段摘要"}
        </p>
        {data.trimmed && (
          <p className="text-muted-foreground">部分历史问答未带入</p>
        )}
        {data.episodeVerified && (
          <p className="text-muted-foreground">已核对本集原文</p>
        )}
        {!!data.cache && (
          <p className="flex justify-between gap-2 text-muted-foreground">
            其中缓存复用<span>{format(data.cache)} Token</span>
          </p>
        )}
        {data.output !== undefined && (
          <p className="flex justify-between gap-2 text-muted-foreground">
            回复输出<span>{format(data.output)} Token</span>
          </p>
        )}
        {model && (
          <p className="flex justify-between gap-2 text-muted-foreground">
            模型
            <span className="min-w-0 flex-1 text-right wrap-anywhere">
              {model}
            </span>
          </p>
        )}
      </div>
      {over ? (
        <p>超出输入预算 {format(over)} Token</p>
      ) : (
        data.recommend && <p>建议整理上下文后继续。</p>
      )}
    </>
  );
}

export function ContextRing({
  run,
  previous,
  models,
}: {
  run?: ContextRun;
  previous?: ContextRun;
  models?: readonly API.ModelResponse[];
}) {
  if (!run || run.history_incomplete) return null;
  const completed = run.state?.status === "completed";
  const unsuccessful = !completed && terminalStatuses.has(run.state?.status);
  const data = unsuccessful
    ? undefined
    : readContextUsage(run.events ?? [], run.root_run_id);
  if (
    !data &&
    !unsuccessful &&
    !(
      completed && run.messages_page?.items.some((m) => m.kind === "assistant")
    ) &&
    !run.events?.some((e) => e.event_type === "context.usage")
  )
    return null;
  const earlier =
    unsuccessful &&
    previous &&
    !previous.history_incomplete &&
    previous.session_id === run.session_id &&
    previous.state.status === "completed" &&
    previous.state.execution_revision < run.state.execution_revision
      ? readContextUsage(previous.events ?? [], previous.root_run_id)
      : undefined;
  const modelName = (snapshot?: ContextRun) => {
    const key: unknown = snapshot?.manifest?.model_key;
    if (typeof key !== "string" || !key) return;
    const model = models?.find((m) => m.key === key);
    return model ? modelPickerLabel(model) : key;
  };
  const title =
    (completed ? "上次回答" : "本次") + (data?.estimated ? "预计输入" : "输入");
  const label = data
    ? title + " " + (data.percent ?? format(data.used) + " Token")
    : completed
      ? "上次回答用量未知"
      : "本次用量未知";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          data-context-usage=""
          size="icon"
          className="gap-1.5 text-xs text-muted-foreground tabular-nums @min-[45rem]/composer:w-auto @min-[45rem]/composer:px-2"
          variant="ghost"
          aria-label={label}
          title={label}
        >
          {data?.ratio !== undefined ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="size-4 -rotate-90"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="10" cy="10" r="8" opacity=".25" />
              {data.ratio > 0 && (
                <circle
                  cx="10"
                  cy="10"
                  r="8"
                  pathLength="100"
                  strokeLinecap="round"
                  strokeDasharray={String(100 * data.ratio) + " 100"}
                />
              )}
            </svg>
          ) : (
            <CircleHelp aria-hidden="true" />
          )}
          {data?.percent && (
            <span className="hidden @min-[45rem]/composer:inline">
              {data.percent.replace("不足 ", "<").replace("超过 ", ">")}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        collisionPadding={12}
        aria-label="上下文用量"
        className="w-72 max-w-[calc(100vw-1.5rem)] gap-3 p-4 text-sm tabular-nums"
      >
        <PopoverTitle>{data?.percent || !data ? label : title}</PopoverTitle>
        {data && <Details data={data} model={modelName(run)} />}
        {earlier && (
          <>
            <p className="border-t pt-2">
              上次成功回答{earlier.estimated ? "预计输入" : "输入"}{" "}
              {earlier.percent}
            </p>
            <Details data={earlier} model={modelName(previous)} />
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
