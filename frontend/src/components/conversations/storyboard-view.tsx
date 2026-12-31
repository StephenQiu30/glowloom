"use client";

import { Typeset } from "@/components/ui/typeset";
import { useId, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Clock3,
  MessageCircle,
} from "lucide-react";
import { ShotComparison, ShotViewToggle } from "./shot-comparison";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  totalDuration,
  type ShotSummary,
  type TableShot,
} from "./storyboard-table";

export function BoardHeader({
  shots,
  live,
  children,
}: {
  shots: readonly ShotSummary[];
  live?: boolean;
  children?: ReactNode;
}) {
  const duration = !live && totalDuration(shots);
  return (
    <div className="flex min-h-10 flex-wrap items-center gap-x-2 px-3 py-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
        <Clapperboard aria-hidden className="size-4" />
        分镜
      </span>
      {!children && (
        <span>
          {live
            ? shots.length
              ? `已整理 ${shots.length} 镜`
              : "整理中…"
            : shots.length + " 镜"}
        </span>
      )}
      {duration && <span className="tabular-nums">{duration}</span>}
      {children}
    </div>
  );
}

export function ShotPreview({
  number,
  picture,
  shot,
}: {
  number: string;
  picture: string;
  shot: ShotSummary;
}) {
  const meta = [shot.framing, shot.angle, shot.movement]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Typeset
        as="span"
        className="inline-flex min-h-8 min-w-9 shrink-0 items-center justify-center rounded-md bg-muted px-1.5 text-xs font-medium tabular-nums"
      >
        {number.padStart(2, "0")}
      </Typeset>
      <span className="grid min-w-0 flex-1 gap-0.5 text-left font-normal whitespace-normal">
        {(meta || shot.duration) && (
          <Typeset
            as="span"
            variant="caption"
            className="flex flex-wrap items-center gap-x-2 leading-5"
          >
            {meta && (
              <Typeset as="span" className="truncate">
                {meta}
              </Typeset>
            )}
            {shot.duration && (
              <span className="inline-flex min-w-0 items-center gap-1 tabular-nums">
                <Clock3 aria-hidden className="size-3" />
                <Typeset as="span" className="truncate">
                  {shot.duration}
                </Typeset>
              </span>
            )}
          </Typeset>
        )}
        <Typeset
          as="span"
          variant="body"
          className="line-clamp-2 leading-5 wrap-anywhere"
        >
          {picture}
        </Typeset>
      </span>
    </>
  );
}

function clipLabel(clip: string) {
  return /^(?:片段|clip\b)/iu.test(clip) ? clip : "片段 " + clip;
}

function shotLabel(shot: TableShot) {
  const label = "分镜 " + shot.number.padStart(2, "0");
  return shot.localNumber && shot.clip
    ? clipLabel(shot.clip) + " 的" + label
    : label;
}

function ClipHeading({
  shots,
  index,
  live,
}: {
  shots: TableShot[];
  index: number;
  live: boolean;
}) {
  const clip = shots[index].clip;
  if (!clip || shots[index - 1]?.clip === clip) return null;
  let end = index + 1;
  while (shots[end]?.clip === clip) end++;
  const duration =
    !live &&
    end - index < shots.length &&
    totalDuration(shots.slice(index, end));
  return (
    <div className="flex items-center justify-between gap-2 bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 wrap-anywhere">{clipLabel(clip)}</span>
      {duration && <span className="shrink-0 tabular-nums">{duration}</span>}
    </div>
  );
}

function ShotDetail({ shot }: { shot: TableShot }) {
  return (
    <div className="thin-scrollbar min-h-0 overflow-y-auto px-1 py-3 wrap-anywhere">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {shot.clip && <span>{clipLabel(shot.clip)}</span>}
        {shot.framing && <span>{shot.framing}</span>}
        {shot.angle && <span>{shot.angle}</span>}
        {shot.movement && <span>{shot.movement}</span>}
        {shot.duration && (
          <span className="ml-auto inline-flex items-center gap-1 tabular-nums">
            <Clock3 className="size-3.5" aria-hidden />
            {shot.duration}
          </span>
        )}
      </div>
      <Typeset className="text-base leading-7 whitespace-pre-line">
        {shot.picture}
      </Typeset>
      {shot.details.length > 0 && (
        <dl className="mt-5 grid grid-cols-[minmax(3rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm leading-6">
          {shot.details.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="max-w-20 text-muted-foreground">{label}</dt>
              <dd className="whitespace-pre-line">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export type AskAboutShot = (
  trigger: HTMLButtonElement,
  label: string,
  selection: Pick<API.StoryboardQuote, "board" | "position">,
) => void;

const previewCount = 4;

export function StoryboardTable({
  shots,
  live,
  board = 1,
  onAsk,
}: {
  shots: TableShot[];
  live: boolean;
  board?: number;
  onAsk?: AskAboutShot;
}) {
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [compare, setCompare] = useState(false);
  const comparing = compare && !live;
  function openShot(button: HTMLButtonElement, shot: TableShot) {
    trigger.current = button;
    setSelected(shotLabel(shot));
  }
  const listId = useId();
  const nextShot = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const pendingShot = useRef<string | null>(null);
  const current = shots.find((shot) => shotLabel(shot) === selected);
  function ask(button: HTMLButtonElement, label: string) {
    const index = shots.findIndex((shot) => shotLabel(shot) === label);
    if (!live && index >= 0)
      onAsk?.(button, label, { board, position: index + 1 });
  }
  return (
    <section
      className="my-3 min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground"
      aria-label="分镜表"
    >
      <div className="flex items-center justify-between pr-2">
        <BoardHeader shots={shots} live={live} />
        {!live && shots.length > 1 && (
          <ShotViewToggle
            comparing={comparing}
            onToggle={() => setCompare(!compare)}
          />
        )}
      </div>
      {comparing ? (
        <ShotComparison
          shots={shots}
          label={shotLabel}
          number={(shot) => (
            <div className="flex items-center justify-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="tabular-nums pointer-coarse:min-h-11"
                aria-haspopup="dialog"
                aria-label={"查看" + shotLabel(shot)}
                onClick={(e) => openShot(e.currentTarget, shot)}
              >
                {shot.number.padStart(2, "0")}
              </Button>
              {onAsk && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={"追问" + shotLabel(shot)}
                  title="追问这一镜"
                  className="text-muted-foreground pointer-coarse:size-11"
                  onClick={(event) => ask(event.currentTarget, shotLabel(shot))}
                >
                  <MessageCircle aria-hidden className="size-3.5" />
                </Button>
              )}
            </div>
          )}
        />
      ) : (
        <>
          <ol id={listId} className="border-t">
            {(expanded ? shots : shots.slice(0, previewCount)).map(
              (shot, index) => (
                <li key={shotLabel(shot)}>
                  <ClipHeading shots={shots} index={index} live={live} />
                  <Button
                    ref={index === previewCount ? nextShot : undefined}
                    type="button"
                    variant="ghost"
                    disabled={live}
                    aria-label={"查看" + shotLabel(shot)}
                    aria-haspopup="dialog"
                    className="h-auto min-h-14 w-full justify-start gap-3 rounded-none px-3 py-2.5 focus-visible:ring-inset disabled:opacity-100"
                    onClick={(event) => openShot(event.currentTarget, shot)}
                  >
                    <ShotPreview
                      number={shot.number}
                      picture={shot.picture}
                      shot={shot}
                    />
                    {!live && (
                      <ChevronRight
                        className="size-4 text-muted-foreground"
                        aria-hidden
                      />
                    )}
                  </Button>
                </li>
              ),
            )}
          </ol>
          {!live && shots.length > previewCount && (
            <Button
              type="button"
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={listId}
              className="w-full gap-1.5 rounded-none border-t text-xs text-muted-foreground focus-visible:ring-inset pointer-coarse:min-h-11"
              onClick={(event) => {
                const toggle = event.currentTarget;
                setExpanded(!expanded);
                if (expanded)
                  requestAnimationFrame(() =>
                    toggle.scrollIntoView?.({ block: "nearest" }),
                  );
                else if (event.detail === 0)
                  requestAnimationFrame(() => nextShot.current?.focus());
              }}
            >
              {expanded
                ? "收起分镜"
                : `展开其余 ${shots.length - previewCount} 镜`}
              <ChevronDown
                className={expanded ? "rotate-180" : undefined}
                aria-hidden
              />
            </Button>
          )}
        </>
      )}
      <Dialog
        open={!!current && !live}
        onOpenChange={(open) => {
          if (!open) setSelected(undefined);
        }}
      >
        <DialogContent
          className="flex max-h-[min(36rem,calc(100dvh-2rem))] flex-col gap-1 overflow-hidden sm:max-w-xl"
          onOpenAutoFocus={(event) => {
            const tab = tabs.current?.querySelector<HTMLButtonElement>(
              '[role="tab"][aria-selected="true"]',
            );
            if (!tab) return;
            event.preventDefault();
            tab.focus();
          }}
          onCloseAutoFocus={(event) => {
            const label = pendingShot.current;
            pendingShot.current = null;
            if (!trigger.current?.isConnected) return;
            event.preventDefault();
            trigger.current.focus({ preventScroll: true });
            // The dialog's focus trap must release before the composer can
            // receive focus, even if the quote resolves immediately.
            if (label) ask(trigger.current, label);
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-1 px-1 pr-9">
            <DialogTitle>
              {current?.localNumber && current.clip && (
                <span className="sr-only">{clipLabel(current.clip)} 的</span>
              )}
              分镜 {current?.number.padStart(2, "0")}
            </DialogTitle>
            {current && onAsk && !live && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 text-xs text-muted-foreground pointer-coarse:min-h-11"
                onClick={() => {
                  pendingShot.current = shotLabel(current);
                  setSelected(undefined);
                }}
              >
                <MessageCircle aria-hidden />
                追问这一镜
              </Button>
            )}
          </div>
          <DialogDescription className="sr-only">
            共 {shots.length} 镜，使用左右方向键切换镜头
          </DialogDescription>
          <Tabs
            value={selected ?? ""}
            onValueChange={setSelected}
            className="min-h-0"
          >
            <TabsList
              ref={tabs}
              aria-label="切换分镜"
              variant="line"
              className="order-last w-full shrink-0 rounded-none border-t aria-[orientation=horizontal]:h-12"
            >
              {shots.map((shot) => (
                <TabsTrigger
                  key={shotLabel(shot)}
                  value={shotLabel(shot)}
                  aria-label={shot.localNumber ? shotLabel(shot) : undefined}
                  className="min-w-12 flex-none tabular-nums group-data-[variant=line]/tabs-list:px-1.5 focus-visible:-outline-offset-1 focus-visible:ring-inset group-data-[variant=line]/tabs-list:data-active:bg-foreground/10"
                >
                  {shot.localNumber && shot.clip + " · "}
                  {shot.number.padStart(2, "0")}
                </TabsTrigger>
              ))}
            </TabsList>
            {shots.map((shot) => (
              <TabsContent
                key={shotLabel(shot)}
                value={shotLabel(shot)}
                className="flex min-h-0"
              >
                <ShotDetail shot={shot} />
              </TabsContent>
            ))}
          </Tabs>
        </DialogContent>
      </Dialog>
    </section>
  );
}
