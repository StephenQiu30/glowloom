"use client";

import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { readStyle } from "@/components/styles/style-api";
import { studioStyleText } from "./studio-input";
import useSWR, { useSWRConfig } from "swr";
import { useRefreshCreditWallet } from "@/components/billing/use-credit-wallet";
import { useConversationContext } from "@/components/conversations/conversation-context";
import { planningModelAvailable } from "@/components/conversations/conversation-state";
import { useRefreshDefinitions } from "@/components/projects/use-refresh-definitions";
import { Button } from "@/components/ui/button";
import { TaskCard } from "@/components/ui/assistant-ui/elements/task-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { EpisodeChoice } from "@/components/conversations/episode-choice";
import { RadioGroup } from "@/components/ui/radio-group";
import { EpisodeRange } from "@/components/conversations/episode-range";
import { ChevronDown, BookOpen } from "lucide-react";
import {
  Field,
  FieldTitle,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import { ModelPicker } from "@/components/generation/model-picker";
import { GenerativeUIRender } from "@assistant-ui/react";
import { EpisodeProductionAction } from "./book-production";
import { ProductionLinks } from "./production-start";
import { type AssetKind } from "@/components/projects/project-definitions";
import {
  BookInspection,
  BookProgress,
  TaskHistory,
} from "./book-assets-dialog";
import { Typeset } from "@/components/ui/typeset";
import { readProjectModelCatalog } from "@/lib/project-model-catalog";
import { captureRequestContext, RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";
import {
  analyzeBook,
  bookRetries,
  bookArchiveRuns,
  linkedBookRows,
  inspectBookTasks,
  type BookTask,
  type BookActivity,
  type EpisodeResult,
} from "./book-assets";

type Props = {
  open: boolean;
  navigation?: number;
  onOpenChange: (open: boolean) => void;
  onTaskChange?: (present: boolean) => void;
  owner: string;
  pid: string;
  styleID?: string;
  canvas?: string;
  version?: string;
  episodes: API.Episode[];
  digest?: string;
  inspector: HTMLElement | null;
  onLibrary: (kind: AssetKind) => void;
  onScript: (episode?: string, excerpt?: string) => void;
  onProduced: (target: string) => void;
  sourceRead?: "loading" | (() => void);
};

function activityLabel(step: BookActivity, archive: boolean) {
  switch (step.kind) {
    case "source":
      return "核实原稿和分集范围";
    case "sessions":
      return "查找可复用的分集任务";
    case "episodes":
      return `${archive ? "读取" : "处理"}第 ${step.numbers.join("、")} 集`;
    case "verify":
      return `核对第 ${step.no} 集的 ${step.count} 项候选`;
    case "link":
      return `保存第 ${step.no} 集的资产引用`;
  }
}

function AssetLinks({
  records,
  onLibrary,
  production,
}: {
  production?: Omit<
    React.ComponentProps<typeof EpisodeProductionAction>,
    "records"
  >;
  records: (BookTask | EpisodeResult)[];
  onLibrary: Props["onLibrary"];
}) {
  const groups = {
    character: new Set<string>(),
    location: new Set<string>(),
    prop: new Set<string>(),
  };
  for (const row of records)
    for (const ref of row.references ?? []) {
      if (
        ref.entry_id &&
        (ref.kind === "character" ||
          ref.kind === "location" ||
          ref.kind === "prop")
      )
        groups[ref.kind].add(ref.entry_id);
    }
  return (
    <>
      <ProductionLinks
        stretch
        label="已关联资产"
        counts={{
          character: groups.character.size,
          location: groups.location.size,
          prop: groups.prop.size,
        }}
        onLibrary={onLibrary}
      />
      {production && (
        <EpisodeProductionAction {...production} records={records} />
      )}
    </>
  );
}
type ScopeMode = "all" | "first" | "range";
type ScopeChoice = { mode: ScopeMode; start: number; end: number };
function Scope({
  numbers,
  remaining,
  value,
  update,
}: {
  numbers: number[];
  remaining: number[];
  value: ScopeChoice;
  update: (next: ScopeChoice) => void;
}) {
  const first = remaining[0] ?? numbers[0]!;
  const resume = remaining.length > 0 && remaining.length < numbers.length;
  const choices = {
    all: resume
      ? [
          `剩余 ${remaining.length} 集`,
          `已关联 ${numbers.length - remaining.length} 集，沿用已有结果。`,
        ]
      : [
          `全部 ${numbers.length} 集`,
          "一次解析全剧，提取各集的角色、场景和道具。",
        ],
    first: [`仅第 ${first} 集`, "先看这一集的设定，再决定是否继续解析。"],
    range: ["指定范围", "选择起始集和结束集，只解析这个范围内的分集。"],
  };
  return (
    <FieldSet className="min-w-0 gap-2">
      <FieldLegend variant="label">解析范围</FieldLegend>
      <RadioGroup
        aria-label="解析范围"
        value={value.mode}
        className="grid min-w-0 gap-2"
        onValueChange={(mode) => {
          if (mode === "all" || mode === "first" || mode === "range")
            update(
              mode === "first"
                ? { mode, start: first, end: first }
                : { ...value, mode },
            );
        }}
      >
        {Object.entries(choices).map(([mode, [title, description]]) => (
          <EpisodeChoice
            key={mode}
            value={mode}
            title={title}
            description={description}
          />
        ))}
      </RadioGroup>
      {value.mode === "range" && (
        <EpisodeRange
          label="解析"
          numbers={numbers}
          start={value.start}
          end={value.end}
          single
          update={(start, end) => update({ ...value, start, end })}
        />
      )}
    </FieldSet>
  );
}
function Planner({
  items,
  selected,
  loading,
  error,
  update,
  retry,
}: {
  items: API.ModelResponse[];
  selected?: string;
  loading: boolean;
  error: boolean;
  update: (value: string) => void;
  retry: () => void;
}) {
  return (
    <>
      <Field orientation="horizontal" className="min-w-0 gap-2">
        <FieldTitle className="shrink-0">解析模型</FieldTitle>
        <ModelPicker
          label="解析模型"
          compact
          compactRows
          mode="text_to_text"
          models={items}
          value={selected}
          describe={(item) => item.provider_name ?? ""}
          disabled={error || !items.length}
          unavailableLabel={loading ? "正在读取模型…" : "暂无可用模型"}
          triggerClassName="min-w-0 max-w-full shrink"
          onSelect={(item) => update(item.key ?? "")}
        />
      </Field>
      {(error || (!loading && !items.length)) && (
        <Button variant="outline" onClick={retry}>
          重新读取模型
        </Button>
      )}
    </>
  );
}
type Intent = "stop" | "read" | "inspect" | "start" | "retry";
const Commands = createContext<((intent: Intent) => void) | null>(null);

function Command({
  label,
  primary,
  disabled,
  intent,
}: {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  intent: Intent;
}) {
  const dispatch = useContext(Commands);
  return (
    <Button
      size="sm"
      variant={primary ? "default" : "ghost"}
      className="h-auto min-h-9 whitespace-normal"
      disabled={disabled}
      onClick={() => dispatch?.(intent)}
    >
      {label}
    </Button>
  );
}
// A receipt chooses which controls are available. No model-authored action,
// URL, price or script quotation is ever dispatched as a command.
const controls = {
  BookProgress,
  TaskHistory,
  AssetLinks,
  Scope,
  Planner,
  Command,
};

export function BookAssetsTask({
  open,
  navigation,
  onOpenChange,
  onTaskChange,
  owner,
  pid,
  styleID,
  canvas,
  version,
  episodes,
  digest,
  onScript,
  onLibrary,
  onProduced,
  sourceRead,
  inspector,
}: Props) {
  const { mutate } = useSWRConfig();
  const refresh = useRefreshDefinitions(owner, pid);
  const refreshWallet = useRefreshCreditWallet();
  const memory = useConversationContext();
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  const [phase, setPhase] = useState<"inspect" | "archive" | "parse">();
  const busy = phase !== undefined;
  const [placing, setPlacing] = useState(false);
  const [activity, setActivity] = useState<BookActivity>();
  const [checking, setChecking] = useState("");
  const [inspected, setHistory] = useState<BookTask[]>();
  const [prior, setPrior] = useState(0);
  const [rows, setRows] = useState<EpisodeResult[]>([]);
  const [warning, setWarning] = useState("");
  const [changed, setChanged] = useState(false);
  const [choice, setChoice] = useState("");
  const numbers = episodes.map((e, i) => e.seq_no ?? i + 1);
  const [scope, setScope] = useState<ScopeChoice>({
    mode: "all",
    start: numbers[0] ?? 1,
    end: numbers[0] ?? 1,
  });
  const scopeEnabled =
    episodes.length > 1 &&
    episodes.every(
      (e, i) => e.id && e.seq_no && (i === 0 || numbers[i - 1]! < e.seq_no),
    );
  const previous = linkedBookRows(inspected ?? []);
  const linked = new Set(previous.map((r) => r.no));
  const remaining = numbers.filter((no) => !linked.has(no));
  const range =
    scope.mode === "all"
      ? numbers
      : numbers.filter((n) => n >= scope.start && n <= scope.end);
  const partial = scope.mode !== "all";
  const validScope =
    !partial ||
    (scopeEnabled &&
      range.length > 0 &&
      range[0] === scope.start &&
      range.at(-1) === scope.end);
  const selectedEpisodes = partial
    ? episodes
        .filter((_, index) => range.includes(numbers[index]!))
        .map((e) => e.id!)
    : undefined;
  const history = partial
    ? inspected?.filter((t) => range.includes(t.no))
    : inspected;
  const total = range.length;
  const rangeName = partial
    ? total === 1
      ? `第 ${range[0]} 集`
      : `第 ${range[0]}–${range.at(-1)} 集`
    : "全剧";
  const complete = total > 0 && rows.filter((r) => r.linked).length === total;
  const running = phase === "parse" || phase === "archive";
  const restored = Boolean(history?.length);
  const records = restored ? history! : rows;
  const hasTask = Boolean(records.length || busy || warning);
  useEffect(() => {
    onTaskChange?.(hasTask);
  }, [hasTask, onTaskChange]);
  useEffect(() => () => onTaskChange?.(false), [onTaskChange]);
  const pending = records.reduce(
    (sum, row) => sum + (row.review?.length ?? 0),
    0,
  );
  const covered =
    history?.filter((t) => !t.needsReview && (t.currentReferences ?? 0) > 0)
      .length ?? 0;
  const needsScript = Boolean(sourceRead) || !version || !episodes.length;
  const archiveRuns = bookArchiveRuns(history, range);
  const reusable = archiveRuns
    ? []
    : previous.filter((r) => range.includes(r.no));
  const models = useSWR(
    open &&
      !needsScript &&
      canvas &&
      digest &&
      !warning &&
      !changed &&
      !busy &&
      (history || rows.length) &&
      !archiveRuns &&
      !complete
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
  const model = models.data?.find((m) => m.key === choice);
  const ready =
    !needsScript &&
    validScope &&
    !changed &&
    canvas &&
    digest &&
    version &&
    (archiveRuns || (model?.key && !models.error));
  const allowedRetries = bookRetries(rows, history);
  const retryRuns = new Map(
    records.flatMap((row) =>
      row.retryRun ? [[row.no, row.retryRun] as const] : [],
    ),
  );
  const outstanding =
    total - (history ? reusable.length : rows.filter((r) => r.linked).length);
  async function inspect() {
    if (!canvas || !version || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = captureRequestContext(controller.signal);
    setPhase("inspect");
    setWarning("");
    setChecking("正在读取这版剧本的拆解记录…");
    try {
      const latest = await inspectBookTasks(
        { owner, pid, canvas, version, episodes, signal },
        (done, count) =>
          setChecking("正在核对 " + done + " / " + count + " 集任务"),
      );
      signal.throwIfAborted();
      setHistory(latest);
      setChanged(false);
      setRows([]);
    } catch (cause) {
      if (signal.aborted) setWarning("已停止核对。继续前请重新核对已有任务。");
      else
        setWarning(
          cause instanceof RequestError
            ? readErrorMessage(cause)
            : "暂时无法核对已有任务，请稍后重试。",
        );
    } finally {
      task.current = null;
      setChecking("");
      setPhase(undefined);
    }
  }
  async function start(retryOnly: boolean) {
    if (
      !ready ||
      !canvas ||
      !version ||
      !digest ||
      (!model?.key && !archiveRuns) ||
      (retryOnly && (archiveRuns || !retryRuns.size)) ||
      task.current
    )
      return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = captureRequestContext(controller.signal);
    setActivity(undefined);
    setPhase(archiveRuns ? "archive" : "parse");
    setWarning("");
    try {
      if (history)
        setPrior(history.filter((t) => (t.currentReferences ?? 0) > 0).length);
      setHistory(undefined);
      if (reusable.length) setRows(reusable);
      await analyzeBook(
        {
          owner,
          pid,
          canvas,
          version,
          episodes,
          ...(selectedEpisodes ? { selectedEpisodes } : {}),
          digest,
          visualStyle:
            styleID && !archiveRuns
              ? studioStyleText(await readStyle(styleID))
              : undefined,
          model: archiveRuns ? "" : (model?.key ?? ""),
          activity: setActivity,
          onLinked: (episodeID) => {
            // Reflect the verified receipt in the reader while the rest of the
            // batch is running. Reconcile the whole outline on completion.
            const split = episodes[0]?.split_set_id;
            if (!split || signal.aborted) return;
            void mutate<API.EpisodeView>(
              [owner, pid, version, "episode-split"],
              (current) => {
                if (
                  current?.version_id !== version ||
                  current.head?.confirmed_split_set_id !== split ||
                  current.locked_episode_ids?.includes(episodeID) ||
                  !current.episodes?.some(
                    (e) =>
                      e.id === episodeID &&
                      e.project_id === pid &&
                      e.script_version_id === version &&
                      e.split_set_id === split &&
                      !e.is_delete,
                  )
                )
                  return current;
                return {
                  ...current,
                  locked_episode_ids: [
                    ...(current.locked_episode_ids ?? []),
                    episodeID,
                  ],
                };
              },
              { revalidate: false },
            );
          },
          ...(archiveRuns ? { archiveRuns } : {}),
          ...(retryOnly ? { retryRuns } : {}),
          signal,
        },
        reusable.length ? reusable : rows,
        setRows,
        allowedRetries,
      );
    } catch (cause) {
      setWarning(
        signal.aborted
          ? archiveRuns
            ? "已暂停补充关联。可以重新核对已保存的任务。"
            : "已暂停派发。已提交的任务仍按实际用量计费，继续前请核对已有任务。"
          : cause instanceof RequestError
            ? readErrorMessage(cause)
            : cause instanceof Error
              ? cause.message
              : "读取失败，请稍后再试。",
      );
    } finally {
      task.current = null;
      setPhase(undefined);
      refresh();
      refreshWallet();
      memory?.changed();
      void mutate(
        (key) =>
          Array.isArray(key) &&
          key[0] === owner &&
          key[1] === pid &&
          ((key[2] === version && key[3] === "episode-split") ||
            key[2] === "drama-canvases" ||
            key[2] === "library-definitions" ||
            key[3] === "library-episode" ||
            key[3] === "episode-production" ||
            key[3] === "batch-episodes"),
      );
    }
  }

  // Opening a task is read-only. Deferring until after the effect cleanup
  // avoids starting a second inspection when React replays the mount.
  const restore = useEffectEvent(() => {
    if (!task.current && !history && !rows.length && !warning) void inspect();
  });
  useEffect(() => {
    if (!open || !canvas || needsScript) return;
    let active = true;
    queueMicrotask(() => {
      if (active) restore();
    });
    return () => {
      active = false;
    };
  }, [open, canvas, version, episodes.length, needsScript]);
  const title = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) title.current?.focus({ preventScroll: true });
  }, [open, navigation]);

  const verified = history?.every((t) => t.review !== undefined);
  const done =
    complete || Boolean(archiveRuns && covered === total && verified);
  const inspecting =
    phase === "inspect" ||
    Boolean(
      !needsScript &&
      canvas &&
      !history &&
      !records.length &&
      !busy &&
      !warning,
    );
  const status = inspecting
    ? "核对已有任务"
    : phase === "parse"
      ? "正在解析并入库"
      : phase === "archive"
        ? "正在补充关联"
        : done
          ? pending
            ? "已关联，待核对"
            : "资产已关联"
          : archiveRuns && !verified
            ? "部分候选待核实"
            : records.length
              ? partial
                ? "继续分集拆解"
                : "继续全剧拆解"
              : "全剧资产拆解";
  if (!open) {
    if (!hasTask) return null;
    const linked = restored ? covered : rows.filter((row) => row.linked).length;
    const summary = warning
      ? "需要核对"
      : running
        ? `已关联 ${linked}/${total} 集`
        : inspecting
          ? status
          : [
              `${linked}/${total} 集已关联`,
              retryRuns.size ? `${retryRuns.size} 集失败` : "",
              pending ? `${pending} 张待核对` : "",
            ]
              .filter(Boolean)
              .join(" · ");
    return (
      <Button
        variant="ghost"
        size="sm"
        className="h-auto min-h-8 max-w-full min-w-0 shrink-0 justify-start gap-1.5 text-left whitespace-normal"
        onClick={() => onOpenChange(true)}
      >
        <BookOpen aria-hidden />
        <span className="min-w-0 leading-5 wrap-anywhere tabular-nums">
          {partial ? rangeName + "拆解" : "全剧拆解"} · {summary}
        </span>
      </Button>
    );
  }
  const collapse = (
    <Button
      variant="ghost"
      size="sm"
      aria-label="收起任务，返回对话"
      onClick={() => onOpenChange(false)}
    >
      收起
      <ChevronDown data-icon="inline-end" aria-hidden />
    </Button>
  );
  if (sourceRead && !busy)
    return (
      <section aria-label="全剧资产拆解">
        <TaskCard
          state={sourceRead === "loading" ? "working" : "failed"}
          label="全剧资产拆解"
          headingRef={title}
          headerAction={collapse}
          meta={
            sourceRead === "loading"
              ? "正在读取剧本与分集…"
              : "暂时无法核对剧本版本和分集。请重新读取后继续。"
          }
          role={sourceRead === "loading" ? "status" : "alert"}
          actions={
            sourceRead !== "loading" && (
              <Button variant="outline" size="sm" onClick={sourceRead}>
                重新读取剧本与分集
              </Button>
            )
          }
        />
      </section>
    );
  const root = [];
  const commands = [];
  const showTask = !inspecting && !needsScript;
  const askModel =
    showTask &&
    !busy &&
    !archiveRuns &&
    !complete &&
    !!canvas &&
    !!digest &&
    !changed &&
    !warning;
  if (showTask) {
    if (
      scopeEnabled &&
      !placing &&
      !busy &&
      !warning &&
      !changed &&
      inspected &&
      (partial || !archiveRuns)
    )
      root.push({
        component: "Scope",
        key: "scope",
        props: { numbers, remaining, value: scope, update: setScope },
      });
    if (restored)
      root.push({
        component: "TaskHistory",
        key: "history",
        props: { pid, tasks: history },
      });
    else if (running || rows.length)
      root.push({
        component: "BookProgress",
        key: "run",
        props: { pid, rows, prior, total },
      });
    if (records.length)
      root.push({
        component: "AssetLinks",
        key: "assets",
        props: {
          records,
          onLibrary,
          production:
            !busy && !warning && !changed && canvas
              ? { pid, canvas, episodes, onProduced, onPending: setPlacing }
              : undefined,
        },
      });
    if (askModel)
      root.push({
        component: "Planner",
        key: "planner",
        props: {
          items: models.data ?? [],
          selected: model?.current_version?.id,
          loading: models.isLoading,
          error: !!models.error,
          update: setChoice,
          retry: () => void models.mutate(),
        },
      });
  }
  function command(
    label: string,
    intent: Intent,
    primary = false,
    disabled = false,
  ) {
    return {
      component: "Command",
      key: label,
      props: { label, intent, primary, disabled: disabled || placing },
    };
  }
  if (busy)
    commands.push(
      command(
        phase === "inspect"
          ? "停止核对"
          : phase === "archive"
            ? "暂停关联"
            : "暂停派发",
        "stop",
      ),
    );
  else if (needsScript) commands.push(command("前往剧本", "read", true));
  else if (!inspecting) {
    if (canvas && (records.length || warning))
      commands.push(
        command(
          partial && rows.length ? "选择其他集" : "核对已有任务",
          "inspect",
        ),
      );
    if (!warning && archiveRuns && ready)
      commands.push(command("补充入库与关联", "start", !done));
    else if (askModel) {
      if (retryRuns.size)
        commands.push(
          command(`只重试失败的 ${retryRuns.size} 集`, "retry", true, !ready),
        );
      if (outstanding > retryRuns.size) {
        const label = partial
          ? `解析${rangeName}并入库`
          : records.length
            ? `解析剩余 ${outstanding} 集并入库`
            : "解析并入库";
        commands.push(
          command(
            retryRuns.size ? `${label}（含 ${retryRuns.size} 集重试）` : label,
            "start",
            !retryRuns.size,
            !ready,
          ),
        );
      }
    }
  }

  return (
    <section
      aria-label="全剧资产拆解"
      data-slot="book-task"
      className="min-w-0 py-1"
    >
      <TaskCard
        state={
          busy || inspecting
            ? "working"
            : warning || (showTask && (!canvas || !digest))
              ? "failed"
              : done && !pending && !changed
                ? "done"
                : "waiting"
        }
        headingRef={title}
        label={warning ? "任务需要核对" : status}
        meta={
          needsScript
            ? "请先采用剧本并确认分集。"
            : partial && validScope
              ? `${rangeName} · 共 ${total} 集，其他分集不变`
              : episodes.length + " 集 · 角色、场景和道具"
        }
        headerAction={collapse}
        result={
          <>
            {inspecting && (
              <Typeset role="status" variant="muted">
                {checking || "正在核对已有记录…"}
              </Typeset>
            )}
            {running && activity && (
              <Typeset role="status" variant="muted">
                {activityLabel(activity, phase === "archive")}
              </Typeset>
            )}
            {showTask && !records.length && !running && !warning && (
              <Typeset variant="muted">
                可靠的设定会自动入库，归属不明的道具等留待核对。解析不会改动画布。
              </Typeset>
            )}
            <BookInspection.Provider
              value={{
                host: inspector,
                adoption:
                  !busy && !warning && !placing
                    ? { owner, pid, onAdopted: () => setChanged(true) }
                    : undefined,
                openEpisode: (no, excerpt) => {
                  const ep = episodes.find((e) => e.seq_no === no);
                  if (ep?.id) onScript(ep.id, excerpt);
                },
              }}
            >
              <GenerativeUIRender spec={{ root }} components={controls} />
            </BookInspection.Provider>
            {showTask && (!canvas || !digest) && (
              <Typeset role="alert">
                当前无法开始拆解，请检查项目画布和资产提取技能。
              </Typeset>
            )}
            {!validScope && (
              <Typeset role="alert">分集已变化，请重新选择解析范围。</Typeset>
            )}
            {changed && (
              <Typeset role="status" variant="muted">
                资产已更新。请核对已有任务，再补充分集引用。
              </Typeset>
            )}
            {showTask && !changed && pending > 0 && (
              <Typeset variant="caption">
                待核对的候选未自动采用。展开明细可查看原文和判断依据。
              </Typeset>
            )}
            {warning && (
              <Alert variant="destructive">
                <AlertDescription>{warning}</AlertDescription>
              </Alert>
            )}
            {running && (
              <Typeset variant="caption">
                {phase === "archive"
                  ? "使用已有结果，不调用模型。"
                  : "已完成的分集会陆续保存。"}
                可以收起任务，请保持此页打开。
              </Typeset>
            )}
            {askModel && (
              <Typeset variant="caption">
                {records.length
                  ? "沿用已完成的结果，仅对重试和新解析按实际用量计费。"
                  : "按模型实际用量计费，不生成图片或视频。"}
              </Typeset>
            )}
            {showTask && !busy && archiveRuns && !warning && (
              <Typeset variant="caption">
                补充关联只用已有结果，不调用模型。
              </Typeset>
            )}
          </>
        }
        actions={
          commands.length > 0 && (
            <div
              role="group"
              aria-label="任务操作"
              className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2"
            >
              <Commands.Provider
                value={(intent) => {
                  switch (intent) {
                    case "stop":
                      task.current?.abort();
                      break;
                    case "inspect":
                      if (partial && rows.length)
                        setScope({ ...scope, mode: "all" });
                      void inspect();
                      break;
                    case "read":
                      onOpenChange(false);
                      onScript();
                      break;
                    case "retry":
                    case "start":
                      if (ready && !busy && !inspecting && !warning)
                        void start(intent === "retry");
                      break;
                  }
                }}
              >
                <GenerativeUIRender
                  spec={{ root: commands }}
                  components={controls}
                />
              </Commands.Provider>
            </div>
          )
        }
      />
    </section>
  );
}
