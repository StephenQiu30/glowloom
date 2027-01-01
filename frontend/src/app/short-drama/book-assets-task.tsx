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
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { EpisodeRange } from "@/components/conversations/episode-range";
import { ChevronDown, BookOpen } from "lucide-react";
import { Field, FieldTitle } from "@/components/ui/field";
import { ModelPicker } from "@/components/generation/model-picker";
import { GenerativeUIRender } from "@assistant-ui/react";
import { Spinner } from "@/components/ui/spinner";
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
  inspectBookTasks,
  type BookTask,
  type BookActivity,
  type EpisodeResult,
} from "./book-assets";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owner: string;
  pid: string;
  styleID?: string;
  canvas?: string;
  version?: string;
  episodes: API.Episode[];
  digest?: string;
  inspector: HTMLElement | null;
  onLibrary: (kind: AssetKind) => void;
  onScript: (episode?: string) => void;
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
  value,
  update,
}: {
  numbers: number[];
  value: ScopeChoice;
  update: (next: ScopeChoice) => void;
}) {
  const first = numbers[0]!;
  const choices = {
    all: `全部 ${numbers.length} 集`,
    first: `仅第 ${first} 集`,
    range: "指定范围",
  };
  return (
    <div className="grid min-w-0 gap-2">
      <FieldTitle>解析范围</FieldTitle>
      <RadioGroup
        aria-label="解析范围"
        value={value.mode}
        className="flex min-w-0 flex-wrap gap-1.5"
        onValueChange={(mode) => {
          if (mode === "all" || mode === "first" || mode === "range")
            update({ ...value, mode });
        }}
      >
        {Object.entries(choices).map(([mode, label]) => (
          <Label
            key={mode}
            className="flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent bg-muted px-2 py-1 text-sm hover:bg-accent has-data-[state=checked]:border-foreground/40 pointer-coarse:min-h-11"
          >
            <RadioGroupItem value={mode} className="size-3.5" />
            {label}
          </Label>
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
    </div>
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
type Intent = "stop" | "read" | "inspect" | "start";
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
      variant={primary ? "default" : "outline"}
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
  onOpenChange,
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
  const [makeSelection, setMakeSelection] = useState<string>();
  const scopeEnabled =
    episodes.length > 1 &&
    episodes.every(
      (e, i) => e.id && e.seq_no && (i === 0 || numbers[i - 1]! < e.seq_no),
    );
  const range =
    scope.mode === "all"
      ? numbers
      : scope.mode === "first"
        ? numbers.slice(0, 1)
        : numbers.filter((n) => n >= scope.start && n <= scope.end);
  const partial = scope.mode !== "all";
  const validScope =
    !partial ||
    (scopeEnabled &&
      range.length > 0 &&
      (scope.mode === "first" ||
        (range[0] === scope.start && range.at(-1) === scope.end)));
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
  const pending = records.reduce(
    (sum, row) => sum + (row.review?.length ?? 0),
    0,
  );
  const covered =
    history?.filter((t) => !t.needsReview && (t.currentReferences ?? 0) > 0)
      .length ?? 0;
  const needsScript = Boolean(sourceRead) || !version || !episodes.length;
  const productionKey = JSON.stringify([
    pid,
    version,
    canvas,
    selectedEpisodes ?? episodes.map((e) => e.id),
  ]);
  const startProduction = makeSelection === productionKey;
  function chooseScope(next: ScopeChoice) {
    setMakeSelection(undefined);
    setScope(next);
  }
  const archiveRuns = bookArchiveRuns(history, total);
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
  async function inspect() {
    if (!canvas || !version || task.current) return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = captureRequestContext(controller.signal);
    setPhase("inspect");
    setMakeSelection(undefined);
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
    setActivity(undefined);
    setPhase(archiveRuns ? "archive" : "parse");
    setMakeSelection(undefined);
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
          ...(selectedEpisodes ? { selectedEpisodes } : {}),
          ...(startProduction && !archiveRuns
            ? {
                productionEpisodes: new Set(
                  selectedEpisodes ?? episodes.map((ep) => ep.id!),
                ),
              }
            : {}),
          digest,
          visualStyle:
            styleID && !archiveRuns
              ? studioStyleText(await readStyle(styleID))
              : undefined,
          model: archiveRuns ? "" : (model?.key ?? ""),
          activity: setActivity,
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
          (key[2] === "drama-canvases" ||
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
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (open) title.current?.focus({ preventScroll: true });
  }, [open]);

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
    if (!records.length && !busy && !warning) return null;
    return (
      <Button
        variant="ghost"
        size="sm"
        className="mx-1 h-auto min-h-8 min-w-0 shrink-0 justify-start gap-1.5"
        onClick={() => onOpenChange(true)}
      >
        <BookOpen aria-hidden />
        <span className="truncate">
          {partial ? rangeName + "拆解" : "全剧拆解"} ·{" "}
          {running ? `已处理 ${rows.length}/${total} 集` : status}
        </span>
      </Button>
    );
  }
  if (sourceRead && !busy)
    return (
      <section
        aria-label="全剧资产拆解"
        className="grid min-w-0 gap-3 px-3 py-3"
      >
        <div className="flex items-center justify-between gap-2">
          <Typeset as="h2" variant="section">
            全剧资产拆解
          </Typeset>
          <Button
            size="sm"
            variant="ghost"
            aria-label="收起任务，返回对话"
            onClick={() => onOpenChange(false)}
          >
            收起
            <ChevronDown aria-hidden />
          </Button>
        </div>
        {sourceRead === "loading" ? (
          <Typeset role="status">正在读取剧本与分集…</Typeset>
        ) : (
          <>
            <Typeset role="alert">
              暂时无法核对剧本版本和分集。请重新读取后继续。
            </Typeset>
            <Button variant="outline" size="sm" onClick={sourceRead}>
              重新读取剧本与分集
            </Button>
          </>
        )}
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
        props: { numbers, value: scope, update: chooseScope },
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
    else if (askModel)
      commands.push(
        command(
          partial
            ? allowedRetries.size
              ? `重试所选范围内的 ${allowedRetries.size} 集并继续`
              : startProduction
                ? `解析${rangeName}并开始制作`
                : `解析${rangeName}并入库`
            : allowedRetries.size
              ? `重试失败的 ${allowedRetries.size} 集并继续`
              : startProduction
                ? "解析并开始制作"
                : records.length
                  ? "继续解析并入库"
                  : "解析并入库",
          "start",
          true,
          !ready,
        ),
      );
  }

  return (
    <section
      aria-label="全剧资产拆解"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-3 py-3 wrap-anywhere"
    >
      <div className="flex min-w-0 shrink-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <Typeset
            as="h2"
            ref={title}
            tabIndex={-1}
            variant="section"
            className="outline-none"
          >
            {status}
          </Typeset>
          <Typeset variant="caption" className="mt-1">
            {needsScript
              ? "请先采用剧本并确认分集。"
              : partial && validScope
                ? `${rangeName} · 共 ${total} 集，其他分集不变`
                : episodes.length + " 集 · 角色、场景和道具"}
          </Typeset>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-label="收起任务，返回对话"
          onClick={() => {
            setMakeSelection(undefined);
            onOpenChange(false);
          }}
        >
          收起
          <ChevronDown aria-hidden />
        </Button>
      </div>
      {inspecting && (
        <div
          role="status"
          className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums"
        >
          <Spinner aria-hidden />
          {checking || "正在核对已有记录…"}
        </div>
      )}
      {running && activity && (
        <div className="flex items-start gap-2 text-sm" role="status">
          <Spinner className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 tabular-nums">
            {activityLabel(activity, phase === "archive")}
          </span>
        </div>
      )}
      {showTask && !records.length && !running && !warning && (
        <Typeset variant="muted">
          已确认的资产自动入库，存疑项留待核对。可在结果中按集加入画布。
        </Typeset>
      )}
      <BookInspection.Provider
        value={{
          host: inspector,
          adoption:
            !busy && !warning && !placing
              ? { owner, pid, onAdopted: () => setChanged(true) }
              : undefined,
          openEpisode: (no) => {
            const ep = episodes.find((e) => e.seq_no === no);
            if (ep?.id) onScript(ep.id);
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
        <Typeset role="alert" variant="muted">
          {warning}
        </Typeset>
      )}
      {running && (
        <Typeset variant="caption">
          {phase === "archive"
            ? "使用已有结果，不调用模型。"
            : "已完成的分集会陆续保存。"}
          可以收起任务，请保持此页打开。
        </Typeset>
      )}
      {askModel && validScope && (
        <div className="grid min-w-0 gap-1">
          <Label className="min-h-8 cursor-pointer whitespace-normal">
            <Checkbox
              checked={startProduction}
              onCheckedChange={(v) =>
                setMakeSelection(v === true ? productionKey : undefined)
              }
            />
            解析后开始制作
          </Label>
          {startProduction && (
            <Typeset variant="caption">
              {rangeName}本次核实的资产会加入画布，复用已有节点，不生成图片。
            </Typeset>
          )}
        </div>
      )}
      {askModel && (
        <Typeset variant="caption">
          {records.length
            ? "沿用已完成的结果，仅对重试和新解析按实际用量计费。"
            : "按模型实际用量计费，不生成图片或视频。"}
        </Typeset>
      )}
      {showTask && !busy && archiveRuns && !warning && (
        <Typeset variant="caption">补充关联只用已有结果，不调用模型。</Typeset>
      )}
      {commands.length > 0 && (
        <div
          role="group"
          aria-label="任务操作"
          className="flex min-w-0 shrink-0 flex-wrap items-center gap-2"
        >
          <Commands.Provider
            value={(intent) => {
              switch (intent) {
                case "stop":
                  task.current?.abort();
                  break;
                case "inspect":
                  if (partial && rows.length)
                    chooseScope({ ...scope, mode: "all" });
                  void inspect();
                  break;
                case "read":
                  onOpenChange(false);
                  onScript();
                  break;
                case "start":
                  if (ready && !busy && !inspecting && !warning) void start();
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
      )}
    </section>
  );
}
