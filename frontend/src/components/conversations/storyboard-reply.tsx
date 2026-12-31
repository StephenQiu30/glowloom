"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState, useEffect, useRef } from "react";
import { canvasConversationHref } from "@/components/canvas/assistant/canvas-conversation";
import { captureRequestContext } from "@/lib/request";
import { getCanvas } from "@/api/canvases";
import { GenerativeUIRender } from "@assistant-ui/react";
import { ChevronDown, Crosshair } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { CanvasMentionContext } from "@/components/generation/reference-source";
import type { ConversationCanvasSceneSync } from "./conversation-state";
import type { CanvasDraftReferences } from "./use-canvas-draft-references";
import { ShotDraftActions } from "./shot-video-action";
import { shotFields, type ShotField } from "./shot-fields";
import { BoardHeader, ShotPreview } from "./storyboard-view";
import { ShotComparison, ShotViewToggle } from "./shot-comparison";
import type { ShotSummary, TableShot } from "./storyboard-table";

type Props = {
  scene: ConversationCanvasSceneSync;
  canvas?: CanvasMentionContext;
  scopeID?: string;
  projectID: string;
  sessionID: string;
  runID: string;
  writable: boolean;
  selected?: readonly string[];
  focus?: (scene: ConversationCanvasSceneSync) => void;
  edit?: CanvasDraftReferences["editShot"];
  onFocusComposer?: () => void;
};

type ShotProps = {
  title: string;
  index: number;
  summary: ShotSummary;
  fields?: readonly string[];
  href?: string;
  locate?: () => void;
  expand?: () => void;
  readDetails?: () => { picture?: string; dialogue?: string } | undefined;
  pending?: boolean;
  choose?: (field: ShotField) => void;
  prepare?: React.ComponentProps<typeof ShotDraftActions>;
};

function Shot({
  title,
  index,
  summary,
  fields,
  locate,
  href,
  expand,
  readDetails,
  pending,
  choose,
  prepare,
}: ShotProps) {
  const [open, setOpen] = useState(false);
  const details = open ? readDetails?.() : undefined;
  return (
    <li className="px-1.5">
      <div className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          aria-expanded={open}
          onClick={() => {
            if (!open) expand?.();
            setOpen(!open);
          }}
          aria-label={`${choose || prepare ? "调整" : "查看"}第 ${index} 镜 ${title}`}
          className="h-auto min-h-11 min-w-0 flex-1 justify-start gap-2.5 px-1.5 py-1.5"
        >
          <ShotPreview number={String(index)} picture={title} shot={summary} />
          <ChevronDown className={open ? "rotate-180" : ""} aria-hidden />
        </Button>
        {(href || locate) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground pointer-coarse:size-11"
            aria-label={`定位第 ${index} 镜 ${title}`}
            title="在画布中定位"
            asChild={!!href}
            onClick={locate}
          >
            {href ? (
              <a href={href}>
                <Crosshair aria-hidden />
              </a>
            ) : (
              <Crosshair aria-hidden />
            )}
          </Button>
        )}
      </div>
      {open && (
        <div className="px-2 pb-2 text-sm leading-6 wrap-anywhere">
          {pending ? (
            <Typeset role="status">读取中…</Typeset>
          ) : (
            <>
              {details?.picture && <Typeset>{details.picture}</Typeset>}
              {details?.dialogue && (
                <Typeset className="text-muted-foreground">
                  对白：{details.dialogue}
                </Typeset>
              )}
              {!details?.picture && !details?.dialogue && (
                <Typeset className="text-muted-foreground">
                  暂无镜头详情
                </Typeset>
              )}
            </>
          )}
          <div className="flex flex-wrap items-center gap-1 pb-2 pl-1">
            {choose &&
              (Object.keys(shotFields) as ShotField[])
                .filter((field) => !fields || fields.includes(field))
                .map((field) => (
                  <Button
                    key={field}
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="text-xs"
                    onClick={() => {
                      choose(field);
                      setOpen(false);
                    }}
                  >
                    改{shotFields[field]}
                  </Button>
                ))}
            {prepare && (
              <Collapsible className="text-xs">
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-xs text-muted-foreground data-[state=open]:[&>svg]:rotate-180"
                  >
                    制作
                    <ChevronDown aria-hidden className="size-3" />
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="data-[state=closed]:hidden">
                  <ShotDraftActions {...prepare} />
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
const components = { Shot };

// The renderer sees an allowlisted local tree. Model text never supplies
// callback names, URLs or identity. Only a receipt and live node can agree.
export function StoryboardReply({
  scene,
  canvas,
  scopeID,
  projectID,
  sessionID,
  runID,
  focus,
  writable,
  selected,
  edit,
  onFocusComposer,
}: Props) {
  const [compare, setCompare] = useState(false);
  const [preview, setPreview] =
    useState<Pick<CanvasMentionContext, "nodes" | "readShotDetails">>();
  const [pending, setPending] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  async function loadPreview() {
    if (canvas || request.current || preview) return;
    const controller = new AbortController();
    request.current = controller;
    const { isCurrent } = captureRequestContext();
    setPending(true);
    try {
      const [doc, { serviceGraph }, { canvasNodeDirectory }] =
        await Promise.all([
          getCanvas({ id: scene.canvasId }, { signal: controller.signal }),
          import("@/components/canvas/service-graph"),
          import("@/components/canvas/lib/canvas-node-index"),
        ]);
      if (controller.signal.aborted || !isCurrent()) return;
      const ids = new Set(scene.createdNodeIds);
      const graph = serviceGraph(
        {
          ...doc,
          nodes: doc.nodes?.filter((n) => n.id && ids.has(n.id)),
          edges: [],
        },
        scene.canvasId,
        projectID,
      );
      const { mentions, readShotDetails } = canvasNodeDirectory(graph.nodes);
      setPreview({ nodes: mentions, readShotDetails });
    } catch {
      // Keep the delivery and deep links available even without canvas access.
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }
  if (!scene.storyboard || (canvas && scene.canvasId !== canvas.canvasID))
    return null;
  const base = scopeID
    ? canvasConversationHref(scene.canvasId, sessionID, scopeID)
    : "/canvas?canvas_id=" + encodeURIComponent(scene.canvasId);
  const source = canvas ?? preview;
  const directory = new Map(source?.nodes.map((n) => [n.id, n]));
  const root = scene.storyboard.map(({ id, shotID, title: delivered }, i) => {
    const node = directory.get(id);
    const title =
      (node?.shotTitle || node?.title)?.replace(/^分镜\s*·\s*/u, "") ||
      (canvas?.synced ? "镜头不可用" : delivered);
    const ready =
      writable &&
      canvas?.synced &&
      /^[1-9]\d*$/.test(canvas.revision) &&
      /^\d+$/.test(canvas.commitSeq) &&
      node?.textNode &&
      node.shotNumber === i + 1;
    const props: ShotProps = {
      index: i + 1,
      summary:
        (!canvas || canvas.synced) && node?.shotNumber === i + 1
          ? (node.shotSummary ?? {})
          : {},
      fields: node?.shotFields,
      title,
      href: !canvas ? base + "&node_id=" + encodeURIComponent(id) : undefined,
      pending,
      expand: canvas ? undefined : loadPreview,
      readDetails:
        node?.shotNumber === i + 1
          ? () => source?.readShotDetails?.(id)
          : undefined,
      locate:
        node && focus
          ? () =>
              focus({
                ...scene,
                focusNodeId: id,
                focusRequest: crypto.randomUUID(),
              })
          : undefined,
      choose:
        ready && edit && !selected?.some((other) => other !== id)
          ? (field) => {
              edit(id, field);
              onFocusComposer?.();
            }
          : undefined,
      prepare: ready
        ? {
            projectID,
            sessionID,
            runID,
            canvasID: scene.canvasId,
            nodeID: id,
            shotID,
            title,
          }
        : undefined,
    };
    return { component: "Shot", key: id, props };
  });
  const rows = compare
    ? root.map(({ props }): TableShot => {
        const details = props.readDetails?.();
        return {
          ...props.summary,
          number: String(props.index),
          picture: details?.picture || props.title,
          details: details?.dialogue ? [["对白", details.dialogue]] : [],
        };
      })
    : [];
  return (
    <nav
      aria-label="本轮分镜"
      className="mt-2 min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground"
    >
      <BoardHeader shots={root.map((row) => row.props.summary)}>
        {!canvas ? (
          <Typeset as="span" className="ml-auto">
            {scene.storyboard.length} 镜
          </Typeset>
        ) : (
          focus &&
          scene.storyboard.length > 1 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-mr-1.5 ml-auto px-1.5 text-xs font-normal text-muted-foreground pointer-coarse:min-h-11"
              disabled={
                !canvas.synced ||
                !scene.createdNodeIds.every((id) => directory.has(id))
              }
              onClick={() =>
                focus({
                  ...scene,
                  frameAll: true,
                  focusRequest: crypto.randomUUID(),
                })
              }
            >
              <Crosshair className="size-3.5" aria-hidden />
              查看全部 {scene.storyboard.length} 镜
            </Button>
          )
        )}
        <ShotViewToggle
          comparing={compare}
          onToggle={() => {
            if (!compare) void loadPreview();
            setCompare(!compare);
          }}
        />
      </BoardHeader>
      {compare ? (
        <>
          {pending && (
            <Typeset variant="caption" role="status" className="px-3 py-2">
              读取中…
            </Typeset>
          )}
          <ShotComparison
            shots={rows}
            label={(shot) => shot.number}
            number={(shot, index) => {
              const { title, href, locate } = root[index].props;
              const number = shot.number.padStart(2, "0");
              if (!href && !locate) return number;
              return (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="tabular-nums pointer-coarse:min-h-11"
                  asChild={!!href}
                  onClick={locate}
                  aria-label={`定位第 ${index + 1} 镜 ${title}`}
                  title="在画布中定位"
                >
                  {href ? (
                    <a href={href}>
                      {number}
                      <Crosshair aria-hidden />
                    </a>
                  ) : (
                    <>
                      {number}
                      <Crosshair aria-hidden />
                    </>
                  )}
                </Button>
              );
            }}
          />
        </>
      ) : (
        <ol className="thin-scrollbar max-h-72 divide-y overflow-y-auto border-t">
          <GenerativeUIRender components={components} spec={{ root }} />
        </ol>
      )}
    </nav>
  );
}
