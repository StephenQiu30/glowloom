"use client";
import { useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import { createScriptSource } from "@/api/script";
import {
  createEpisodeStoryboard,
  getAgentEpisodeProduction,
  setAgentEpisodeProduction,
} from "@/api/agent";
import { RequestError } from "@/lib/request";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import type { useScriptWrite } from "./use-script-write";

export async function generateScripts(
  pid: string,
  ids: string[],
  signal: AbortSignal,
  refresh: (id: string, plan: API.EpisodeProduction) => Promise<unknown>,
) {
  for (const eid of ids) {
    const params = { pid, eid };
    let plan = await getAgentEpisodeProduction(params, { signal });
    if (plan.episode_id !== eid || !plan.scenes?.length || plan.needs_review)
      throw new RequestError("invalid_receipt");
    if (!plan.continuity)
      plan = await setAgentEpisodeProduction(
        params,
        { expected_revision: plan.revision ?? 0, references: [] },
        { signal },
      );
    const continuity = plan.continuity;
    if (!continuity || plan.episode_id !== eid || !plan.scenes?.length)
      throw new RequestError("invalid_receipt");
    for (const [scene, row] of plan.scenes.entries()) {
      if (row.deliveries?.length) continue;
      const updated = await createEpisodeStoryboard(
        params,
        { scene, continuity },
        { signal },
      );
      if (
        updated.episode_id !== eid ||
        updated.continuity !== continuity ||
        !updated.scenes?.[scene]?.deliveries?.length
      )
        throw new RequestError("invalid_receipt");
      await refresh(eid, updated);
    }
  }
}
export function AddEpisode({
  pid,
  episodes,
  head,
  write,
  done,
}: {
  pid: string;
  episodes: API.Episode[];
  head: API.ProjectState;
  write: ReturnType<typeof useScriptWrite>;
  done: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [rights, setRights] = useState(false);
  const name = title.trim() || "第" + (episodes.length + 1) + "集";
  function submit() {
    const sourceKey = crypto.randomUUID();
    void write.submit(async ({ signal }) => {
      const receipt = await createScriptSource(
        { pid },
        {
          expected_revision: head.revision,
          base_version_id: head.draft_version_id,
          source_kind: "episode",
          append_episode: true,
          status: "draft",
          title: name,
          rights_confirmed: rights,
          provenance: {},
          document: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: body.trim() }],
              },
            ],
          },
        },
        { signal, headers: { "Idempotency-Key": sourceKey } },
      );
      const id = receipt.appended_episode_id;
      if (!id || !receipt.changed) throw new RequestError("invalid_receipt");
      setOpen(false);
      setBody("");
      setTitle("");
      setRights(false);
      await done(id);
    });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!write.pending) setOpen(v);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="secondary"
          disabled={
            write.locked ||
            (!!head.adopted_version_id &&
              head.adopted_version_id !== head.draft_version_id)
          }
        >
          <Plus data-icon="inline-start" />
          新增一集
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>新增一集</DialogTitle>
          <DialogDescription className="sr-only">
            在现有分集末尾追加正文
          </DialogDescription>
        </DialogHeader>
        <Label htmlFor="episode-title">集标题</Label>
        <Input
          id="episode-title"
          placeholder={name}
          value={title}
          maxLength={80}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Label htmlFor="episode-body">剧本正文</Label>
        <Textarea
          id="episode-body"
          rows={8}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <Label>
          <Checkbox
            checked={rights}
            onCheckedChange={(v) => setRights(v === true)}
          />
          我有权使用该剧本
        </Label>
        {write.error && <FeedbackToast message={write.error} />}
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={write.pending}
            onClick={() => setOpen(false)}
          >
            取消
          </Button>
          <Button
            disabled={write.pending || !body.trim() || !rights}
            onClick={() => (write.unknown ? void write.submit() : submit())}
          >
            {write.unknown ? "重试原操作" : "确认新增"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
