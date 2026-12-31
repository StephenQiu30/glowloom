"use client";

import { Typeset } from "@/components/ui/typeset";
import { layoutLine } from "./script-assets";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useState, type ReactNode } from "react";
import { EpisodeTile, type StoryboardEntry } from "./episode-tile";
import { AddEpisode, generateScripts } from "./episode-actions";
import { ListChecks } from "lucide-react";
import useSWR, { useSWRConfig } from "swr";
import {
  createEpisodeStoryboard,
  getAgentEpisodeProduction,
  setAgentEpisodeProduction,
  assembleAgentEpisodeTimeline,
  adoptAgentEpisodeTake,
} from "@/api/agent";
import { ContentState } from "@/components/layout/content-state";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import styles from "./project-workspace.module.css";
import type { Project } from "@/components/projects/project";
import { ShotGeneration } from "./shot-generation";
import { EpisodeTakePicker } from "./episode-take-picker";
import { EpisodeBreakdown } from "./episode-breakdown";
import { assetLabels, projectDefinitions } from "./script-assets";
import {
  resplitScriptEpisodes,
  confirmScriptEpisodeSplit,
  listScriptEpisodes,
} from "@/api/script";
import type { ScriptExcerpt } from "@/components/conversations/use-conversation";
import { isProjectID } from "@/components/projects/project";
import { Clapperboard, Film, Play, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "cn";
import {
  ItemGroup,
  Item,
  ItemContent,
  ItemTitle,
  ItemActions,
} from "@/components/ui/item";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { FieldSet, FieldLegend } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { OptionSelect } from "@/components/ui/option-select";
import { Button } from "@/components/ui/button";
import { RequestError } from "@/lib/request";
import { assembleSample, liveSample, samplePin } from "./episode-sample";
import { useScriptWrite } from "./use-script-write";

const TimelineExport = dynamic(() =>
  import("@/components/canvas-editor/timeline/timeline-export").then(
    (m) => m.TimelineExport,
  ),
);

type Props = {
  storyboard: (episode: API.Episode) => StoryboardEntry;
  createBoard: ReactNode;
  detail: boolean;
  onBack: () => void;
  project: Project;
  selectedEpisode?: string;
  onSelectEpisode: (episode: string, detail?: boolean) => void;
  onOpenCanvas: (episode: string) => void;
  onOpenTimeline: (id: string, episode: string) => void;
  onOpenScript: () => void;
  onOpenSession: (sessionID: string) => void;
  onOpenAssets: () => void;
  onLock: (locked: boolean) => void;
  owner: string;
  projectID: string;
  canvasID: string;
  head: API.ProjectState;
  writable: boolean;
  onChange: () => Promise<unknown>;
  onEpisode: (
    title: string,
    pin: { episode_id: string; continuity: string },
  ) => void;
  onPrepare: (title: string, source: ScriptExcerpt) => void;
};
export function EpisodeProduction(props: Props) {
  const { projectID, head, owner } = props;
  const version = head.adopted_version_id ?? head.draft_version_id;
  const splits = useSWR(
    version ? [owner, projectID, version, "episode-split"] : null,
    () => listScriptEpisodes({ pid: projectID, version_id: version! }),
  );
  const { selectedEpisode, onSelectEpisode, onLock } = props;
  const { mutate } = useSWRConfig();
  const [batch, setBatch] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [initialReview, setInitialReview] = useState<{
    commands: string;
    value: API.SceneTimeline;
  }>();
  const available = useSWR(
    batch
      ? [
          owner,
          projectID,
          version,
          "batch-episodes",
          splits.data?.head?.split_revision,
        ]
      : null,
    async () => {
      const ids: string[] = [];
      for (const ep of splits.data?.episodes ?? []) {
        if (!ep.id || ep.is_delete || ep.project_id !== projectID) continue;
        const plan = await getAgentEpisodeProduction({
          pid: projectID,
          eid: ep.id,
        });
        if (
          plan.episode_id === ep.id &&
          plan.canvas_id === props.canvasID &&
          !plan.needs_review &&
          plan.scenes?.length &&
          plan.scenes.every((s) => !s.deliveries?.length)
        )
          ids.push(ep.id);
      }
      return ids;
    },
  );
  const eligible = available.data ?? [];
  const selected = eligible.filter((id) => chosen.includes(id));
  function generate(ids: string[]) {
    void write.submit(async ({ signal }) => {
      await generateScripts(projectID, ids, signal, (id, data) =>
        mutate([owner, projectID, id, "episode-production"], data, false),
      );
      setBatch(false);
      setChosen([]);
      void available.mutate();
    });
  }
  const editing = props.detail;
  const [sceneLocked, setSceneLocked] = useState(false);
  const write = useScriptWrite();
  useEffect(() => {
    onLock(write.locked || sceneLocked);
    return () => onLock(false);
  }, [onLock, write.locked, sceneLocked]);
  if (!version)
    return (
      <ContentState
        title="尚无分集剧本"
        description="先在剧本页保存本集正文。"
        actions={
          <Button variant="outline" onClick={props.onOpenScript}>
            打开剧本
          </Button>
        }
      />
    );
  if (splits.error)
    return (
      <ContentState
        state="error"
        title="无法读取分集"
        actions={<Button onClick={() => void splits.mutate()}>重试</Button>}
      />
    );
  if (!splits.data)
    return <ContentState state="loading" title="正在读取分集" />;
  const current = splits.data;
  const episodes =
    current.episodes?.filter(
      (e) =>
        e.project_id === projectID &&
        e.split_set_id === current.head?.confirmed_split_set_id &&
        !e.is_delete &&
        isProjectID(e.id),
    ) ?? [];
  const id = episodes.some((e) => e.id === selectedEpisode)
    ? selectedEpisode
    : episodes[0]?.id;
  function review(byHeading = false) {
    const candidate = current.candidate;
    if (!candidate?.id || !candidate.boundaries?.length) return;
    const key = crypto.randomUUID();
    void write.submit(async ({ signal }) => {
      const submit = byHeading
        ? resplitScriptEpisodes
        : confirmScriptEpisodeSplit;
      await submit(
        { pid: projectID },
        {
          expected_revision: head.revision,
          version_id: version,
          expected_split_revision: current.head?.split_revision,
          candidate_set_id: candidate.id,
          ...(byHeading
            ? {}
            : { boundaries: candidate.boundaries, preface: candidate.preface }),
        },
        { signal, headers: { "Idempotency-Key": key } },
      );
      await Promise.all([splits.mutate(), props.onChange()]);
    });
  }
  const activeEpisode = episodes.find((e) => e.id === id);
  if (editing && (!selectedEpisode || selectedEpisode !== activeEpisode?.id))
    return (
      <ContentState
        title="该集已不在当前剧本中"
        actions={<Button onClick={props.onBack}>返回分集列表</Button>}
      />
    );
  return (
    <section className={styles.surface} aria-label="分集视频">
      <header className="flex flex-wrap items-start justify-between gap-4 pb-2">
        <div className="grid gap-1">
          <Typeset as="h2" className="text-2xl font-semibold tracking-tight">
            {editing ? "制作设定" : "分镜"}
          </Typeset>
          <Typeset variant="caption">
            {!editing &&
              (episodes.length > 0
                ? "共 " + episodes.length + " 集"
                : "待确认分集")}
          </Typeset>
        </div>
        {!editing && props.writable && (
          <div className="flex flex-wrap items-center gap-2 self-end">
            {!batch && props.createBoard}
            {episodes.length > 0 && (
              <>
                {!batch && (
                  <AddEpisode
                    pid={projectID}
                    episodes={episodes}
                    head={head}
                    write={write}
                    done={async (id) => {
                      await props.onChange();
                      onSelectEpisode(id);
                    }}
                  />
                )}
                <Button
                  variant="secondary"
                  disabled={write.locked}
                  onClick={() => {
                    setChosen([]);
                    setBatch(!batch);
                  }}
                >
                  {!batch && <ListChecks data-icon="inline-start" />}
                  {batch ? "取消" : "批量"}
                </Button>
                {batch && (
                  <Button
                    variant="secondary"
                    disabled={write.locked || !eligible.length}
                    onClick={() =>
                      setChosen(
                        selected.length === eligible.length ? [] : eligible,
                      )
                    }
                  >
                    {selected.length && selected.length === eligible.length
                      ? "取消全选"
                      : "全选"}
                  </Button>
                )}
                {batch && selected.length > 0 && (
                  <Button
                    disabled={write.locked}
                    onClick={() => generate(selected)}
                  >
                    批量生成脚本
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </header>
      {batch && !available.isLoading && !eligible.length && (
        <Typeset role="status">
          {available.error ? "读取分集失败" : "暂无待生成脚本的分集"}
        </Typeset>
      )}
      {!id && !current.candidate?.boundaries?.length ? (
        <ContentState
          title="暂无可确认的分集"
          actions={
            <Button variant="outline" onClick={props.onOpenScript}>
              查看剧本
            </Button>
          }
        />
      ) : !id ? (
        <>
          <ItemGroup>
            {current.candidate?.boundaries?.map((e) => (
              <Item role="listitem" variant="muted" size="sm" key={e.seq_no}>
                <ItemContent>
                  <ItemTitle>
                    {layoutLine(e.title ?? "")} · {e.span_start! + 1}–
                    {e.span_end} 字
                  </ItemTitle>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
          {current.candidate?.origin !== "rules" && (
            <Button
              className="w-fit"
              variant="outline"
              disabled={!props.writable || write.locked}
              onClick={() => review(true)}
            >
              按正文集标题重新识别
            </Button>
          )}
          {current.candidate?.warnings?.includes(
            "episode_heading_not_found",
          ) && (
            <Typeset role="status">
              未找到独立的集标题，请核对正文中“第1集”等标题是否单独成行。
            </Typeset>
          )}
          <Button
            className="w-fit"
            disabled={
              !props.writable ||
              write.locked ||
              !current.candidate?.boundaries?.length
            }
            onClick={() => review()}
          >
            确认分集
          </Button>
        </>
      ) : (
        <>
          {!editing ? (
            <div
              className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,23rem),1fr))] gap-4"
              aria-label="分集列表"
            >
              {episodes.map((episode, index) => (
                <EpisodeCard
                  key={episode.id}
                  owner={owner}
                  projectID={projectID}
                  canvasID={props.canvasID}
                  episodeID={episode.id!}
                  title={
                    layoutLine(episode.title ?? "") || `第 ${index + 1} 集`
                  }
                  storyboard={props.storyboard(episode)}
                  disabled={sceneLocked || write.locked}
                  onEdit={() => {
                    onSelectEpisode(episode.id!, true);
                  }}
                  batch={batch}
                  writable={props.writable}
                  eligible={eligible.includes(episode.id!)}
                  checked={selected.includes(episode.id!)}
                  toggle={() =>
                    setChosen((prev) =>
                      prev.includes(episode.id!)
                        ? prev.filter((i) => i !== episode.id)
                        : [...prev, episode.id!],
                    )
                  }
                  generate={() => generate([episode.id!])}
                  compose={(plan) => {
                    const eid = episode.id!;
                    const commands = plan.scenes!.map((s) =>
                      s.deliveries?.length === 1
                        ? (s.deliveries[0].command_id ?? "")
                        : "",
                    );
                    if (!commands.every(Boolean) || !plan.continuity) {
                      onSelectEpisode(eid, true);
                      return;
                    }
                    const continuity = plan.continuity;
                    void write.submit(async ({ signal }) => {
                      const value = await assembleAgentEpisodeTimeline(
                        { pid: projectID, eid },
                        { commands, continuity },
                        { signal },
                      );
                      if (
                        value.canvas_id !== props.canvasID ||
                        value.shots?.length !== commands.length * 3
                      )
                        throw new RequestError("invalid_receipt");
                      setInitialReview({
                        commands: JSON.stringify([continuity, commands]),
                        value,
                      });
                      onSelectEpisode(eid, true);
                    });
                  }}
                />
              ))}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={sceneLocked || write.locked}
                  onClick={() => {
                    props.onBack();
                    setInitialReview(undefined);
                  }}
                >
                  返回分集列表
                </Button>
                <Typeset as="h3">
                  {layoutLine(activeEpisode?.title ?? "")}
                </Typeset>
              </div>
              <EpisodeWorkspace
                key={id}
                {...props}
                episode={id}
                initialReview={initialReview}
                currentEpisode={activeEpisode!}
                onLock={setSceneLocked}
              />
            </>
          )}
        </>
      )}
      <WriteError write={write} />
    </section>
  );
}

function EpisodeCard({
  storyboard,
  owner,
  projectID,
  canvasID,
  episodeID,
  title,
  disabled,
  onEdit,
  batch,
  eligible,
  checked,
  toggle,
  generate,
  compose,
  writable,
}: {
  owner: string;
  projectID: string;
  canvasID: string;
  episodeID: string;
  title: string;
  disabled: boolean;
  onEdit: () => void;
  batch: boolean;
  eligible: boolean;
  checked: boolean;
  toggle: () => void;
  generate: () => void;
  storyboard: StoryboardEntry;
  compose: (plan: API.EpisodeProduction) => void;
  writable: boolean;
}) {
  const { data, error } = useSWR(
    [owner, projectID, episodeID, "episode-production"],
    async () => {
      const plan = await getAgentEpisodeProduction({
        pid: projectID,
        eid: episodeID,
      });
      if (
        plan.episode_id !== episodeID ||
        plan.canvas_id !== canvasID ||
        !plan.scenes?.length
      )
        throw new RequestError("invalid_receipt");
      return plan;
    },
  );
  const ready =
    data?.scenes?.filter((scene) => scene.deliveries?.length).length ?? 0;
  const count = (kind: string) =>
    data?.definitions?.filter((d) => d.kind === kind).length ?? 0;
  const tile = batch ? undefined : storyboard.tile;
  const status = error
    ? "读取失败"
    : !data
      ? "读取中"
      : ready === data.scenes?.length
        ? "分镜已完成"
        : ready
          ? "制作中"
          : "待生成";
  return (
    <EpisodeTile
      title={tile?.title ?? title}
      status={tile?.status ?? status}
      cover={tile?.cover ?? <Play />}
      summary={
        tile?.summary ??
        (data && (
          <>
            角色 {count("character")} · 场景 {count("location")} · 分镜 {ready}/
            {data.scenes?.length}
          </>
        ))
      }
      menu={tile?.menu}
      disabled={disabled || (batch ? !eligible : !!tile?.disabled)}
      onOpen={batch ? toggle : (tile?.onOpen ?? onEdit)}
    >
      {batch ? (
        eligible && (
          <Label>
            <Checkbox
              aria-label={title}
              checked={checked}
              onCheckedChange={toggle}
              disabled={disabled}
            />
            {title}
          </Label>
        )
      ) : (
        <>
          {storyboard.create}
          {!tile && !ready && writable && (
            <Button
              size="sm"
              disabled={disabled || !data || data.needs_review}
              onClick={generate}
            >
              生成脚本
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={onEdit}
          >
            制作设定
          </Button>
          {tile && (
            <Button
              size="sm"
              variant="secondary"
              disabled={disabled || tile.disabled}
              onClick={tile.onOpen}
            >
              编辑
            </Button>
          )}
          {data && ready > 0 && ready === data.scenes?.length && (
            <Button
              size="sm"
              disabled={disabled || !writable}
              onClick={() => compose(data)}
            >
              合成全集
            </Button>
          )}
        </>
      )}
    </EpisodeTile>
  );
}

function WriteError({ write }: { write: ReturnType<typeof useScriptWrite> }) {
  return write.error ? (
    <FeedbackToast
      message={write.error}
      action={
        write.unknown
          ? {
              label: "重试原操作",
              onClick: () => {
                if (!write.pending) void write.submit();
              },
            }
          : undefined
      }
    />
  ) : null;
}

function EpisodeWorkspace({
  initialReview,
  owner,
  projectID,
  canvasID,
  episode,
  currentEpisode,
  project,
  writable,
  onPrepare,
  onEpisode,
  onLock,
  onOpenTimeline,
  onOpenAssets,
  onOpenSession,
}: Props & {
  initialReview?: { commands: string; value: API.SceneTimeline };
  episode: string;
  currentEpisode: API.Episode;
}) {
  const params = { pid: projectID, eid: episode };
  const plan = useSWR(
    [owner, projectID, episode, "episode-production"],
    async () => {
      const v = await getAgentEpisodeProduction(params);
      if (
        v.episode_id !== episode ||
        v.canvas_id !== canvasID ||
        !v.scenes?.length
      )
        throw new RequestError("invalid_receipt");
      return v;
    },
  );
  const assets = useSWR([owner, projectID, "episode-definitions"], async () => {
    const groups = await Promise.all(
      (["character", "location", "prop"] as const).map(async (kind) => {
        const entries = await projectDefinitions(projectID, kind);
        return entries.flatMap((e) =>
          e.head?.project_id === projectID &&
          isProjectID(e.head.id) &&
          isProjectID(e.head.confirmed_version_id)
            ? [
                {
                  kind,
                  entry_id: e.head.id,
                  version_id: e.head.confirmed_version_id,
                  name: e.name,
                },
              ]
            : [],
        );
      }),
    );
    return groups.flat();
  });
  const [selected, setSelected] = useState<API.EpisodeReference[]>();
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [review, setReview] = useState<
    | {
        commands: string;
        value: API.SceneTimeline;
      }
    | undefined
  >(initialReview);
  const [sampling, setSampling] = useState<{
    source: string;
    pins: API.EpisodeSampleShot[];
    cut?: API.SceneTimeline;
  }>();
  const write = useScriptWrite();
  useEffect(() => {
    onLock(write.locked);
    return () => onLock(false);
  }, [onLock, write.locked]);
  const data = plan.data;
  if (plan.error || assets.error)
    return (
      <ContentState
        state="error"
        title="无法读取整集或制作资产"
        actions={
          <Button
            onClick={() => void Promise.all([plan.mutate(), assets.mutate()])}
          >
            重试
          </Button>
        }
      />
    );
  if (!data || !assets.data)
    return <ContentState state="loading" title="正在读取本集场次" />;
  const refs = selected ?? (data.needs_review ? [] : data.definitions) ?? [];
  const storyboardComplete = Boolean(
    data.scenes?.length && data.scenes.every((s) => s.deliveries?.length),
  );
  const commands = (data.scenes ?? []).map(
    (s, i) =>
      choices[i] ??
      (s.deliveries?.length === 1 ? s.deliveries[0].command_id : "") ??
      "",
  );
  const fingerprint = JSON.stringify([data.continuity, commands]);
  const preview = review?.commands === fingerprint ? review.value : undefined;
  const sample = liveSample(
    preview?.shots ?? [],
    sampling?.source === fingerprint ? sampling.pins : [],
  );
  const cut = sample.length === 2 ? sampling?.cut : undefined;
  const createSample = () => {
    if (!data.continuity || sample.length !== 2) return;
    const input = { sample, continuity: data.continuity, commands };
    void write.submit(async ({ signal }) => {
      const cut = await assembleSample(params, input, canvasID, signal);
      setSampling({ source: fingerprint, pins: sample, cut });
    });
  };
  function adopt() {
    if (!data) return;
    void write.submit(async ({ signal }) => {
      const saved = await setAgentEpisodeProduction(
        params,
        {
          expected_revision: data.revision,
          references: refs.map(
            ({ entry_id, version_id, kind, image_id, image_revision }) => ({
              image_id,
              image_revision,
              entry_id,
              version_id,
              kind,
            }),
          ),
        },
        { signal },
      );
      if (
        saved.episode_id !== episode ||
        saved.canvas_id !== canvasID ||
        !saved.continuity
      )
        throw new RequestError("invalid_receipt");
      await plan.mutate(saved, false);
      setSelected(undefined);
      setChoices({});
      setReview(undefined);
    });
  }
  function assemble(digest?: string) {
    if (!data?.continuity) return;
    const continuity = data.continuity;
    void write.submit(async ({ signal }) => {
      const out = await assembleAgentEpisodeTimeline(
        params,
        { continuity, commands, digest },
        { signal },
      );
      if (
        out.canvas_id !== canvasID ||
        !out.episode_title ||
        out.shots?.length !== commands.length * 3 ||
        (digest &&
          (out.digest !== digest || !isProjectID(out.timeline_node_id)))
      )
        throw new RequestError("invalid_receipt");
      setReview({ commands: fingerprint, value: out });
    });
  }
  return (
    <div className="flex flex-col gap-5">
      <Card className="rounded-2xl border-0 bg-card shadow-none">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/40 pb-4">
          <div className="flex items-center gap-2.5">
            <CardTitle className="text-base">本集设定</CardTitle>
            <Badge variant="secondary" className="font-normal">
              已选 {refs.length} / {assets.data.length}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!assets.data.length && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={write.locked}
                onClick={onOpenAssets}
              >
                查看制作资产库
              </Button>
            )}
            <Button
              size="sm"
              onClick={adopt}
              disabled={
                !writable ||
                write.locked ||
                (Boolean(data.continuity) && !selected)
              }
            >
              采用本集设定
            </Button>
          </div>
        </CardHeader>
        <CardContent className="grid gap-4 pt-4">
          {writable && (
            <EpisodeBreakdown
              episode={currentEpisode}
              owner={owner}
              write={write}
              onSaved={async (added) => {
                await assets.mutate();
                setSelected([
                  ...refs,
                  ...added.filter(
                    (a) => !refs.some((r) => r.entry_id === a.entry_id),
                  ),
                ]);
              }}
            />
          )}
          <FieldSet className="grid gap-3" disabled={!writable || write.locked}>
            <FieldLegend className="sr-only">本集设定</FieldLegend>
            {data.needs_review && (
              <Alert>
                <AlertDescription>
                  本集分场、设定或参考图可能有变更，请核对后重新采用。
                </AlertDescription>
              </Alert>
            )}
            {assets.data.length > 0 ? (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {assets.data.map((ref) => {
                  const picked = refs.find((x) => x.entry_id === ref.entry_id);
                  const checked = Boolean(
                    picked && picked.version_id === ref.version_id,
                  );
                  return (
                    <div
                      key={ref.entry_id}
                      className={cn(
                        "flex min-h-12 flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 transition-colors",
                        checked
                          ? "border-primary/30 bg-accent/40"
                          : "border-border/50 bg-muted/30 hover:bg-accent/30",
                      )}
                    >
                      <Label className="flex cursor-pointer items-center gap-2.5 font-normal">
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(isChecked) =>
                            setSelected([
                              ...refs.filter(
                                (x) => x.entry_id !== ref.entry_id,
                              ),
                              ...(isChecked === true ? [ref] : []),
                            ])
                          }
                        />
                        <Badge
                          variant="secondary"
                          className="shrink-0 font-normal"
                        >
                          {assetLabels[ref.kind]}
                        </Badge>
                        <Typeset
                          as="span"
                          className="font-medium text-foreground"
                        >
                          {ref.name}
                        </Typeset>
                      </Label>
                      {picked && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <EpisodeTakePicker
                            title={ref.name ?? ""}
                            kind="image"
                            owner={owner}
                            projectID={projectID}
                            disabled={!writable || write.locked}
                            onAdopt={(image_id, image_revision) =>
                              setSelected(
                                refs.map((x) =>
                                  x.entry_id === ref.entry_id
                                    ? { ...x, image_id, image_revision }
                                    : x,
                                ),
                              )
                            }
                          />
                          {picked.image_id && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setSelected(
                                  refs.map((x) =>
                                    x.entry_id === ref.entry_id
                                      ? {
                                          ...x,
                                          image_id: undefined,
                                          image_revision: undefined,
                                        }
                                      : x,
                                  ),
                                )
                              }
                            >
                              移除参考图
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <Typeset variant="muted">
                暂无已确认资产。可先按原稿制作文字分镜。
              </Typeset>
            )}
          </FieldSet>
          {(selected || (!data.continuity && writable)) && (
            <Typeset variant="caption" role="status">
              {data.needs_review
                ? "设定已变化，请核对后重新采用。"
                : "点击「采用本集设定」确认分场后，即可制作分镜。"}
            </Typeset>
          )}
        </CardContent>
      </Card>

      <Card className="rounded-2xl border-0 bg-card shadow-none">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/40 pb-4">
          <div className="flex items-center gap-2.5">
            <CardTitle className="text-base">分场分镜</CardTitle>
            <Badge variant="secondary" className="font-normal">
              {storyboardComplete
                ? "整集分镜已完成"
                : `共 ${data.scenes?.length ?? 0} 场`}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={write.locked}
              onClick={() => {
                setReview(undefined);
                void plan.mutate();
              }}
            >
              <RefreshCw data-icon="inline-start" />
              刷新分场进度
            </Button>
            <Button
              variant={storyboardComplete ? "secondary" : "default"}
              size="sm"
              disabled={
                !writable ||
                write.locked ||
                !!selected ||
                !data.continuity ||
                storyboardComplete
              }
              onClick={() => {
                if (data.continuity)
                  onEpisode(layoutLine(data.title ?? "") || "本集", {
                    episode_id: episode,
                    continuity: data.continuity,
                  });
              }}
            >
              {storyboardComplete
                ? "整集分镜已完成"
                : data.scenes?.some((s) => s.deliveries?.length)
                  ? "继续整集分镜"
                  : "制作整集分镜"}
            </Button>
            {writable && !storyboardComplete && (
              <Button
                variant="outline"
                size="sm"
                disabled={write.locked || !data.continuity || !!selected}
                onClick={() => {
                  const continuity = data.continuity!;
                  void write.submit(async ({ signal }) => {
                    for (const [scene, row] of (data.scenes ?? []).entries()) {
                      if (row.deliveries?.length) continue;
                      const updated = await createEpisodeStoryboard(
                        params,
                        { continuity, scene },
                        { signal },
                      );
                      if (
                        updated.episode_id !== episode ||
                        updated.continuity !== continuity ||
                        !updated.scenes?.[scene]?.deliveries?.length
                      )
                        throw new RequestError("invalid_receipt");
                      await plan.mutate(updated, false);
                    }
                  });
                }}
              >
                生成基础分镜
              </Button>
            )}
            <Button
              size="sm"
              disabled={
                !writable ||
                write.locked ||
                !data.continuity ||
                !!selected ||
                !commands.every(Boolean)
              }
              onClick={() => assemble()}
            >
              核对整集素材
            </Button>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          <ItemGroup className="grid gap-3 md:grid-cols-2">
            {data.scenes?.map((scene, i) => {
              const src = scene.source;
              const delivery = scene.deliveries?.find(
                (d) => d.command_id === commands[i],
              );
              return (
                <div
                  role="listitem"
                  key={`${src?.source_id}/${src?.start}`}
                  className="group flex gap-3.5 rounded-2xl bg-muted/35 p-3.5 transition-colors hover:bg-accent/40"
                >
                  <div className="flex h-24 w-20 shrink-0 items-center justify-center rounded-xl bg-background/60 text-muted-foreground transition-colors group-hover:bg-background/80">
                    <Film className="size-5 opacity-70" />
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col justify-between gap-3">
                    <div className="min-w-0">
                      <Badge
                        variant="secondary"
                        className="mb-1.5 text-[11px] font-normal"
                      >
                        {delivery?.shot_titles?.length
                          ? `${delivery.shot_titles.length} 镜`
                          : "待生成"}
                      </Badge>
                      <Typeset
                        variant="label"
                        className="truncate text-foreground"
                      >
                        第 {i + 1} 场 · {scene.title}
                      </Typeset>
                    </div>
                    <ItemActions className="flex-wrap justify-end">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={
                          !writable ||
                          write.locked ||
                          !!selected ||
                          !data.continuity ||
                          !src
                        }
                        onClick={() => {
                          if (
                            src &&
                            isProjectID(src.version_id) &&
                            isProjectID(src.source_id) &&
                            isProjectID(src.lineage_id) &&
                            src.episode_id === episode &&
                            src.continuity === data.continuity &&
                            src.start !== undefined &&
                            src.end !== undefined
                          )
                            onPrepare(scene.title ?? "", {
                              ...src,
                              version_id: src.version_id,
                              source_id: src.source_id,
                              lineage_id: src.lineage_id,
                              start: src.start,
                              end: src.end,
                            });
                        }}
                      >
                        {scene.deliveries?.length
                          ? "重做本场分镜"
                          : "制作本场分镜"}
                      </Button>
                      {(scene.deliveries?.length ?? 0) > 1 && (
                        <OptionSelect
                          label="采用分镜"
                          size="sm"
                          disabled={write.locked}
                          value={commands[i]}
                          options={[
                            { value: "", label: "选择本场版本" },
                            ...(scene.deliveries ?? []).flatMap(
                              (delivery, index) =>
                                delivery.command_id
                                  ? [
                                      {
                                        value: delivery.command_id,
                                        label: `第 ${index + 1} 版`,
                                      },
                                    ]
                                  : [],
                            ),
                          ]}
                          onValueChange={(value) =>
                            setChoices({ ...choices, [i]: value })
                          }
                        />
                      )}
                      {isProjectID(delivery?.first_node_id) ? (
                        <Button asChild size="sm">
                          <Link
                            href={`/canvas?${new URLSearchParams({ project_id: projectID, canvas_id: canvasID, node_id: delivery.first_node_id })}`}
                          >
                            打开本场分镜
                          </Link>
                        </Button>
                      ) : isProjectID(delivery?.session_id) ? (
                        <Button asChild size="sm">
                          <Link
                            href={`/short-drama/${projectID}?tab=create&session=${delivery.session_id}`}
                            onNavigate={(event) => {
                              event.preventDefault();
                              if (!write.locked)
                                onOpenSession(delivery.session_id!);
                            }}
                          >
                            查看分镜会话
                          </Link>
                        </Button>
                      ) : null}
                    </ItemActions>
                  </div>
                </div>
              );
            })}
          </ItemGroup>
        </CardContent>
      </Card>
      {preview && (
        <Card
          className="-order-1 rounded-2xl border-0 bg-card shadow-none"
          aria-label="整集素材与时间线"
        >
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 border-b border-border/40 pb-4">
            <div className="flex items-center gap-2.5">
              <Clapperboard className="size-4 text-muted-foreground" />
              <CardTitle className="text-base">镜头视频</CardTitle>
              <Badge variant="secondary" className="font-normal">
                {preview.shots?.filter((shot) => shot.status === "ready")
                  .length ?? 0}
                /{preview.shots?.length ?? 0} 已采用
              </Badge>
            </div>
            {preview.timeline_node_id ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild variant="secondary" size="sm">
                  <Link
                    href={`/short-drama/${projectID}?${new URLSearchParams({ tab: "edit", episode, node: preview.timeline_node_id })}`}
                    onClick={(event) => {
                      if (
                        event.metaKey ||
                        event.ctrlKey ||
                        event.shiftKey ||
                        event.altKey
                      )
                        return;
                      event.preventDefault();
                      if (!write.locked)
                        onOpenTimeline(preview.timeline_node_id!, episode);
                    }}
                  >
                    打开整集时间线
                  </Link>
                </Button>
                {preview.export_revision && data.continuity ? (
                  <TimelineExport
                    prepare={async (nodeID) => {
                      const fresh = await assembleAgentEpisodeTimeline(params, {
                        continuity: data.continuity!,
                        commands,
                      });
                      if (
                        fresh.timeline_node_id !== nodeID ||
                        fresh.digest !== preview.digest ||
                        fresh.export_revision !== preview.export_revision ||
                        !fresh.export_revision
                      )
                        throw new Error("剪辑或采用素材已变化，请重新核对整集");
                      return {
                        canvas_id: canvasID,
                        node_id: nodeID,
                        revision: fresh.export_revision,
                      };
                    }}
                    nodeID={preview.timeline_node_id}
                    canvasID={canvasID}
                    projectID={projectID}
                    disabled={!writable}
                    localDeliveryOnly
                    hasVisual
                    aspectRatio={preview.aspect_ratio ?? ""}
                    nodeTitle={layoutLine(data.title ?? "") || "本集"}
                  />
                ) : (
                  <Typeset as="span" variant="caption">
                    请在时间线补齐全部已采用镜头，再核对整集。
                  </Typeset>
                )}
              </div>
            ) : (
              preview.digest && (
                <Button
                  size="sm"
                  disabled={write.locked || !writable}
                  onClick={() => assemble(preview.digest)}
                >
                  创建整集时间线
                </Button>
              )
            )}
          </CardHeader>
          <CardContent className="pt-4">
            {writable && sample.length > 0 && (
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={write.locked}
                  onClick={() => setSampling(undefined)}
                >
                  取消选择 · {sample.length}/2
                </Button>
                {cut?.timeline_node_id ? (
                  <>
                    <Button
                      size="sm"
                      disabled={write.locked}
                      onClick={() =>
                        onOpenTimeline(cut.timeline_node_id!, episode)
                      }
                    >
                      打开样片时间线
                    </Button>
                    {cut.export_revision && data.continuity && (
                      <TimelineExport
                        prepare={async (nodeID) => {
                          const fresh = await assembleSample(
                            params,
                            {
                              commands,
                              continuity: data.continuity!,
                              sample,
                            },
                            canvasID,
                            undefined,
                            "check",
                          );
                          if (
                            fresh.timeline_node_id !== nodeID ||
                            !fresh.export_revision ||
                            fresh.export_revision !== cut.export_revision ||
                            fresh.digest !== cut.digest
                          )
                            throw new Error("样片或采用素材已变化，请重新核对");
                          return {
                            canvas_id: canvasID,
                            node_id: nodeID,
                            revision: fresh.export_revision,
                          };
                        }}
                        projectID={projectID}
                        canvasID={canvasID}
                        nodeID={cut.timeline_node_id}
                        nodeTitle={cut.episode_title}
                        hasVisual
                        localDeliveryOnly
                        disabled={write.locked}
                        aspectRatio={cut.aspect_ratio ?? ""}
                      />
                    )}
                  </>
                ) : (
                  <Button
                    size="sm"
                    disabled={write.locked || !!selected || sample.length !== 2}
                    onClick={createSample}
                  >
                    制作两镜样片
                  </Button>
                )}
              </div>
            )}
            <ItemGroup className="grid gap-2.5">
              {preview.shots?.map((s, i) => {
                const pin = samplePin(s);
                const picked = sample.some((p) => p.node_id === s.node_id);
                const adoptTake = async (asset: string, revision: number) => {
                  const node = s.node_id;
                  const continuity = data.continuity;
                  const digest = s.shot_digest;
                  if (!node || !continuity || !digest) return false;
                  return write.submit(async ({ signal }) => {
                    await adoptAgentEpisodeTake(
                      params,
                      {
                        continuity,
                        command_id: commands[Math.floor(i / 3)]!,
                        node_id: node,
                        asset_id: asset,
                        revision,
                        previous_asset_id: s.asset_id,
                        previous_revision: s.revision,
                        shot_digest: digest,
                      },
                      { signal },
                    );
                    const value = await assembleAgentEpisodeTimeline(
                      params,
                      { continuity, commands },
                      { signal },
                    );
                    setReview({ commands: fingerprint, value });
                  });
                };
                return (
                  <div
                    role="listitem"
                    key={s.node_id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/35 px-3.5 py-2.5 transition-colors hover:bg-accent/40"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      {writable && pin && (
                        <Checkbox
                          aria-label={
                            "选入两镜样片 · 第 " + (i + 1) + " 镜 " + s.title
                          }
                          checked={picked}
                          disabled={
                            write.locked ||
                            !!selected ||
                            (!picked && sample.length >= 2)
                          }
                          onCheckedChange={(v) =>
                            setSampling({
                              source: fingerprint,
                              pins:
                                v === true
                                  ? [...sample, pin]
                                  : sample.filter(
                                      (p) => p.node_id !== s.node_id,
                                    ),
                            })
                          }
                        />
                      )}
                      <Typeset
                        as="span"
                        variant="label"
                        className="text-foreground"
                      >
                        第 {Math.floor(i / 3) + 1} 场 · {s.title}
                      </Typeset>
                      <Badge
                        variant={
                          s.status === "ready"
                            ? "secondary"
                            : s.status === "stale_asset"
                              ? "destructive"
                              : "outline"
                        }
                        className="font-normal"
                      >
                        {s.status === "ready"
                          ? `已采用 · ${(s.duration_ms ?? 0) / 1000} 秒`
                          : s.status === "needs_review"
                            ? "待复核"
                            : s.status === "stale_asset"
                              ? "素材已换版"
                              : "待采用视频"}
                      </Badge>
                    </div>
                    {writable && s.node_id && s.shot_digest && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {s.status === "needs_review" &&
                          s.shot_digest &&
                          s.asset_id &&
                          s.revision && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              disabled={write.locked || !!selected}
                              onClick={() =>
                                void adoptTake(s.asset_id!, s.revision!)
                              }
                            >
                              保留原视频
                            </Button>
                          )}
                        {s.prompt && (
                          <ShotGeneration
                            project={project}
                            taskScope={`${owner}/${data.continuity}/${s.node_id}`}
                            title={s.title ?? "分镜"}
                            prompt={[
                              s.prompt,
                              ...(data.definitions ?? []).map((d) =>
                                [d.name, d.description]
                                  .filter(Boolean)
                                  .join(" · "),
                              ),
                            ].join("\n")}
                            disabled={write.locked || !!selected}
                            onAdopt={adoptTake}
                          />
                        )}
                        <EpisodeTakePicker
                          projectID={projectID}
                          owner={owner}
                          disabled={write.locked || !!selected}
                          title={s.title ?? ""}
                          onAdopt={adoptTake}
                        />
                      </div>
                    )}
                    {s.status === "needs_review" && (
                      <Typeset
                        variant="caption"
                        className="basis-full break-words whitespace-pre-wrap"
                      >
                        请核对分镜和原视频。保留原视频将沿用已有剪辑与字幕。
                        {s.prompt && "\n" + s.prompt}
                      </Typeset>
                    )}
                  </div>
                );
              })}
            </ItemGroup>
          </CardContent>
        </Card>
      )}
      <WriteError write={write} />
    </div>
  );
}
