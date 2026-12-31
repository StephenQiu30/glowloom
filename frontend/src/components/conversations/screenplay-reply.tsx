"use client";

import { Typeset } from "@/components/ui/typeset";
import { GenerativeUIRender } from "@assistant-ui/react";
import { ChevronDown, Clapperboard } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

type Scene = { id: string; name: string; body: string };
type Screenplay = { title: string; scenes: Scene[] };
type Split = (button: HTMLButtonElement, sceneID: string) => void;

// Parsing supplies display data only. The thread verifies the completed
// short-drama-write run separately before offering scene actions.
export function readScreenplay(text: string): Screenplay | undefined {
  if (text.length > 65536 || /```|~~~|<\/?[a-z]/iu.test(text)) return;
  const [heading, ...lines] = text.trim().split(/\r?\n/u);
  const title = /^# +(EP\d{1,4}) +(.{1,120})$/u.exec(heading);
  if (!title) return;
  const scenes: Scene[] = [];
  const keys = new Set<string>();
  let current: Scene | undefined;
  for (const line of lines) {
    const scene = /^## +((EP\d{1,4})-SC\d{1,4}) +(.{1,160})$/u.exec(line);
    if (scene) {
      if (scene[2] !== title[1] || keys.has(scene[1]) || keys.size >= 100)
        return;
      keys.add(scene[1]);
      current = { id: scene[1], name: scene[3].trim(), body: "" };
      scenes.push(current);
    } else if (line.trim()) {
      if (!current || /^\s*#/u.test(line)) return;
      current.body += (current.body ? "\n" : "") + line.trim();
    }
  }
  if (!scenes.length || scenes.some((s) => !s.name || !s.body)) return;
  return { title: title[2].trim(), scenes };
}

function SceneRow({
  scene,
  number,
  split,
}: {
  scene: Scene;
  number: number;
  split?: Split;
}) {
  return (
    <Collapsible defaultOpen={number === 1}>
      <div className="flex min-w-0 items-center gap-1">
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title={scene.id}
            className="group/scene min-w-0 flex-1 justify-start gap-2 px-1.5 font-normal text-muted-foreground"
          >
            <Typeset as="span" className="text-xs tabular-nums">
              {String(number).padStart(2, "0")}
            </Typeset>
            <Typeset as="span" className="truncate">
              {scene.name}
            </Typeset>
            <ChevronDown
              aria-hidden
              className="size-3.5 shrink-0 group-data-[state=open]/scene:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        {split && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="px-1.5 text-xs font-normal"
            aria-label={`第 ${number} 场拆分镜`}
            onClick={(e) => split(e.currentTarget, scene.id)}
          >
            <Clapperboard aria-hidden className="size-3.5" />
            拆分镜
          </Button>
        )}
      </div>
      <CollapsibleContent className="typeset typeset-chat space-y-2 px-1.5 pt-1 pb-3 wrap-anywhere">
        {scene.body.split("\n").map((line, index) => {
          const speech = /^([^：:\[\]。！？]{1,22})[：:]\s*(.+)$/u.exec(line);
          return speech ? (
            <Typeset key={index}>
              <Typeset as="span" variant="muted" className="mr-2">
                {speech[1]}
              </Typeset>
              {speech[2]}
            </Typeset>
          ) : (
            <Typeset key={index}>{line}</Typeset>
          );
        })}
      </CollapsibleContent>
    </Collapsible>
  );
}

const components = { SceneRow };
export function ScreenplayReply({
  script,
  split,
}: {
  script: Screenplay;
  split?: Split;
}) {
  const root = script.scenes.map((scene, i) => ({
    component: "SceneRow",
    key: scene.id,
    props: { scene, number: i + 1, split },
  }));
  return (
    <section aria-label="剧本场次" className="min-w-0">
      <Typeset
        as="h4"
        className="px-1.5 pt-1 pb-1 text-base font-medium wrap-anywhere"
      >
        {script.title}
      </Typeset>
      <GenerativeUIRender components={components} spec={{ root }} />
    </section>
  );
}
