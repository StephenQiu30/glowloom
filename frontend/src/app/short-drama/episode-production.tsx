"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useState } from "react";
import useSWR from "swr";
import {
  getAgentEpisodeProduction,
  setAgentEpisodeProduction,
  assembleAgentEpisodeTimeline,
  adoptAgentEpisodeTake,
} from "@/api/agent";
import { EpisodeTakePicker } from "./episode-take-picker";
import { listBibleEntries } from "@/api/bible";
import { confirmScriptEpisodeSplit, listScriptEpisodes } from "@/api/script";
import type { ScriptExcerpt } from "@/components/conversations/use-conversation";
import { isProjectID } from "@/components/projects/project";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldSet, FieldLegend } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { RequestError } from "@/lib/request";
import { useScriptWrite } from "./use-script-write";

const TimelineExport = dynamic(() =>
  import("@/components/canvas-editor/timeline/timeline-export").then(
    (m) => m.TimelineExport,
  ),
);

type Props = {
  initialEpisode?: string;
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
  const [selected, setSelected] = useState(props.initialEpisode ?? "");
  const write = useScriptWrite();
  if (!version) return <p>先在剧本页保存本集正文。</p>;
  if (splits.error)
    return (
      <p role="alert">
        无法读取分集。<Button onClick={() => void splits.mutate()}>重试</Button>
      </p>
    );
  if (!splits.data) return <p role="status">正在读取分集…</p>;
  const current = splits.data;
  const episodes =
    current.episodes?.filter(
      (e) =>
        e.project_id === projectID &&
        e.split_set_id === current.head?.confirmed_split_set_id &&
        !e.is_delete &&
        isProjectID(e.id),
    ) ?? [];
  const id = episodes.some((e) => e.id === selected)
    ? selected
    : episodes[0]?.id;
  function confirm() {
    const candidate = current.candidate;
    if (!candidate?.id || !candidate.boundaries?.length) return;
    const key = crypto.randomUUID();
    void write.submit(async ({ signal }) => {
      await confirmScriptEpisodeSplit(
        { pid: projectID },
        {
          expected_revision: head.revision,
          version_id: version,
          expected_split_revision: current.head?.split_revision,
          candidate_set_id: candidate.id,
          boundaries: candidate.boundaries,
          preface: candidate.preface,
        },
        { signal, headers: { "Idempotency-Key": key } },
      );
      await Promise.all([splits.mutate(), props.onChange()]);
    });
  }
  return (
    <section className="grid gap-4" aria-label="整集制作">
      {!id ? (
        <>
          <ol>
            {current.candidate?.boundaries?.map((e) => (
              <li key={e.seq_no}>
                {e.title} · {e.span_start! + 1}–{e.span_end} 字
              </li>
            ))}
          </ol>
          <Button
            className="w-fit"
            disabled={
              !props.writable ||
              write.locked ||
              !current.candidate?.boundaries?.length
            }
            onClick={confirm}
          >
            确认分集
          </Button>
        </>
      ) : (
        <>
          <Label>
            分集{" "}
            <NativeSelect
              value={id}
              onChange={(e) => setSelected(e.target.value)}
            >
              {episodes.map((e) => (
                <NativeSelectOption key={e.id} value={e.id}>
                  {e.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          <EpisodeWorkspace key={id} {...props} episode={id} />
        </>
      )}
      <WriteError write={write} />
    </section>
  );
}

function WriteError({ write }: { write: ReturnType<typeof useScriptWrite> }) {
  return write.error ? (
    <p role="alert">
      {write.error}{" "}
      {write.unknown && (
        <Button onClick={() => void write.submit()} disabled={write.pending}>
          重试原操作
        </Button>
      )}
    </p>
  ) : null;
}

function EpisodeWorkspace({
  owner,
  projectID,
  canvasID,
  episode,
  writable,
  onPrepare,
  onEpisode,
}: Props & { episode: string }) {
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
      (["character", "prop"] as const).map(async (kind) => {
        const page = await listBibleEntries({ pid: projectID, kind });
        return (page.entries ?? []).flatMap((e) =>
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
  const data = plan.data;
  if (plan.error || assets.error)
    return (
      <p role="alert">
        无法读取整集或制作资产。
        <Button
          onClick={() => void Promise.all([plan.mutate(), assets.mutate()])}
        >
          重试
        </Button>
      </p>
    );
  if (!data || !assets.data) return <p role="status">正在读取本集场次…</p>;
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
    <div className="grid gap-4">
      <FieldSet className="grid gap-2" disabled={!writable || write.locked}>
        <FieldLegend className="font-medium">跨场角色与道具</FieldLegend>
        {data.needs_review && (
          <p role="alert">本集设定已撤回或参考图已换版，请重新选择后采用。</p>
        )}
        {assets.data.map((ref) => (
          <div key={ref.entry_id}>
            <Label>
              <Checkbox
                checked={refs.some(
                  (x) =>
                    x.entry_id === ref.entry_id &&
                    x.version_id === ref.version_id,
                )}
                onCheckedChange={(checked) =>
                  setSelected([
                    ...refs.filter((x) => x.entry_id !== ref.entry_id),
                    ...(checked === true ? [ref] : []),
                  ])
                }
              />{" "}
              {ref.kind === "character" ? "角色" : "道具"} · {ref.name}
            </Label>
            {refs.some((x) => x.entry_id === ref.entry_id) && (
              <>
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
                {refs.find((x) => x.entry_id === ref.entry_id)?.image_id && (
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
              </>
            )}
          </div>
        ))}
        {!assets.data.length && <p>可在制作资产库确认角色或道具。</p>}
        {data.definitions?.map((d) => (
          <p className="text-sm" key={d.entry_id}>
            已采用 · {d.name}
            {d.description && ` · ${d.description}`}
          </p>
        ))}
        <Button
          className="w-fit"
          onClick={adopt}
          disabled={Boolean(data.continuity) && !selected}
        >
          采用本集设定
        </Button>
      </FieldSet>
      <Button
        className="w-fit"
        disabled={
          !writable || write.locked || !data.continuity || storyboardComplete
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
      <ol className="grid gap-3">
        {data.scenes?.map((scene, i) => {
          const src = scene.source;
          const delivery = scene.deliveries?.find(
            (d) => d.command_id === commands[i],
          );
          return (
            <li className="grid gap-1" key={`${src?.source_id}/${src?.start}`}>
              <strong>
                第 {i + 1} 场 · {scene.title}
              </strong>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={
                    !writable || write.locked || !data.continuity || !src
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
                  {scene.deliveries?.length ? "重做本场分镜" : "制作本场分镜"}
                </Button>
                {(scene.deliveries?.length ?? 0) > 1 && (
                  <Label>
                    采用分镜{" "}
                    <NativeSelect
                      value={commands[i]}
                      onChange={(e) =>
                        setChoices({ ...choices, [i]: e.target.value })
                      }
                    >
                      <NativeSelectOption value="">
                        选择本场版本
                      </NativeSelectOption>
                      {scene.deliveries?.map((d, k) => (
                        <NativeSelectOption
                          key={d.command_id}
                          value={d.command_id}
                        >
                          第 {k + 1} 版
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </Label>
                )}
                {delivery && (
                  <Link
                    href={
                      delivery.first_node_id
                        ? `/canvas?${new URLSearchParams({ canvas_id: canvasID, node_id: delivery.first_node_id })}`
                        : `/short-drama/${projectID}?tab=create&session=${delivery.session_id}`
                    }
                  >
                    打开本场分镜
                  </Link>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() => {
            setReview(undefined);
            void plan.mutate();
          }}
        >
          刷新分场进度
        </Button>
        <Button
          disabled={
            !writable ||
            write.locked ||
            !data.continuity ||
            !commands.every(Boolean)
          }
          onClick={() => assemble()}
        >
          核对整集素材
        </Button>
      </div>
      {preview && (
        <>
          <ol>
            {preview.shots?.map((s, i) => (
              <li key={s.node_id}>
                第 {Math.floor(i / 3) + 1} 场 · {s.title} ·{" "}
                {s.status === "ready"
                  ? "已采用"
                  : s.status === "stale_asset"
                    ? "素材已换版"
                    : "待采用视频"}
                {writable && s.node_id && (
                  <EpisodeTakePicker
                    projectID={projectID}
                    owner={owner}
                    disabled={write.locked}
                    title={s.title ?? ""}
                    onAdopt={(asset, revision) => {
                      const node = s.node_id;
                      const continuity = data.continuity;
                      if (!node || !continuity) return;
                      void write.submit(async ({ signal }) => {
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
                    }}
                  />
                )}
              </li>
            ))}
          </ol>
          {preview.timeline_node_id ? (
            <>
              <Link
                className="underline"
                href={`/canvas?${new URLSearchParams({ canvas_id: canvasID, node_id: preview.timeline_node_id })}`}
              >
                打开整集时间线
              </Link>
              {preview.export_revision && data.continuity ? (
                <TimelineExport
                  client={{
                    prepareTimeline: async (nodeID) => {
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
                <p>请在时间线补齐全部已采用镜头，再核对整集。</p>
              )}
            </>
          ) : (
            preview.digest && (
              <Button
                disabled={write.locked || !writable}
                onClick={() => assemble(preview.digest)}
              >
                创建整集时间线
              </Button>
            )
          )}
        </>
      )}
      <WriteError write={write} />
    </div>
  );
}
