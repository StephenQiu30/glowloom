"use client";
import { QuoteReply } from "@/components/ui/assistant-ui/elements/quote-reply";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR, { SWRConfig } from "swr";
import {
  getScriptWorkspace,
  listScriptEpisodes,
  adoptScriptVersion,
} from "@/api/script";
import { queryScriptOccurrences } from "@/api/scriptOccurrence";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { episodeLabel } from "@/lib/script-labels";
import { readErrorMessage } from "@/lib/read-error";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { EpisodeLineConfirmation } from "./episode-line-confirmation";
import { SceneReview } from "./scene-review";
import {
  choices,
  queueStatus,
  place,
  narratives,
  relations,
  labelOf,
  subjectOptions,
  failures,
} from "./scene-review-state";
import { useSceneReviewWrite } from "./use-scene-review-write";

type Props = {
  pid: string;
  writable: boolean;
  initialEpisodeId?: string;
  onUpdated?: () => void;
};
type Selection = {
  version: string;
  split: string;
  filters: API.OccurrenceQuery;
};
type Panel = { edit: API.ScenePosition } | { episode: string } | { list: true };
export function SceneOccurrences(props: Props) {
  return <ProjectOccurrences key={props.pid} {...props} />;
}

function ProjectOccurrences(props: Props) {
  // Only the filters survive returning from a scene. Cursors and cached
  // receipts are tied to the revision before the edit.
  const [initialEpisodeId] = useState(props.initialEpisodeId);
  const [selection, setSelection] = useState<Selection>();
  const [panel, setPanel] = useState<Panel>({ list: true });
  const [serial, setSerial] = useState(0);
  function reload() {
    setSerial((n) => n + 1);
    setPanel({ list: true });
    props.onUpdated?.();
  }
  return (
    <SWRConfig
      key={props.pid + "-" + serial}
      value={{ provider: () => new Map(), shouldRetryOnError: false }}
    >
      {"edit" in panel ? (
        <SceneReview
          pid={props.pid}
          position={panel.edit}
          writable={props.writable}
          back={reload}
        />
      ) : "episode" in panel && props.writable ? (
        <EpisodeLineConfirmation
          pid={props.pid}
          eid={panel.episode}
          back={reload}
        />
      ) : (
        <Overview
          {...props}
          initialEpisodeId={initialEpisodeId}
          selection={selection}
          select={setSelection}
          reload={reload}
          open={setPanel}
        />
      )}
    </SWRConfig>
  );
}

type Actions = { open: (next: Panel) => void; reload: () => void };
function Overview({
  pid,
  writable,
  open,
  reload,
  initialEpisodeId,
  selection,
  select,
}: Props &
  Actions & {
    selection?: Selection;
    select: (value: Selection) => void;
  }) {
  const head = useSWR(["scene-book", pid], () => getScriptWorkspace({ pid }));
  const state = head.data?.state;
  const draft = state?.draft_version_id,
    live = state?.adopted_version_id;
  const [showDraft, setShowDraft] = useState(false);
  const [ack, setAck] = useState(false);
  const vid = showDraft ? draft : (live ?? draft);
  const episodes = useSWR(vid ? ["scene-episodes", pid, vid] : null, () =>
    listScriptEpisodes({ pid, version_id: vid! }),
  );
  const published = live && live === vid;
  const submit = useSceneReviewWrite(reload);
  const rows = episodes.data?.episodes ?? [];
  const split = episodes.data?.head;
  const splitId = split?.confirmed_split_set_id;
  function adopt() {
    if (!vid || !state || !split?.confirmed_split_set_id) return;
    const key = crypto.randomUUID();
    void submit.write(() =>
      adoptScriptVersion(
        { pid, vid },
        {
          expected_revision: state.revision,
          expected_split_revision: split.split_revision,
          ack_invalidate: ack,
        },
        { headers: { "Idempotency-Key": key } },
      ),
    );
  }
  if (head.error || episodes.error)
    return (
      <Typeset role="alert">
        {readErrorMessage(head.error ?? episodes.error)}
      </Typeset>
    );
  if (head.isLoading || episodes.isLoading)
    return <Typeset role="status">正在读取分集…</Typeset>;
  return (
    <div className="grid min-w-0 gap-3">
      {live && draft && live !== draft && (
        <Button
          className="justify-self-start"
          size="sm"
          variant="outline"
          disabled={submit.locked}
          onClick={() => {
            setShowDraft((v) => !v);
            setAck(false);
          }}
        >
          {showDraft ? "返回已采用剧本" : "查看待采用剧本"}
        </Button>
      )}
      {!vid || !rows.length || !splitId ? (
        <Typeset variant="muted">请在短剧工作室保存剧本并确认分集。</Typeset>
      ) : published ? (
        <Book
          key={live + "/" + splitId}
          filters={
            selection?.version === live && selection.split === splitId
              ? selection.filters
              : {
                  queue: true,
                  episode_id: rows.find((ep) => ep.id === initialEpisodeId)?.id,
                }
          }
          setFilters={(filters) =>
            select({ version: live, split: splitId, filters })
          }
          pid={pid}
          writable={writable}
          open={open}
          reload={reload}
          episodes={rows}
          vid={live}
        />
      ) : (
        <>
          <Typeset variant="body">
            这版剧本共 {rows.length}{" "}
            集。采用后，可按原文逐场核对人物、场景和道具。
          </Typeset>
          <ol className="grid max-h-48 gap-2 overflow-auto text-sm">
            {rows.map((ep, index) => (
              <li key={ep.id} className="wrap-anywhere">
                {episodeLabel(ep, index)}
              </li>
            ))}
          </ol>
          {writable && (
            <>
              {live && (
                <Label className="flex items-start gap-2 text-sm">
                  <Checkbox
                    checked={ack}
                    disabled={submit.locked}
                    onCheckedChange={(v) => setAck(v === true)}
                  />
                  替换已采用版本。旧版出场记录退出当前查询，已有分镜保留，需重新核对。
                </Label>
              )}
              {submit.failure && <FeedbackToast message={submit.failure} />}
              <Button
                className="justify-self-end"
                size="sm"
                onClick={submit.retry ?? adopt}
                disabled={
                  submit.retry
                    ? submit.pending
                    : submit.locked || (!!live && !ack)
                }
              >
                {submit.retry ? "重试原请求" : "采用本版剧本"}
              </Button>
            </>
          )}
        </>
      )}
    </div>
  );
}

function Book({
  pid,
  vid,
  writable,
  episodes,
  open,
  reload,
  filters,
  setFilters,
}: Props &
  Actions & {
    episodes: API.Episode[];
    vid: string;
    filters: API.OccurrenceQuery;
    setFilters: (next: API.OccurrenceQuery) => void;
  }) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1);
  const { data, error } = useSWR(
    [
      "scene-queue",
      pid,
      vid,
      filters.episode_id,
      filters.queue ? cursor : null,
    ],
    () =>
      queryScriptOccurrences(
        { pid },
        {
          queue: true,
          limit: 12,
          episode_id: filters.episode_id,
          cursor: filters.queue ? cursor : undefined,
        },
      ),
  );
  const results = useSWR(
    !filters.queue ? ["occurrence-results", pid, vid, filters, cursor] : null,
    () => queryScriptOccurrences({ pid }, { ...filters, limit: 8, cursor }),
  );
  const page = filters.queue ? data : results.data;
  const revise = (next: API.OccurrenceQuery) => {
    setHistory([]);
    setFilters(next);
  };
  const coverage = page?.coverage;
  const active = episodes.find((e) => e.id === filters.episode_id);
  const unassigned = new Set(data?.coverage?.missing_structures);
  const missing = episodes.flatMap((ep, index) =>
    ep.id && unassigned.has(ep.id) ? [{ ep, index }] : [],
  );
  const subjectOptionsList = subjectOptions(data?.subjects ?? []);
  if (
    error ||
    results.error ||
    (page && page.script_version_id !== vid) ||
    (results.data && data && results.data.revision !== data.revision)
  )
    return (
      <div className="grid gap-2">
        <Typeset variant="body" role="alert">
          {error || results.error
            ? readErrorMessage(error ?? results.error)
            : "版本已更新，请重新读取。"}
        </Typeset>
        <Button size="sm" variant="outline" onClick={reload}>
          重新读取
        </Button>
      </div>
    );
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <OptionSelect
          label={filters.timeline ? "截至分集" : "分集"}
          options={[
            { value: "", label: "全部分集" },
            ...episodes.map((e, index) => ({
              value: e.id!,
              label: episodeLabel(e, index),
            })),
          ]}
          value={
            (filters.timeline ? filters.through_episode : filters.episode_id) ??
            ""
          }
          onValueChange={(episode_id) =>
            revise(
              filters.timeline
                ? { ...filters, through_episode: episode_id || undefined }
                : { ...filters, episode_id: episode_id || undefined },
            )
          }
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() =>
            revise({
              queue: !filters.queue,
              episode_id: filters.episode_id ?? filters.through_episode,
            })
          }
        >
          {filters.queue ? "按主体查询" : "返回核对清单"}
        </Button>
        <Button
          size="sm"
          variant={filters.timeline ? "secondary" : "outline"}
          aria-pressed={!!filters.timeline}
          onClick={() =>
            revise({
              ...filters,
              queue: false,
              timeline: !filters.timeline,
              through_episode: filters.timeline
                ? undefined
                : filters.episode_id,
              episode_id: filters.timeline
                ? filters.through_episode
                : undefined,
            })
          }
        >
          跨集变化
        </Button>
      </div>
      {!filters.queue && (
        <div className="grid min-w-0 gap-2">
          <OptionSelect
            label="查询主体"
            options={[{ value: "", label: "全部主体" }, ...subjectOptionsList]}
            value={filters.subject_id ?? ""}
            onValueChange={(subject_id) =>
              revise({ ...filters, subject_id: subject_id || undefined })
            }
          />
          <div className="flex flex-wrap gap-2">
            <OptionSelect
              label="查询关系"
              options={choices({ "": "全部关系", ...relations })}
              value={filters.relation ?? ""}
              onValueChange={(relation) =>
                revise({ ...filters, relation: relation || undefined })
              }
            />
            <OptionSelect
              label="查询叙事范围"
              options={choices({ "": "全部叙事", ...narratives })}
              value={filters.narrative ?? ""}
              onValueChange={(narrative) =>
                revise({ ...filters, narrative: narrative || undefined })
              }
            />
          </div>
        </div>
      )}
      {!coverage ? (
        <Typeset role="status">正在读取场次…</Typeset>
      ) : (
        <>
          <Typeset variant="muted" role="status">
            已核对 {coverage.verified}/{coverage.scenes} 场 ·{" "}
            {coverage.reviewed}/{coverage.lines} 行
            {!!coverage.unassigned &&
              " · 未归场 " + coverage.unassigned + " 行"}
            {!!coverage.unbound_speakers &&
              " · 说话人未绑定 " + coverage.unbound_speakers + " 行"}
          </Typeset>
          {filters.queue ? (
            <div className="grid min-w-0 gap-2">
              {missing.map(({ ep, index }) => (
                <div key={ep.id} className="flex flex-wrap items-center gap-2">
                  <Typeset
                    as="span"
                    variant="body"
                    className="min-w-0 flex-1 wrap-anywhere"
                  >
                    {episodeLabel(ep, index)} · 待分场
                  </Typeset>
                  {writable && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => open({ episode: ep.id! })}
                    >
                      核对分场
                    </Button>
                  )}
                </div>
              ))}
              {active?.confirmed_structure_id &&
                writable &&
                !missing.length && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="justify-self-start"
                    onClick={() => open({ episode: active.id! })}
                  >
                    重新分场
                  </Button>
                )}
              {page?.queue?.map((pos) => (
                <Button
                  variant="ghost"
                  key={pos.structure_id + "/" + pos.scene_key}
                  type="button"
                  className="flex h-auto min-w-0 items-center gap-3 rounded-md p-2 text-left text-sm whitespace-normal hover:bg-muted"
                  onClick={() => open({ edit: pos })}
                >
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    {place(pos)}
                  </span>
                  <Typeset as="span" variant="caption">
                    {pos.reason === "context_changed"
                      ? "需复核"
                      : labelOf(failures, pos.reason) ||
                        labelOf(queueStatus, pos.status)}
                  </Typeset>
                </Button>
              ))}
            </div>
          ) : (
            <>
              <Typeset variant="body">
                已确认在场或使用 {page?.visible_scenes} 场 · 声音{" "}
                {page?.voice_scenes} 场 · 提及 {page?.mention_scenes} 场
              </Typeset>
              {!coverage.complete && (
                <Typeset variant="caption">
                  {filters.timeline
                    ? "自动建议不计入已确认场次。"
                    : "还有内容未核对，以下仅列已确认记录。"}
                </Typeset>
              )}
              {!page?.items?.length && (
                <Typeset variant="muted">
                  {filters.timeline
                    ? "当前范围暂无记录。"
                    : "当前范围暂无已确认记录。"}
                </Typeset>
              )}
              {page?.items?.map((item, i) => (
                <article key={i} className="grid min-w-0 gap-1 text-sm">
                  {item.position?.status === "unstructured" ? (
                    <div className="flex items-center gap-2">
                      第 {item.position.episode_no} 集 · 待分场
                      {writable && item.position.episode_id && (
                        <Button
                          variant="link"
                          size="sm"
                          onClick={() =>
                            open({ episode: item.position!.episode_id! })
                          }
                        >
                          核对原文
                        </Button>
                      )}
                    </div>
                  ) : (
                    <Button
                      variant="ghost"
                      type="button"
                      className="h-auto justify-start px-0 text-left font-medium wrap-anywhere whitespace-normal underline-offset-4 hover:underline"
                      onClick={() =>
                        item.position && open({ edit: item.position })
                      }
                    >
                      {place(item.position)}
                    </Button>
                  )}
                  <Typeset className="wrap-anywhere text-muted-foreground">
                    {[
                      item.automatic
                        ? "待核对"
                        : filters.timeline
                          ? "已确认"
                          : "",
                      item.subject?.name,
                      item.polarity === "negative" ? "否定" : "",
                      labelOf(relations, item.relation),
                      item.object?.name,
                      labelOf(narratives, item.narrative),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Typeset>
                  {item.previous &&
                    (item.previous.scene_no === 0 ? (
                      <Typeset variant="caption">
                        前次建议 · 第 {item.previous.episode_no} 集 ·{" "}
                        {item.previous.subject?.name}{" "}
                        {item.previous.polarity === "negative" ? "否定" : ""}
                        {labelOf(relations, item.previous.relation)}
                      </Typeset>
                    ) : (
                      <Button
                        size="sm"
                        variant="link"
                        className="h-auto justify-start px-0 text-left text-xs whitespace-normal"
                        onClick={() => open({ edit: item.previous! })}
                      >
                        前次{item.previous.automatic ? "建议" : "记录"} · 第{" "}
                        {item.previous.episode_no} 集第 {item.previous.scene_no}{" "}
                        场 · {item.previous.subject?.name}{" "}
                        {item.previous.polarity === "negative" ? "否定" : ""}
                        {labelOf(relations, item.previous.relation)}
                      </Button>
                    ))}
                  {item.evidence?.map((e, j) => (
                    <QuoteReply key={j}>「{e.quote?.text}」</QuoteReply>
                  ))}
                </article>
              ))}
            </>
          )}
          {(cursor || page?.next_cursor) && (
            <div className="flex justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                disabled={!cursor}
                onClick={() => setHistory(history.slice(0, -1))}
              >
                上一页
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!page?.next_cursor}
                onClick={() => setHistory([...history, page!.next_cursor!])}
              >
                下一页
              </Button>
            </div>
          )}
        </>
      )}
    </>
  );
}
