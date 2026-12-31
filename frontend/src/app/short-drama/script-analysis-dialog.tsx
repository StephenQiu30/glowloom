"use client";
import { Typeset } from "@/components/ui/typeset";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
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
  return (
    <span role="status">
      {events?.denied
        ? "解析进度不可用"
        : events?.parsed?.version === vid
          ? events.parsed.text
          : "正在核对解析进度…"}
    </span>
  );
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
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !write.pending) close();
      }}
    >
      <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col gap-4 overflow-y-auto sm:max-w-5xl">
        <DialogTitle>剧本解析</DialogTitle>
        <DialogDescription aria-live="polite">
          {book
            ? book.length +
              " 集 · " +
              book.reduce((n, r) => n + r.scenes.length, 0) +
              " 个场标 · " +
              (live ? "已采用" : confirmed ? "分集已确认" : "待核对")
            : "读取原文 · " + progress + "%"}
        </DialogDescription>
        {error ? (
          <div role="alert">
            {error}{" "}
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
            <div className="grid min-h-0 gap-4 md:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1.15fr)]">
              <nav
                aria-label="分集核对"
                className="flex max-h-[52dvh] gap-1 overflow-auto md:flex-col"
              >
                {book.map(({ row, scenes }, i) => (
                  <Button
                    key={row.span_start}
                    title={row.title}
                    className="shrink-0 justify-between"
                    size="sm"
                    variant={i === index ? "secondary" : "ghost"}
                    aria-pressed={i === index}
                    onClick={() => {
                      pick(i);
                      select(0);
                    }}
                  >
                    第 {i + 1} 集{" "}
                    <Typeset as="span" className="text-muted-foreground">
                      {scenes.length} 场标
                    </Typeset>
                  </Button>
                ))}
              </nav>
              <div className="max-h-[52dvh] space-y-3 overflow-auto">
                <Typeset as="h3" className="font-medium">
                  {layoutLine(current.row.title ?? "正文")}
                </Typeset>
                {current.scenes.map((at, i) => (
                  <Button
                    variant="outline"
                    type="button"
                    key={at}
                    className="block h-auto w-full p-3 text-left text-sm break-words whitespace-normal"
                    onClick={() => select(at)}
                  >
                    <Typeset as="span" className="mr-2 text-muted-foreground">
                      {i + 1}
                    </Typeset>
                    {layoutLine(current.lines[at]!)}
                  </Button>
                ))}
                {!current.scenes.length && (
                  <Typeset variant="muted">
                    未识别独立场标，保留正文供精读。
                  </Typeset>
                )}
                <Typeset as="h4" variant="muted">
                  候选设定 · 点击核对原文
                </Typeset>
                <div className="flex flex-wrap gap-1">
                  {current.assets.map((a) => (
                    <Button
                      key={a.kind + a.name}
                      size="sm"
                      variant="outline"
                      className="max-w-full"
                      onClick={() =>
                        select(
                          Math.max(
                            0,
                            current.lines.findIndex(
                              (x) =>
                                layoutLine(x) === a.description ||
                                x.includes(a.name),
                            ),
                          ),
                        )
                      }
                    >
                      <Typeset as="small" className="text-muted-foreground">
                        {assetLabels[a.kind]}
                      </Typeset>
                      <Typeset as="span" className="truncate">
                        {a.name}
                      </Typeset>
                    </Button>
                  ))}
                  {!current.assets.length && "暂无明确标注"}
                </div>
              </div>
              <div className="min-w-0 rounded-xl bg-muted/40 p-4 text-sm leading-6">
                <Typeset as="h4" className="mb-2 text-muted-foreground">
                  本集原文 · 第 {line + 1} 行
                </Typeset>
                <div
                  className="max-h-[44dvh] overflow-auto break-words whitespace-pre-wrap"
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
                </div>
                {line > 0 && (
                  <Button variant="link" onClick={() => select(0)}>
                    回到集首
                  </Button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
              <Typeset as="span" variant="caption" className="mr-auto">
                {live ? (
                  <>
                    <AnalysisStatus pid={pid} owner={owner} vid={vid} /> ·
                    候选不自动入库
                  </>
                ) : replaces ? (
                  "已有采用版本，请在出场核对中审阅替换影响"
                ) : confirmed ? (
                  "采用后启动逐集分析，保留原稿"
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
                      ? "采用并分析"
                      : "确认分集"}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
