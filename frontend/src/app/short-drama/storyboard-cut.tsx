"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useRef, useState } from "react";
import { Clapperboard } from "lucide-react";
import { getMediaPreview } from "@/api/media";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  clipLabel,
  clipText,
  duration,
} from "@/components/canvas/drama-storyboard-clips";
import {
  addBoardTimeline,
  boardSources,
  type ProductionBoard,
} from "@/components/canvas/drama-production";
import {
  saveDramaGraph,
  writableDramaGraph,
} from "@/components/canvas/drama-workspace";
import type { DramaStageContext } from "@/components/canvas/yjs-workspace";

function waitForCanvas(
  client: DramaStageContext["client"],
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const finish = (error?: Error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      unsubscribe();
      if (error) reject(error);
      else resolve();
    };
    const cancel = () => finish(new Error("已取消"));
    const timer = setTimeout(
      () => finish(new Error("画布连接尚未恢复，请稍后重试")),
      15000,
    );
    const check = () => {
      if (client.getSnapshot().connected) finish();
    };
    const unsubscribe = client.subscribe(check);
    signal.addEventListener("abort", cancel, { once: true });
    check();
  });
}

type CutProps = {
  scene: DramaStageContext;
  board: ProductionBoard;
  selection: ReadonlySet<string> | null;
  onOpen: (id: string) => void;
};

export function StoryboardCut({ scene, board, selection, onOpen }: CutProps) {
  const { client, graph, dto } = scene;
  const sources = boardSources(graph, board.id);
  const initial = sources.filter(
    (s) => s.assetID && (!selection || selection.has(s.id)),
  );
  const [draft, setDraft] = useState<{
    epoch: string | null;
    sources: typeof sources;
    checked: Set<string>;
    timeline?: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [client]);
  const chosen = draft?.sources.filter((s) => draft.checked.has(s.id)) ?? [];
  async function create() {
    if (!draft || request.current || !dto.project_id) return;
    const projectID = dto.project_id;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    function check() {
      controller.signal.throwIfAborted();
      if (!draft?.epoch || draft.epoch !== client.getDocumentEpoch())
        throw new Error("画布已切换，请重新选择片段");
    }
    try {
      check();
      let target = draft.timeline;
      if (!target) {
        const assets = new Map<string, API.AssetSummary>();
        const ids = Array.from(new Set(chosen.map((s) => s.assetID!)));
        for (let offset = 0; offset < ids.length; offset += 5) {
          await Promise.all(
            ids.slice(offset, offset + 5).map(async (assetID) => {
              const { asset } = await getMediaPreview(
                { pid: projectID, asset_id: assetID },
                { signal: controller.signal },
              );
              if (!asset || asset.id !== assetID)
                throw new Error("视频已变化，请重新选择");
              assets.set(assetID, asset);
            }),
          );
        }
        check();
        if (!client.getSnapshot().connected)
          await waitForCanvas(client, controller.signal);
        check();
        const next = addBoardTimeline(
          writableDramaGraph(client),
          board.id,
          chosen,
          projectID,
          assets,
        );
        if (!client.canAcceptConnectionGraph(next.graph))
          throw new Error("画布有未同步的素材或编辑，请稍后再试");
        saveDramaGraph(client, next.graph);
        target = next.id;
        // If confirmation times out, retry the read only. Never create a second cut.
        setDraft({ ...draft, timeline: target });
      }
      const matches = (doc: API.DocumentDTO) => {
        const clips = doc.nodes?.find(
          (n) => n.id === target && n.node_type === "timeline",
        )?.config?.timeline?.clips;
        return (
          !!clips &&
          clips.length === chosen.length &&
          chosen.every(
            (s, i) =>
              clips[i].node_id === s.id && clips[i].asset_id === s.assetID,
          )
        );
      };
      // A network interruption after a write must never replay the write.
      // Confirm the exact ordered cut against the accepted canvas baseline.
      try {
        await client.waitForSavedSnapshot(check, controller.signal, matches);
      } catch (reason) {
        check();
        if (client.getSnapshot().connected) throw reason;
        await waitForCanvas(client, controller.signal);
        check();
        await client.waitForSavedSnapshot(check, controller.signal, matches);
      }
      check();
      onOpen(target);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "暂时无法创建剪辑工程",
        );
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  const remaining = sources.length - initial.length;
  return (
    <Dialog
      open={!!draft}
      onOpenChange={(open) => {
        if (busy) return;
        setError("");
        setDraft(
          open
            ? {
                epoch: client.getDocumentEpoch(),
                sources,
                checked: new Set(initial.map((s) => s.id)),
              }
            : undefined,
        );
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="secondary"
          disabled={
            !scene.writable ||
            !initial.length ||
            scene.saveState.state !== "synced"
          }
          title={
            !initial.length
              ? "请先生成或导入视频"
              : "按分镜顺序创建独立的剪辑工程"
          }
        >
          <Clapperboard data-icon="inline-start" />
          多轨剪辑器
        </Button>
      </DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>新建剪辑工程</DialogTitle>
          <DialogDescription>
            按分镜顺序加入所选视频，保留已有工程。
            {remaining > 0 && "未就绪或未勾选的片段不会加入。"}
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[50dvh] gap-1 overflow-auto">
          {draft?.sources.map((s) => {
            const clip = board.clips.find((item) => item.id === s.id);
            return (
              <Label
                key={s.id}
                className="flex min-w-0 items-center gap-3 rounded-lg p-2 hover:bg-muted"
              >
                <Checkbox
                  checked={draft.checked.has(s.id)}
                  disabled={busy || !!draft.timeline || !s.assetID || !clip}
                  aria-label={clipLabel(s.index)}
                  onCheckedChange={(selected) => {
                    const checked = new Set(draft.checked);
                    if (selected) checked.add(s.id);
                    else checked.delete(s.id);
                    setDraft({ ...draft, checked });
                  }}
                />
                <span className="shrink-0">{clipLabel(s.index)}</span>
                <Typeset
                  as="span"
                  className="min-w-0 flex-1 truncate text-muted-foreground"
                >
                  {clip ? clipText(clip) || clip.title : "已移除"}
                </Typeset>
                <Typeset as="span" variant="caption" className="shrink-0">
                  {s.assetID && clip ? duration(clip) || "已就绪" : "暂无视频"}
                </Typeset>
              </Label>
            );
          })}
        </div>
        {(error || chosen.length > 50) && (
          <FeedbackToast
            message={chosen.length > 50 ? "一次最多选择 50 个片段" : error}
            onDismiss={() => setError("")}
          />
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setDraft(undefined)}
          >
            取消
          </Button>
          <Button
            disabled={
              busy || !scene.writable || !chosen.length || chosen.length > 50
            }
            onClick={() => void create()}
          >
            {busy && <Spinner />}
            {draft?.timeline
              ? "确认保存并打开"
              : "开始剪辑（" + chosen.length + "/" + board.clips.length + "）"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
