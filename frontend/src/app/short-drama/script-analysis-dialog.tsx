"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { useAnalysisDialogFocus } from "./use-analysis-dialog-focus";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  listScriptEpisodes,
  confirmScriptEpisodeSplit,
  adoptScriptVersion,
} from "@/api/script";
import { readErrorMessage } from "@/lib/read-error";
import { useScriptWrite } from "./use-script-write";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { useStudioEvents } from "@/components/conversations/use-studio-events";
import { partition, inspectBook, readBook } from "./script-analysis";
import { assetLabels, layoutLine } from "./script-assets";

type Props = {
  pid: string;
  vid: string;
  owner: string;
  head: API.ProjectState;
  writable: boolean;
  close: () => void;
  refresh: () => Promise<unknown>;
  proceed?: (episode: API.Episode, mode: "agent" | "board") => void;
};
const ignoreTask = async () => undefined;
function AnalysisStatus({
  pid,
  owner,
  vid,
}: {
  pid: string;
  owner: string;
  vid: string;
}) {
  const events = useStudioEvents(owner, pid, undefined, ignoreTask, ignoreTask);
  const status = events?.denied
    ? "解析进度不可用"
    : events?.parsed?.version === vid
      ? events.parsed.text
      : undefined;
  return status ? (
    <Typeset as="span" role="status">
      {status}
    </Typeset>
  ) : null;
}
type Book = ReturnType<typeof inspectBook>;
export function ScriptAnalysisDialog({
  pid,
  vid,
  head,
  owner,
  writable,
  close,
  refresh,
  proceed,
}: Props) {
  const dialogFocus = useAnalysisDialogFocus();
  const split = useSWR([owner, pid, vid, "episode-split"], () =>
    listScriptEpisodes({ pid, version_id: vid }),
  );
  const [index, pick] = useState(0),
    [line, select] = useState(0),
    [progress, update] = useState(0);
  const [attempt, retry] = useState(0),
    [review, set] = useState<{
      data?: Book;
      error?: string;
      view: API.EpisodeView;
    }>();
  const write = useScriptWrite();
  const view = split.data;
  useEffect(() => {
    if (!view) return;
    const ctrl = new AbortController();
    async function load(v: API.EpisodeView) {
      try {
        const rows = partition(v, pid, vid);
        const chars = await readBook(
          pid,
          vid,
          rows.at(-1)!.span_end!,
          ctrl.signal,
          update,
        );
        if (!ctrl.signal.aborted)
          set({ view: v, data: inspectBook(rows, chars) });
      } catch (err) {
        if (!ctrl.signal.aborted)
          set({ view: v, error: readErrorMessage(err) });
      }
    }
    void load(view);
    return () => ctrl.abort();
  }, [pid, vid, view, attempt]);
  const active = review?.view === view ? review : undefined;
  const error = split.error ? readErrorMessage(split.error) : active?.error;
  const book = error ? undefined : active?.data;
  const current = book?.[index] ?? book?.[0];
  const live = head.adopted_version_id === vid;
  const confirmed = !!view?.head?.confirmed_split_set_id;
  const replaces = !!head.adopted_version_id && !live;
  function sourceLine(
    key: string | number,
    at: number,
    label: string | number,
    text: string,
  ) {
    return (
      <Button
        key={key}
        variant={at === line ? "secondary" : "ghost"}
        aria-pressed={at === line}
        size="sm"
        type="button"
        className="h-auto min-h-9 w-full items-start justify-start gap-2 py-2 text-left whitespace-normal"
        touch
        onClick={() => select(at)}
      >
        <Typeset
          as="span"
          className="shrink-0 text-muted-foreground tabular-nums"
        >
          {label}
        </Typeset>
        <Typeset as="span" className="min-w-0 wrap-anywhere">
          {text}
        </Typeset>
      </Button>
    );
  }
  function submit() {
    if (
      !view ||
      !book ||
      live ||
      replaces ||
      !writable ||
      head.draft_version_id !== vid
    )
      return;
    const key = crypto.randomUUID();
    const base = {
      expected_revision: head.revision,
      expected_split_revision: view.head?.split_revision,
    };
    void write.submit(async ({ signal }) => {
      const options = { signal, headers: { "Idempotency-Key": key } };
      if (!confirmed) {
        const c = view.candidate!;
        await confirmScriptEpisodeSplit(
          { pid },
          {
            ...base,
            version_id: vid,
            candidate_set_id: c.id,
            boundaries: c.boundaries,
            preface: c.preface,
          },
          options,
        );
      } else
        await adoptScriptVersion(
          { pid, vid },
          { ...base, ack_invalidate: false },
          options,
        );
      await Promise.all([refresh(), split.mutate()]);
      // Opening an adopted version later is still a read-only inspection.
      // Dismiss only after this adoption and its refresh both succeeded.
      if (confirmed && !signal.aborted) close();
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !write.pending) close();
      }}
    >
      <DialogContent
        {...dialogFocus}
        className={
          book
            ? "flex min-w-0 flex-col overflow-hidden sm:max-w-xl md:max-w-4xl"
            : undefined
        }
        showCloseButton={!write.pending}
      >
        <DialogHeader className="flex-row flex-wrap items-center gap-x-3 pr-8">
          <DialogTitle>
            {live ? "分集预览" : confirmed ? "采用剧本" : "核对分集"}
          </DialogTitle>
          <DialogDescription aria-live="polite">
            {error
              ? "读取失败"
              : book
                ? `${book.length} 集 · ${live ? "已采用" : confirmed ? "分集已确认" : "待核对"}`
                : `读取原文 ${progress}%`}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <div className="grid gap-3">
            <Typeset role="alert">{error}</Typeset>
            <Button
              onClick={() => {
                set(undefined);
                retry((a) => a + 1);
                void split.mutate();
              }}
            >
              重新读取
            </Button>
          </div>
        ) : !book || !current ? (
          <Progress aria-label="读取剧本" value={progress} />
        ) : (
          <>
            {book.length === 1 && view?.candidate?.origin === "sources" && (
              <Typeset variant="muted">
                按连续正文保留原稿。如需分集，请先在原稿中补充分集边界。
              </Typeset>
            )}
            <div className="grid min-h-0 grid-cols-1 gap-4 overflow-y-auto md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <div className="flex min-w-0 flex-col gap-3">
                <NativeSelect
                  aria-label="分集核对"
                  className="w-full min-w-0"
                  value={index}
                  onChange={(event) => {
                    pick(Number(event.target.value));
                    select(0);
                  }}
                >
                  {book.map(({ row }, i) => (
                    <NativeSelectOption key={row.span_start} value={i}>
                      第 {i + 1} 集
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <Tabs defaultValue="scenes" className="min-h-0">
                  <TabsList variant="line" aria-label="本集解析">
                    <TabsTrigger value="scenes">
                      场景 {current.scenes.length}
                    </TabsTrigger>
                    <TabsTrigger value="assets">
                      候选设定 {current.assets.length}
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent
                    key={`scenes-${index}`}
                    value="scenes"
                    className="h-[22dvh] flex-none overflow-y-auto md:h-[42dvh]"
                  >
                    <div className="grid gap-1">
                      {current.scenes.map((at, i) =>
                        sourceLine(
                          at,
                          at,
                          i + 1,
                          layoutLine(current.lines[at]!),
                        ),
                      )}
                      {!current.scenes.length && (
                        <Typeset variant="muted">未识别到独立场景</Typeset>
                      )}
                    </div>
                  </TabsContent>
                  <TabsContent
                    key={`assets-${index}`}
                    value="assets"
                    className="h-[22dvh] flex-none overflow-y-auto md:h-[42dvh]"
                  >
                    <div className="grid gap-1">
                      {current.assets.map((a) =>
                        sourceLine(
                          a.kind + a.name,
                          a.sourceLine,
                          a.voiceOnly ? "画外音" : assetLabels[a.kind],
                          a.name,
                        ),
                      )}
                      {!current.assets.length && (
                        <Typeset variant="muted">暂无候选设定</Typeset>
                      )}
                    </div>
                  </TabsContent>
                </Tabs>
              </div>
              <div className="min-w-0 rounded-xl bg-muted/40 p-3">
                <div className="mb-2 flex min-h-7 items-center justify-between gap-2">
                  <Typeset
                    as="h3"
                    variant="muted"
                    className="min-w-0 truncate"
                    title={current.row.title}
                  >
                    {layoutLine(current.row.title || "本集原文")} · 第{" "}
                    {line + 1} 行
                  </Typeset>
                  {line > 0 && (
                    <Button size="sm" variant="link" onClick={() => select(0)}>
                      回到集首
                    </Button>
                  )}
                </div>
                <Typeset
                  as="div"
                  className="h-[31dvh] overflow-y-auto leading-6 wrap-anywhere whitespace-pre-wrap md:h-[46dvh]"
                  key={index + "-" + line}
                >
                  <mark className="bg-primary/15 text-foreground">
                    {current.lines[line]}
                  </mark>
                  {"\n" + current.lines.slice(line + 1, line + 201).join("\n")}
                  {line + 201 < current.lines.length && (
                    <Button
                      variant="outline"
                      onClick={() => select(line + 201)}
                    >
                      继续阅读
                    </Button>
                  )}
                </Typeset>
              </div>
            </div>
            <DialogFooter className="shrink-0 flex-wrap">
              <Typeset
                as="span"
                variant="caption"
                className="mr-auto self-center"
              >
                {live ? (
                  <AnalysisStatus pid={pid} owner={owner} vid={vid} />
                ) : replaces ? (
                  "已有采用版本，请在出场核对中审阅替换影响"
                ) : confirmed ? (
                  "保留原稿并识别各集场次。解析资产时再选择范围。"
                ) : (
                  "只确认分集边界，不生成媒体"
                )}
              </Typeset>
              {write.error && (
                <Typeset as="span" role="alert">
                  {write.error}
                </Typeset>
              )}
              {write.unknown ? (
                <Button onClick={() => void write.submit()}>重试原操作</Button>
              ) : live && proceed && current.row.id ? (
                <>
                  <Button
                    variant="outline"
                    onClick={() => {
                      close();
                      proceed(current.row, "board");
                    }}
                  >
                    进入本集制作
                  </Button>
                  <Button
                    disabled={!writable}
                    onClick={() => {
                      close();
                      proceed(current.row, "agent");
                    }}
                  >
                    Agent 精读本集
                  </Button>
                </>
              ) : !live && !replaces && writable ? (
                <Button
                  disabled={write.locked || split.isValidating}
                  onClick={submit}
                >
                  {write.pending
                    ? "保存中…"
                    : confirmed
                      ? "采用剧本"
                      : "确认分集"}
                </Button>
              ) : null}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
