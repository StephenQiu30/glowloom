"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import useSWR from "swr";
import {
  createEpisodeStoryboard,
  getAgentEpisodeProduction,
  setAgentEpisodeProduction,
  assembleAgentEpisodeTimeline,
  adoptAgentEpisodeTake,
} from "@/api/agent";
import { ContentState } from "@/components/layout/content-state";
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
import { Clapperboard, Film, LayoutGrid, Play, RefreshCw } from "lucide-react";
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
import { useScriptWrite } from "./use-script-write";

const TimelineExport = dynamic(() =>
  import("@/components/canvas-editor/timeline/timeline-export").then(
    (m) => m.TimelineExport,
  ),
);

type Props = {
  project: Project;
  selectedEpisode?: string;
  onSelectEpisode: (episode: string) => void;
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
  return (
    <section className={styles.surface} aria-label="分集视频">
      <header className="flex flex-wrap items-start justify-between gap-4 pb-2">
        <div className="grid gap-1">
          <h2 className="text-2xl font-semibold tracking-tight">分集视频</h2>
          <p className="text-xs text-muted-foreground">
            {episodes.length > 0
              ? `共 ${episodes.length} 集${activeEpisode?.title ? ` · 当前：${activeEpisode.title}` : ""}`
              : "按集管理设定、分场分镜与镜头成片"}
          </p>
        </div>
        {id && (
          <div className="flex flex-wrap items-center gap-2">
            <OptionSelect
              label="分集"
              value={id}
              options={episodes.flatMap((episode) =>
                episode.id
                  ? [
                      {
                        value: episode.id,
                        label: episode.title || "未命名分集",
                      },
                    ]
                  : [],
              )}
              disabled={sceneLocked || write.locked}
              onValueChange={onSelectEpisode}
            />
            <Button
              variant="secondary"
              size="sm"
              disabled={sceneLocked || write.locked}
              onClick={() => props.onOpenCanvas(id)}
            >
              <LayoutGrid data-icon="inline-start" />
              打开项目画布
            </Button>
          </div>
        )}
      </header>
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
                    {e.title} · {e.span_start! + 1}–{e.span_end} 字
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
            <p role="status">
              未找到独立的集标题，请核对正文中“第1集”等标题是否单独成行。
            </p>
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
          {episodes.length > 1 && (
            <div
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
              aria-label="分集列表"
            >
              {episodes.map((ep, index) => {
                const isActive = ep.id === id;
                return (
                  <Button
                    key={ep.id}
                    type="button"
                    variant="ghost"
                    disabled={sceneLocked || write.locked}
                    onClick={() => ep.id && onSelectEpisode(ep.id)}
                    className={cn(
                      "group h-auto justify-start gap-3.5 rounded-2xl p-3 text-left font-normal transition-colors",
                      isActive
                        ? "bg-card ring-1 ring-primary/40 hover:bg-card"
                        : "bg-card/60 hover:bg-card",
                    )}
                  >
                    <div className="flex h-16 w-14 shrink-0 items-center justify-center rounded-xl bg-muted/60 text-muted-foreground transition-colors group-hover:bg-accent">
                      <Play className="size-4 opacity-70" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <Badge
                        variant={isActive ? "default" : "secondary"}
                        className="mb-1.5 text-[11px] font-normal"
                      >
                        {isActive ? "当前制作" : `第 ${index + 1} 集`}
                      </Badge>
                      <p className="truncate text-sm font-medium text-foreground">
                        {ep.title || `第 ${index + 1} 集`}
                      </p>
                    </div>
                  </Button>
                );
              })}
            </div>
          )}
          <EpisodeWorkspace
            key={id}
            {...props}
            episode={id}
            currentEpisode={activeEpisode!}
            onLock={setSceneLocked}
          />
        </>
      )}
      <WriteError write={write} />
    </section>
  );
}

function WriteError({ write }: { write: ReturnType<typeof useScriptWrite> }) {
  return write.error ? (
    <Alert>
      <AlertDescription>
        {write.error}{" "}
        {write.unknown && (
          <Button onClick={() => void write.submit()} disabled={write.pending}>
            重试原操作
          </Button>
        )}
      </AlertDescription>
    </Alert>
  ) : null;
}

function EpisodeWorkspace({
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
}: Props & { episode: string; currentEpisode: API.Episode }) {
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
  const [review, setReview] = useState<{
    commands: string;
    value: API.SceneTimeline;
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
    <div className="grid gap-5">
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
                  本集设定已撤回或参考图已换版，请重新选择后采用。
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
                        <span className="font-medium text-foreground">
                          {ref.name}
                        </span>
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
              <p className="text-sm text-muted-foreground">
                暂无已确认的角色、场景或道具设定，可点击上方「剧本资产拆解」自动提取。
              </p>
            )}
          </FieldSet>
          {selected && (
            <p role="status" className="text-xs text-muted-foreground">
              请先采用本集设定，再继续制作。
            </p>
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
                  onEpisode(data.title ?? "本集", {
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
                      <p className="truncate text-sm font-medium text-foreground">
                        第 {i + 1} 场 · {scene.title}
                      </p>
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
          className="rounded-2xl border-0 bg-card shadow-none"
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
                    client={{
                      prepareTimeline: async (nodeID) => {
                        const fresh = await assembleAgentEpisodeTimeline(
                          params,
                          {
                            continuity: data.continuity!,
                            commands,
                          },
                        );
                        if (
                          fresh.timeline_node_id !== nodeID ||
                          fresh.digest !== preview.digest ||
                          fresh.export_revision !== preview.export_revision ||
                          !fresh.export_revision
                        )
                          throw new Error(
                            "剪辑或采用素材已变化，请重新核对整集",
                          );
                        return {
                          canvas_id: canvasID,
                          node_id: nodeID,
                          revision: fresh.export_revision,
                        };
                      },
                    }}
                    nodeID={preview.timeline_node_id}
                    canvasID={canvasID}
                    projectID={projectID}
                    disabled={!writable}
                    localDeliveryOnly
                    hasVisual
                    aspectRatio={preview.aspect_ratio ?? ""}
                    nodeTitle={data.title}
                  />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    请在时间线补齐全部已采用镜头，再核对整集。
                  </span>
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
            <ItemGroup className="grid gap-2.5">
              {preview.shots?.map((s, i) => {
                const adoptTake = async (asset: string, revision: number) => {
                  const node = s.node_id;
                  const continuity = data.continuity;
                  if (!node || !continuity) return false;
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
                      <span className="text-sm font-medium text-foreground">
                        第 {Math.floor(i / 3) + 1} 场 · {s.title}
                      </span>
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
                          : s.status === "stale_asset"
                            ? "素材已换版"
                            : "待采用视频"}
                      </Badge>
                    </div>
                    {writable && s.node_id && (
                      <div className="flex flex-wrap items-center gap-1.5">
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
