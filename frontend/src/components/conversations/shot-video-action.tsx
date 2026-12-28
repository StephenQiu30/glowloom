"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { prepareAgentShotImage, prepareAgentShotVideo } from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { readErrorMessage } from "@/lib/read-error";

interface ShotProps {
  projectID: string;
  sessionID: string;
  runID: string;
  canvasID: string;
  nodeID: string;
  shotID?: string;
  title: string;
}
export function ShotDraftActions(props: ShotProps) {
  const source = [
    props.projectID,
    props.sessionID,
    props.runID,
    props.canvasID,
    props.nodeID,
    props.shotID,
  ].join("/");
  return (
    <>
      <ShotDraftAction key={source + "/image"} {...props} kind="image" />
      <ShotDraftAction key={source + "/video"} {...props} kind="video" />
    </>
  );
}
function ShotDraftAction({
  projectID,
  sessionID,
  runID,
  canvasID,
  nodeID,
  shotID,
  title,
  kind,
}: ShotProps & { kind: "video" | "image" }) {
  const name = kind === "image" ? "首帧草稿" : "视频草稿";
  const pending = useRef(false);
  const [busy, setBusy] = useState(false),
    [href, setHref] = useState(""),
    [error, setError] = useState("");
  async function prepare() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const params = {
        pid: projectID,
        sid: sessionID,
        rid: runID,
        node: nodeID,
      };
      const result =
        kind === "image"
          ? await prepareAgentShotImage(params)
          : await prepareAgentShotVideo(params);
      const target =
        kind === "image" && "image_node_id" in result
          ? result.image_node_id
          : kind === "video" && "video_node_id" in result
            ? result.video_node_id
            : undefined;
      if (
        result.source_node_id !== nodeID ||
        result.canvas_id !== canvasID ||
        !isProjectID(result.shot_id) ||
        (shotID !== undefined && result.shot_id !== shotID) ||
        !isProjectID(target) ||
        target === nodeID
      )
        throw new Error(`收到的${name}与所选分镜不一致。`);
      setHref(
        `/canvas?${new URLSearchParams({ canvas_id: canvasID, node_id: target })}`,
      );
    } catch (cause) {
      setError(readErrorMessage(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (href)
    return (
      <Button asChild size="sm" variant="ghost">
        <Link href={href} aria-label={`打开「${title}」${name}`}>
          打开{name}
        </Link>
      </Button>
    );
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-label={`准备「${title}」${name}`}
        onClick={() => void prepare()}
      >
        {busy ? "正在准备…" : `准备${name}`}
      </Button>
      {error && (
        <FeedbackToast message={error} onDismiss={() => setError("")} />
      )}
    </>
  );
}
