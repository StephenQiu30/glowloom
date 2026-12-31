"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { useRef, useState } from "react";
import { createAgentSceneTimeline, getAgentSceneTimeline } from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { ProductShots } from "@/components/studios/product-shots";
import { RequestError } from "@/lib/request";
import { readErrorMessage } from "@/lib/read-error";

const statuses: Record<string, string> = {
  needs_review: "镜头已变更，请重新确认视频",
  missing_shot: "分镜已移除",
  missing_video: "待准备视频草稿",
  not_adopted: "待采用视频",
  stale_asset: "素材已变化或不可用，请重新采用",
};

export function SceneTimelineAction({
  projectID,
  sessionID,
  runID,
  canvasID,
  nodes,
}: {
  projectID: string;
  sessionID: string;
  runID: string;
  canvasID: string;
  nodes: { node_id: string; title: string }[];
}) {
  const [preview, setPreview] = useState<API.SceneTimeline>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const params = { pid: projectID, sid: sessionID, rid: runID };
  function checked(value: API.SceneTimeline) {
    if (
      value.canvas_id !== canvasID ||
      value.shots?.length !== nodes.length ||
      !value.shots.every((shot, i) => shot.node_id === nodes[i].node_id) ||
      (value.timeline_node_id !== undefined &&
        !isProjectID(value.timeline_node_id))
    )
      throw new Error("收到的时间线与本场分镜不一致。");
    return value;
  }
  async function load(create: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    const digest = create ? preview?.digest : undefined;
    try {
      const next = checked(
        digest
          ? await createAgentSceneTimeline(params, { digest })
          : await getAgentSceneTimeline(params),
      );
      if (digest && (!next.timeline_node_id || next.digest !== digest))
        throw new Error("时间线回执与已核对的素材不一致。");
      setPreview(next);
    } catch (cause) {
      setPreview(undefined);
      setError(
        cause instanceof RequestError && cause.status === 409
          ? "素材或画布已变化，请核对最新结果再创建。"
          : readErrorMessage(cause),
      );
      if (digest) {
        try {
          setPreview(checked(await getAgentSceneTimeline(params)));
        } catch {
          /* The author can retry the read. */
        }
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section aria-label="本场时间线" className="w-full space-y-2">
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void load(false)}
      >
        {preview ? "重新核对三镜素材" : "核对三镜素材"}
      </Button>
      {preview && (
        <>
          <ol className="space-y-1 text-sm">
            {preview.shots?.map((shot, i) => (
              <li key={shot.node_id}>
                第{i + 1}镜 · {nodes[i].title} ·{" "}
                {shot.status === "ready"
                  ? `已采用 v${shot.revision} · ${(shot.duration_ms ?? 0) / 1000} 秒`
                  : (statuses[shot.status ?? ""] ?? "待核对")}
              </li>
            ))}
          </ol>
          {isProjectID(preview.product_brief_id) && (
            <ProductShots
              params={params}
              preview={preview}
              refresh={() => load(false)}
              disabled={busy}
            />
          )}
          {!preview.digest &&
            preview.shots?.every((shot) => shot.status === "ready") && (
              <Typeset variant="body">
                三镜总长超过时间线的 24 小时上限。
              </Typeset>
            )}
          {preview.timeline_node_id ? (
            <Button asChild size="sm">
              <Link
                href={`/canvas?${new URLSearchParams({ canvas_id: canvasID, node_id: preview.timeline_node_id })}`}
              >
                打开本场时间线
              </Link>
            </Button>
          ) : preview.digest &&
            preview.shots?.every((shot) => shot.status === "ready") ? (
            <Button size="sm" disabled={busy} onClick={() => void load(true)}>
              创建本场时间线
            </Button>
          ) : null}
        </>
      )}
      {error && (
        <FeedbackToast message={error} onDismiss={() => setError("")} />
      )}
    </section>
  );
}
