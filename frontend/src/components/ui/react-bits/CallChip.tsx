/* React Bits · https://reactbits.dev/r/CallChip-TS-TW.json · see LICENSE.md */
"use client";

import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Check,
  FileText,
  Pencil,
  RefreshCw,
  Search,
  Terminal,
  type LucideIcon,
} from "lucide-react";

export type CallChipStatus = "idle" | "running" | "done" | "error";
export type CallChipIcon = "terminal" | "file" | "search" | "edit";

export interface CallChipProps {
  icon?: CallChipIcon | ReactNode;
  name?: string;
  argument?: string;
  status?: CallChipStatus;
  expectedMs?: number;
  size?: number;
  radius?: number;
  color?: string;
  surfaceColor?: string;
  progressColor?: string;
  progressOpacity?: number;
  doneColor?: string;
  errorColor?: string;
  washOpacity?: number;
  shake?: number;
  showTimer?: boolean;
  onRetry?: () => void;
  className?: string;
  style?: CSSProperties;
}

type Glyph = "tool" | "check" | "retry";

const HOLD_AT = 0.9;
const SHAKE = [0, -1, 1, -0.66, 0.66, -0.33, 0];
const ICONS: Record<CallChipIcon, LucideIcon> = {
  terminal: Terminal,
  file: FileText,
  search: Search,
  edit: Pencil,
};
const WORDS: Record<CallChipStatus, string> = {
  running: "running",
  done: "done",
  error: "failed",
  idle: "queued",
};

const fmt = (ms: number) =>
  ms < 10000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
const reduceMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const glyphOf = (s: CallChipStatus): Glyph =>
  s === "done" ? "check" : s === "error" ? "retry" : "tool";

const subscribeNoop = () => () => {};
const getMountedSnapshot = () => true;
const getServerSnapshot = () => false;

const CallChip: React.FC<CallChipProps> = ({
  icon = "terminal",
  name = "bash",
  argument = "npm test",
  status = "running",
  expectedMs = 2500,
  size = 34,
  radius = 10,
  color = "currentColor",
  surfaceColor = "var(--card)",
  progressColor = "currentColor",
  progressOpacity = 0.08,
  doneColor = "var(--brand-accent)",
  errorColor = "var(--destructive)",
  washOpacity = 0.14,
  shake = 6,
  showTimer = true,
  onRetry,
  className = "",
  style,
}) => {
  const rootRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const timerRef = useRef<HTMLSpanElement>(null);
  const hasApplied = useRef(false);
  const fraction = useRef(0);
  const clock = useRef({ ms: 0 });
  const shakeAnim = useRef<Animation | null>(null);
  const mounted = useSyncExternalStore(
    subscribeNoop,
    getMountedSnapshot,
    getServerSnapshot,
  );
  const [pressed, setPressed] = useState(false);
  const [settledMs, setSettledMs] = useState(0);
  const [roll, setRoll] = useState<{ cur: Glyph; prev: Glyph | null }>(() => ({
    cur: glyphOf(status),
    prev: null,
  }));
  const nextGlyph = glyphOf(status);
  if (nextGlyph !== roll.cur) setRoll({ cur: nextGlyph, prev: roll.cur });

  const setFraction = (f: number, instant: boolean) => {
    const fill = fillRef.current;
    if (!fill) return;
    fraction.current = f;
    if (instant) fill.style.transition = "none";
    fill.style.transform = `scaleX(${f})`;
    if (instant) {
      void fill.getBoundingClientRect();
      fill.style.transition = "";
    }
  };
  const apply = (s: CallChipStatus, animate: boolean) => {
    if (s === "running") {
      shakeAnim.current?.cancel();
      setFraction(0, true);
      if (animate) setFraction(HOLD_AT, false);
    } else if (s === "done") {
      setFraction(1, !animate);
    } else if (s === "error") {
      const fill = fillRef.current;
      const live = fill
        ? new DOMMatrix(getComputedStyle(fill).transform).a
        : fraction.current;
      setFraction(Math.min(1, Math.max(0, live)), true);
      if (animate && shake > 0 && !reduceMotion() && rootRef.current) {
        shakeAnim.current = rootRef.current.animate(
          SHAKE.map((k) => ({
            transform: `translateX(${k * shake}px)`,
            easing: "cubic-bezier(0.77, 0, 0.175, 1)",
          })),
          { duration: 450, composite: "add" },
        );
      }
    } else setFraction(0, true);
  };

  useEffect(() => {
    return () => {
      shakeAnim.current?.cancel();
    };
  }, []);
  useLayoutEffect(() => {
    if (!mounted) return;
    apply(status, hasApplied.current || status === "running");
    hasApplied.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, status]);

  useEffect(() => {
    if (!mounted) return;
    const write = (ms: number) => {
      clock.current.ms = ms;
      if (timerRef.current) timerRef.current.textContent = fmt(ms);
    };
    if (status !== "running") {
      if ((status === "idle" || !clock.current.ms) && timerRef.current)
        timerRef.current.textContent = "—";
      return undefined;
    }
    const startedAt = performance.now();
    write(0);
    const id = setInterval(
      () => write(performance.now() - startedAt),
      reduceMotion() ? 200 : 50,
    );
    return () => {
      clearInterval(id);
      const finalMs = performance.now() - startedAt;
      write(finalMs);
      setSettledMs(finalMs);
    };
  }, [mounted, status]);

  const announcedMs = showTimer && settledMs ? Math.round(settledMs) : 0;
  const when =
    status === "done" && announcedMs
      ? ` in ${announcedMs} ms`
      : status === "error" && announcedMs
        ? ` after ${announcedMs} ms`
        : "";
  const announce = `${name} ${argument}, ${WORDS[status] ?? status}${when}`;

  const font = Math.max(11, Math.round(size * 0.38));
  const glyphState = (g: Glyph) =>
    g === roll.cur ? "in" : g === roll.prev ? "out" : undefined;
  const ToolIcon =
    typeof icon === "string"
      ? (ICONS[icon as CallChipIcon] ?? ICONS.terminal)
      : null;
  const iconSize = font + 2;

  return (
    <span
      ref={rootRef}
      role="status"
      aria-busy={status === "running" || undefined}
      data-status={status}
      data-mounted={mounted ? "" : undefined}
      data-pressed={pressed ? "" : undefined}
      className={`group relative box-border inline-flex [height:var(--cc-size)] max-w-full items-center [gap:var(--cc-gap)] overflow-hidden [border-radius:var(--cc-radius)] [padding:0_var(--cc-pad)_0_4px] [font-size:var(--cc-font)] leading-none whitespace-nowrap [color:var(--cc-color)] shadow-[inset_0_0_0_1px_light-dark(color-mix(in_srgb,var(--cc-color)_8%,transparent),transparent),inset_0_1px_0_light-dark(rgb(255_255_255/5%),transparent),0_1px_2px_rgb(0_0_0/8%),0_6px_16px_-6px_rgb(0_0_0/16%)] select-none [-webkit-touch-callout:none] [background:var(--cc-surface)] [transition:transform_160ms_cubic-bezier(0.23,1,0.32,1)] data-[pressed]:scale-[0.97] motion-reduce:data-[pressed]:scale-100 ${className}`}
      style={
        {
          "--cc-size": `${size}px`,
          "--cc-font": `${font}px`,
          "--cc-pad": `${Math.round(size * 0.35)}px`,
          "--cc-gap": `${Math.round(font * 0.55)}px`,
          "--cc-radius": `${radius}px`,
          "--cc-color": color,
          "--cc-surface": surfaceColor,
          "--cc-progress": progressColor,
          "--cc-progress-pct": `${progressOpacity * 100}%`,
          "--cc-done": doneColor,
          "--cc-error": errorColor,
          "--cc-wash-pct": `${washOpacity * 100}%`,
          "--cc-expected": `${expectedMs}ms`,
          ...style,
        } as CSSProperties
      }
    >
      <span
        ref={fillRef}
        className="pointer-events-none absolute inset-0 origin-left [transform:scaleX(0)] [background:color-mix(in_srgb,var(--cc-progress)_var(--cc-progress-pct),transparent)] [clip-path:inset(0_0_0_0)] group-not-data-[mounted]:transition-none! group-data-[status=done]:[background:color-mix(in_srgb,var(--cc-done)_var(--cc-wash-pct),transparent)] group-data-[status=done]:[clip-path:inset(100%_0_0_0)] group-data-[status=done]:[transition:transform_200ms_cubic-bezier(0.23,1,0.32,1),background-color_120ms_ease,clip-path_400ms_cubic-bezier(0.23,1,0.32,1)_200ms] group-data-[status=error]:[background:color-mix(in_srgb,var(--cc-error)_var(--cc-wash-pct),transparent)] group-data-[status=error]:[transition:transform_var(--cc-expected)_linear,background-color_200ms_ease] group-data-[status=running]:[transition:transform_var(--cc-expected)_linear] motion-reduce:group-data-[status=done]:[clip-path:inset(0_0_0_0)] motion-reduce:group-data-[status=done]:[transition:background-color_120ms_ease]"
        aria-hidden="true"
      />
      <span
        className="relative size-[calc(var(--cc-size)-8px)] flex-none overflow-hidden rounded-[max(2px,calc(var(--cc-radius)-4px))] bg-[color-mix(in_srgb,var(--cc-color)_7%,transparent)]"
        aria-hidden="true"
      >
        <span
          className="data-[state=in]:blur-0 absolute inset-0 grid [transform:translateY(70%)] place-items-center opacity-0 blur-[3px] group-not-data-[mounted]:transition-none! data-[state=in]:[transform:none] data-[state=in]:opacity-100 data-[state=in]:[transition:opacity_240ms_cubic-bezier(0.23,1,0.32,1),transform_240ms_cubic-bezier(0.23,1,0.32,1),filter_240ms_cubic-bezier(0.23,1,0.32,1)] group-data-[status=done]:data-[state=in]:[color:var(--cc-done)] group-data-[status=error]:data-[state=in]:[color:var(--cc-error)] data-[state=out]:[transform:translateY(-70%)] data-[state=out]:[transition:opacity_160ms_cubic-bezier(0.23,1,0.32,1),transform_160ms_cubic-bezier(0.23,1,0.32,1),filter_160ms_cubic-bezier(0.23,1,0.32,1)] motion-reduce:[transform:none]! motion-reduce:[filter:none]!"
          data-state={glyphState("tool")}
        >
          {ToolIcon ? (
            <ToolIcon size={iconSize} strokeWidth={1.8} aria-hidden="true" />
          ) : (
            icon
          )}
        </span>
        <span
          className="data-[state=in]:blur-0 absolute inset-0 grid [transform:translateY(70%)] place-items-center opacity-0 blur-[3px] group-not-data-[mounted]:transition-none! data-[state=in]:[transform:none] data-[state=in]:opacity-100 data-[state=in]:[transition:opacity_240ms_cubic-bezier(0.23,1,0.32,1),transform_240ms_cubic-bezier(0.23,1,0.32,1),filter_240ms_cubic-bezier(0.23,1,0.32,1)] group-data-[status=done]:data-[state=in]:[color:var(--cc-done)] group-data-[status=error]:data-[state=in]:[color:var(--cc-error)] data-[state=out]:[transform:translateY(-70%)] data-[state=out]:[transition:opacity_160ms_cubic-bezier(0.23,1,0.32,1),transform_160ms_cubic-bezier(0.23,1,0.32,1),filter_160ms_cubic-bezier(0.23,1,0.32,1)] motion-reduce:[transform:none]! motion-reduce:[filter:none]!"
          data-state={glyphState("check")}
        >
          <Check size={iconSize} strokeWidth={2.2} aria-hidden="true" />
        </span>
        <span
          className="data-[state=in]:blur-0 absolute inset-0 grid [transform:translateY(70%)] place-items-center opacity-0 blur-[3px] group-not-data-[mounted]:transition-none! data-[state=in]:[transform:none] data-[state=in]:opacity-100 data-[state=in]:[transition:opacity_240ms_cubic-bezier(0.23,1,0.32,1),transform_240ms_cubic-bezier(0.23,1,0.32,1),filter_240ms_cubic-bezier(0.23,1,0.32,1)] group-data-[status=done]:data-[state=in]:[color:var(--cc-done)] group-data-[status=error]:data-[state=in]:[color:var(--cc-error)] data-[state=out]:[transform:translateY(-70%)] data-[state=out]:[transition:opacity_160ms_cubic-bezier(0.23,1,0.32,1),transform_160ms_cubic-bezier(0.23,1,0.32,1),filter_160ms_cubic-bezier(0.23,1,0.32,1)] motion-reduce:[transform:none]! motion-reduce:[filter:none]!"
          data-state={glyphState("retry")}
        >
          <RefreshCw size={iconSize} strokeWidth={2} aria-hidden="true" />
        </span>
      </span>
      <span className="relative font-medium" aria-hidden="true">
        {name}
      </span>
      <span className="relative truncate opacity-75" aria-hidden="true">
        {argument}
      </span>
      <span
        hidden={!showTimer}
        ref={timerRef}
        className="relative min-w-[7ch] text-right text-[0.9em] tabular-nums opacity-65"
        aria-hidden="true"
      >
        0 ms
      </span>
      {status === "error" && onRetry ? (
        <button
          type="button"
          className="absolute inset-0 m-0 cursor-pointer touch-manipulation appearance-none [border-radius:var(--cc-radius)] border-0 bg-transparent p-0 transition-colors outline-none [-webkit-tap-highlight-color:transparent] hover:bg-[color-mix(in_srgb,var(--cc-error)_7%,transparent)] focus-visible:[outline:1px_solid_color-mix(in_srgb,var(--cc-color)_40%,transparent)] focus-visible:[outline-offset:-2px]"
          aria-label={`Retry ${name} ${argument}`}
          onClick={() => onRetry()}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            setPressed(true);
          }}
          onPointerUp={() => setPressed(false)}
          onPointerCancel={() => setPressed(false)}
        />
      ) : null}
      <span className="sr-only">{announce}</span>
    </span>
  );
};

export default CallChip;
