"use client";
import { Typeset } from "@/components/ui/typeset";
import { Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { FieldSet, FieldLegend } from "@/components/ui/field";
import { useState } from "react";
import useSWR from "swr";
import { getScriptVersionSourceText } from "@/api/script";
import { queryScriptOccurrences } from "@/api/scriptOccurrence";
import { createBibleEntry, confirmBibleEntry } from "@/api/bible";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RequestError } from "@/lib/request";
import {
  assetLabels,
  matchingDefinitions,
  projectDefinitions,
  scriptAssets,
  type Suggestion,
} from "./script-assets";
import type { useScriptWrite } from "./use-script-write";

export function EpisodeBreakdown({
  episode,
  owner,
  write,
  onSaved,
}: {
  episode: API.Episode;
  owner: string;
  write: ReturnType<typeof useScriptWrite>;
  onSaved: (refs: API.EpisodeReference[]) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const pid = episode.project_id!,
    vid = episode.script_version_id!;
  const candidates = useSWR(
    open ? [owner, pid, vid, episode.id, "breakdown"] : null,
    async () => {
      let text = "";
      for (
        let from = episode.span_start!;
        from < episode.span_end!;
        from += 65536
      ) {
        const to = Math.min(episode.span_end!, from + 65536);
        const part = await getScriptVersionSourceText({ pid, vid, from, to });
        if (
          part.script_version_id !== vid ||
          part.span_start !== from ||
          part.span_end !== to ||
          !part.text
        )
          throw new RequestError("invalid_receipt");
        text += part.text;
      }
      return scriptAssets(text);
    },
  );
  const key = (s: Suggestion) => s.kind + ":" + s.name;
  const chosen =
    candidates.data?.filter((x) => !excluded.includes(key(x))) ?? [];
  function save() {
    const jobs = chosen.map((item) => ({
      item,
      create: crypto.randomUUID(),
      confirm: crypto.randomUUID(),
    }));
    void write.submit(async ({ signal }) => {
      const refs: API.EpisodeReference[] = [];
      const index = await queryScriptOccurrences(
        { pid },
        { limit: 8, queue: true },
        { signal },
      );
      if (index.script_version_id && index.script_version_id !== vid)
        throw new RequestError("conflict", 409);
      for (const kind of new Set(jobs.map((j) => j.item.kind))) {
        const entries = await projectDefinitions(pid, kind);
        for (const job of jobs.filter((j) => j.item.kind === kind)) {
          const { name, description } = job.item;
          const existing = matchingDefinitions(entries, name, index.subjects);
          if (existing.length) {
            const head = existing[0]!.head!;
            if (existing.length !== 1 || !head.confirmed_version_id)
              throw new RequestError("conflict", 409);
            refs.push({
              kind,
              entry_id: head.id,
              version_id: head.confirmed_version_id,
            });
            continue;
          }
          const made = await createBibleEntry(
            { pid, kind },
            { expected_revision: 0, [kind]: { name, description } },
            { signal, headers: { "Idempotency-Key": job.create } },
          );
          if (!made.entry_id || !made.version_id || !made.revision)
            throw new RequestError("invalid_receipt");
          const result = await confirmBibleEntry(
            { pid, kind, id: made.entry_id },
            { expected_revision: made.revision },
            { signal, headers: { "Idempotency-Key": job.confirm } },
          );
          if (
            result.entry_id !== made.entry_id ||
            result.version_id !== made.version_id
          )
            throw new RequestError("invalid_receipt");
          refs.push({
            kind,
            entry_id: made.entry_id,
            version_id: made.version_id,
          });
        }
      }
      await onSaved(refs);
      setOpen(false);
    });
  }
  return (
    <div className="grid gap-3">
      <Button
        className="w-fit"
        variant="secondary"
        size="sm"
        disabled={write.locked}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Sparkles data-icon="inline-start" />
        剧本资产拆解
      </Button>
      {open && (
        <FieldSet
          disabled={write.locked}
          className="grid gap-3 rounded-xl bg-muted/40 p-4"
        >
          <FieldLegend className="mb-1 text-xs text-muted-foreground">
            从本集场景标题、对白人名及道具清单识别。确认后写入资产库，复用同名已确认设定。
          </FieldLegend>
          {candidates.isLoading && (
            <Typeset variant="muted">正在读取本集正文…</Typeset>
          )}
          {candidates.error && (
            <Button
              size="sm"
              className="w-fit"
              onClick={() => void candidates.mutate()}
            >
              读取失败，重试
            </Button>
          )}
          {candidates.data?.length === 0 && (
            <Typeset variant="muted">
              没有识别到明确的设定，请在资产库手动添加。
            </Typeset>
          )}
          {candidates.data && candidates.data.length > 0 && (
            <div className="grid gap-2 sm:grid-cols-2">
              {candidates.data.map((s) => (
                <Label
                  key={key(s)}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-border/50 bg-background/50 px-3 py-2 font-normal transition-colors hover:bg-accent/40"
                >
                  <Checkbox
                    checked={!excluded.includes(key(s))}
                    onCheckedChange={(checked) =>
                      setExcluded((prev) =>
                        checked
                          ? prev.filter((x) => x !== key(s))
                          : [...prev, key(s)],
                      )
                    }
                  />
                  <Badge variant="secondary" className="shrink-0 font-normal">
                    {s.voiceOnly ? "画外音" : assetLabels[s.kind]}
                  </Badge>
                  <Typeset
                    as="span"
                    className="min-w-0 font-medium wrap-anywhere"
                  >
                    {s.name}
                  </Typeset>
                  <Typeset
                    as="span"
                    variant="caption"
                    className="sr-only sm:not-sr-only sm:truncate"
                  >
                    {s.description}
                  </Typeset>
                </Label>
              ))}
            </div>
          )}
          <Button
            size="sm"
            disabled={!chosen.length}
            className="w-fit"
            onClick={save}
          >
            确认入库并选中（{chosen.length}）
          </Button>
        </FieldSet>
      )}
    </div>
  );
}
