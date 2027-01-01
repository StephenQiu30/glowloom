"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, PanelsTopLeft } from "lucide-react";
import { getAgentEpisodeProduction } from "@/api/agent";
import { isProjectID } from "@/components/projects/project";
import {
  projectDefinitions,
  type AssetKind,
} from "@/components/projects/project-definitions";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Typeset } from "@/components/ui/typeset";
import { captureRequestContext } from "@/lib/request";
import {
  mergeReferences,
  type BookTask,
  type EpisodeResult,
} from "./book-assets";
import { openDefinitionNode, type DefinitionNode } from "./definition-node";

type Selection = { no: number; eid: string; refs: API.EpisodeReference[] };

function choices(
  records: (BookTask | EpisodeResult)[],
  episodes: API.Episode[],
): Selection[] {
  const ids = new Map(episodes.map((e) => [e.seq_no, e.id]));
  return records
    .flatMap((row) => {
      const eid = ids.get(row.no);
      if (
        !isProjectID(eid) ||
        !row.review ||
        !row.references?.length ||
        ("linked" in row
          ? row.error || !row.linked
          : row.needsReview || !row.currentReferences)
      )
        return [];
      try {
        return [{ no: row.no, eid, refs: mergeReferences([], row.references) }];
      } catch {
        // Inconsistent receipts stay in the inspection flow.
        return [];
      }
    })
    .sort((a, b) => a.no - b.no);
}

// The assistant can display a past receipt, but it cannot authorize writes
// from it. Re-read the episode and check the whole selection before opening
// any entry. In particular do not add other references created since then.
async function confirmedNodes(
  pid: string,
  canvas: string,
  { eid, refs }: Selection,
  signal: AbortSignal,
) {
  const plan = await getAgentEpisodeProduction({ pid, eid }, { signal });
  signal.throwIfAborted();
  if (
    plan.episode_id !== eid ||
    plan.canvas_id !== canvas ||
    !plan.scenes?.length ||
    plan.needs_review
  )
    return;
  const linked = mergeReferences(plan.definitions ?? [], []);
  const catalogs = new Map<AssetKind, API.Summary[]>();
  const nodes: DefinitionNode[] = [];
  for (const { kind, entry_id, version_id } of refs) {
    if (
      (kind !== "character" && kind !== "location" && kind !== "prop") ||
      !entry_id ||
      !version_id ||
      !linked.some(
        (r) =>
          r.entry_id === entry_id &&
          r.kind === kind &&
          r.version_id === version_id,
      )
    )
      return;
    if (!catalogs.has(kind)) {
      catalogs.set(kind, await projectDefinitions(pid, kind, signal));
      signal.throwIfAborted();
    }
    const head = catalogs.get(kind)?.find((e) => e.head?.id === entry_id)?.head;
    if (
      !head ||
      head.project_id !== pid ||
      head.kind !== kind ||
      head.deleted ||
      head.redirect_id ||
      head.confirmed_version_id !== version_id ||
      head.current_version_id !== version_id ||
      !head.revision ||
      head.revision < 1
    )
      return;
    nodes.push({ kind, entry_id, version_id, revision: head.revision });
  }
  return nodes;
}

export function EpisodeProductionAction({
  pid,
  canvas,
  episodes,
  records,
  onProduced,
  onPending,
}: {
  pid: string;
  canvas: string;
  episodes: API.Episode[];
  records: (BookTask | EpisodeResult)[];
  onProduced: (target: string) => void;
  onPending: (active: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [episode, setEpisode] = useState<string>();
  const [targets, setTargets] = useState(new Map<string, number>());
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number>();
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const options = choices(records, episodes);
  const selected = options.find((o) => o.eid === episode) ?? options[0];
  if (!selected) return null;
  const total = selected.refs.length;
  const active = progress !== undefined;
  async function create(selection: Selection) {
    if (controller.current) return;
    const flight = new AbortController();
    controller.current = flight;
    const { signal } = captureRequestContext(flight.signal);
    onPending(true);
    setProgress(0);
    setTargets(new Map());
    setError("");
    let count = 0;
    const opened = new Map<string, number>();
    try {
      const nodes = await confirmedNodes(pid, canvas, selection, signal);
      if (!nodes) {
        setError("分集或资产已变化，请核对已有任务后再制作。");
        return;
      }
      for (const node of nodes) {
        const target = await openDefinitionNode(pid, canvas, node, signal);
        signal.throwIfAborted();
        opened.set(target, (opened.get(target) ?? 0) + 1);
        setProgress(++count);
      }
    } catch {
      if (!signal.aborted)
        setError(
          `已核实 ${count} / ${total} 项。请核对已有任务或重试，已加入的节点会复用。`,
        );
    } finally {
      controller.current = null;
      if (!flight.signal.aborted) {
        setTargets(opened);
        setProgress(undefined);
      }
      onPending(false);
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={active}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <PanelsTopLeft aria-hidden />
        开始制作
        <ChevronDown aria-hidden className={open ? "rotate-180" : undefined} />
      </Button>
      {open && (
        <>
          <NativeSelect
            aria-label="制作分集"
            disabled={active}
            value={selected.eid}
            onChange={(event) => {
              setEpisode(event.target.value);
              setTargets(new Map());
              setError("");
            }}
          >
            {options.map((o) => (
              <NativeSelectOption key={o.eid} value={o.eid}>
                第 {o.no} 集 · {o.refs.length} 项已关联
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Typeset variant="caption">
            只加入本集已关联的资产。复用已有节点，不生成图片。
          </Typeset>
          {error && (
            <Typeset role="alert" variant="muted">
              {error}
            </Typeset>
          )}
          {(error || !targets.size) && (
            <Button
              size="sm"
              disabled={active}
              onClick={() => void create(selected)}
            >
              {active ? (
                <>
                  <Spinner />
                  正在核实 {progress} / {total} 项
                </>
              ) : (
                `将 ${total} 项加入画布`
              )}
            </Button>
          )}
          {targets.size > 0 && (
            <>
              {!error && (
                <Typeset role="status" variant="muted">
                  第 {selected.no} 集的 {total} 项资产已在画布中。
                </Typeset>
              )}
              {[...targets].map(([id, count], index) => (
                <Button
                  key={id}
                  size="sm"
                  variant="secondary"
                  onClick={() => onProduced(id)}
                >
                  {targets.size === 1
                    ? "查看画布"
                    : `查看画布 ${index + 1} · ${count} 项`}
                </Button>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}
