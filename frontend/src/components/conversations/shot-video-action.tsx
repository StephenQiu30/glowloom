"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { prepareAgentShotVideo } from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import { Button } from "@/components/ui/button";
import { readErrorMessage } from "@/lib/read-error";

export function ShotVideoAction({
  projectID,
  sessionID,
  runID,
  canvasID,
  nodeID,
  shotID,
  title,
}: {
  projectID: string;
  sessionID: string;
  runID: string;
  canvasID: string;
  nodeID: string;
  shotID?: string;
  title: string;
}) {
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
      const result = await prepareAgentShotVideo({
        pid: projectID,
        sid: sessionID,
        rid: runID,
        node: nodeID,
      });
      if (
        result.source_node_id !== nodeID ||
        result.canvas_id !== canvasID ||
        !isProjectID(result.shot_id) ||
        (shotID !== undefined && result.shot_id !== shotID) ||
        !isProjectID(result.video_node_id)
      )
        throw new Error("收到的视频草稿与所选分镜不一致。");
      setHref(
        `/canvas?${new URLSearchParams({ canvas_id: canvasID, node_id: result.video_node_id })}`,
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
        <Link href={href} aria-label={`打开「${title}」视频草稿`}>
          打开视频草稿
        </Link>
      </Button>
    );
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        aria-label={`准备「${title}」视频草稿`}
        onClick={() => void prepare()}
      >
        {busy ? "正在准备…" : "准备视频草稿"}
      </Button>
      {error && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
    </>
  );
}
