"use client";

import { useState } from "react";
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
import type { ShotSummary } from "./storyboard-table";

type Props = {
  scene: ConversationCanvasSceneSync;
  canvas: CanvasMentionContext;
  projectID: string;
  sessionID: string;
  runID: string;
  writable: boolean;
  selected?: readonly string[];
  focus: (scene: ConversationCanvasSceneSync) => void;
  edit?: CanvasDraftReferences["editShot"];
  onFocusComposer?: () => void;
};

type ShotProps = {
  title: string;
  index: number;
  summary: ShotSummary;
  fields?: readonly string[];
  locate?: () => void;
  choose?: (field: ShotField) => void;
  prepare?: React.ComponentProps<typeof ShotDraftActions>;
};

function Shot({
  title,
  index,
  summary,
  fields,
  locate,
  choose,
  prepare,
}: ShotProps) {
  const [open, setOpen] = useState(false);
  return (
    <li className="px-1.5">
      <div className="flex min-w-0 items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          disabled={!locate}
          onClick={locate}
          aria-label={`定位第 ${index} 镜 ${title}`}
          className="group/shot h-auto min-h-13 min-w-0 flex-1 justify-start gap-2.5 px-1.5 py-2"
        >
          <ShotPreview number={String(index)} picture={title} shot={summary} />
          <Crosshair
            className="ml-auto size-3.5 opacity-0 group-hover/shot:opacity-100 group-focus-visible/shot:opacity-100"
            aria-hidden
          />
        </Button>
        {(choose || prepare) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={`调整第 ${index} 镜`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="shrink-0 gap-1 px-1.5 text-xs font-normal text-muted-foreground pointer-coarse:min-h-11"
          >
            调整
            <ChevronDown className={open ? "rotate-180" : ""} aria-hidden />
          </Button>
        )}
      </div>
      {(choose || prepare) && (
        <div hidden={!open}>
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
                <CollapsibleContent
                  forceMount
                  className="data-[state=closed]:hidden"
                >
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
  projectID,
  sessionID,
  runID,
  focus,
  writable,
  selected,
  edit,
  onFocusComposer,
}: Props) {
  if (!scene.storyboard || scene.canvasId !== canvas.canvasID) return null;
  const directory = new Map(canvas.nodes.map((n) => [n.id, n]));
  const root = scene.storyboard.map(({ id, shotID }, i) => {
    const node = directory.get(id);
    const title =
      node?.title.replace(/^分镜\s*·\s*/u, "") ||
      (canvas.synced ? "镜头不可用" : "同步中…");
    const ready =
      writable &&
      canvas.synced &&
      /^[1-9]\d*$/.test(canvas.revision) &&
      /^\d+$/.test(canvas.commitSeq) &&
      node?.textNode &&
      node.shotNumber === i + 1;
    const props: ShotProps = {
      index: i + 1,
      summary:
        canvas.synced && node?.shotNumber === i + 1
          ? (node.shotSummary ?? {})
          : {},
      fields: node?.shotFields,
      title,
      locate: node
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
  return (
    <nav
      aria-label="本轮分镜"
      className="mt-2 min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground"
    >
      <BoardHeader shots={root.map((row) => row.props.summary)}>
        {scene.storyboard.length > 1 && (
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
        )}
      </BoardHeader>
      <ol className="thin-scrollbar max-h-72 divide-y overflow-y-auto border-t">
        <GenerativeUIRender components={components} spec={{ root }} />
      </ol>
    </nav>
  );
}
