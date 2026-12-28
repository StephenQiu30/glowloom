/* React Bits · https://reactbits.dev/r/SpotlightCard-TS-TW.json · see LICENSE.md */
"use client";

import React, { useEffect, useRef } from "react";
import { cn } from "cn";

export type SpotlightShape = "circle" | "beam";

export type SpotlightCardProps = React.HTMLAttributes<HTMLDivElement> & {
  spotlightColor?: string;
  intensity?: number;
  spotlightSize?: number;
  softness?: number;
  shape?: SpotlightShape;
  borderGlow?: number;
  proximity?: number;
  smoothing?: number;
  ambient?: boolean;
  flare?: boolean;
  grain?: number;
  theme?: "dark" | "light";
};

type Settings = {
  shape: SpotlightShape;
  fill: string;
  edge: string;
  size: number;
  intensity: number;
  borderGlow: number;
  proximity: number;
  smoothing: number;
  ambient: boolean;
  flare: boolean;
  grain: number;
};

const SHAPES: SpotlightShape[] = ["circle", "beam"];

const NOISE =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const falloffCache = new Map<string, string>();
const falloff = (color: string, softness: number) => {
  const soft = clamp(softness, 0, 1);
  const key = `${color}|${soft.toFixed(3)}`;
  const cached = falloffCache.get(key);
  if (cached) return cached;
  const core = (1 - soft) ** 1.5 * 0.85;
  const stop = (alpha: number, at: number) =>
    `color-mix(in srgb, ${color} ${(alpha * 100).toFixed(2)}%, transparent) ${(at * 100).toFixed(2)}%`;
  const list = [stop(1, 0)];
  for (let i = 0; i <= 14; i++) {
    const t = core + ((1 - core) * i) / 14;
    const g = (t - core) / (1 - core);
    const smooth = 1 - g * g * (3 - 2 * g);
    const glow = Math.exp(-4.6 * g * g) * (1 - g ** 6);
    list.push(stop(smooth + (glow - smooth) * soft, t));
  }
  const result = list.join(", ");
  if (falloffCache.size > 64) falloffCache.clear();
  falloffCache.set(key, result);
  return result;
};

type SpotlightInstance = {
  readRect: () => void;
  step: (dt: number, px: number, py: number, active: boolean) => boolean;
  markRectDirty: () => void;
  isVisible: () => boolean;
  needsFrame: () => boolean;
  onPointerUp: (pointerType: string) => void;
};

const instances = new Set<SpotlightInstance>();
const pointerState = { x: 0, y: 0, active: false };
let hubAttached = false;
let sharedRaf = 0;
let lastFrameTime = 0;

function flushSharedFrame(now: number) {
  sharedRaf = 0;
  const dt = Math.min(0.05, Math.max(0.001, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  // Phase 1: batch all layout reads before any style writes (prevents reflow thrashing).
  for (const inst of instances) {
    if (inst.isVisible()) inst.readRect();
  }

  // Phase 2: compute & write only cards that are near the pointer, focused, ambient, or fading.
  let keepRunning = false;
  for (const inst of instances) {
    if (inst.step(dt, pointerState.x, pointerState.y, pointerState.active)) {
      keepRunning = true;
    }
  }
  if (keepRunning) scheduleSharedFrame();
}

function scheduleSharedFrame() {
  if (sharedRaf || instances.size === 0 || typeof window === "undefined")
    return;
  lastFrameTime = performance.now();
  sharedRaf = requestAnimationFrame(flushSharedFrame);
}

function handleGlobalMove(event: PointerEvent) {
  pointerState.x = event.clientX;
  pointerState.y = event.clientY;
  pointerState.active = true;
  scheduleSharedFrame();
}

function handleGlobalOut(event: PointerEvent) {
  if (event.relatedTarget) return;
  pointerState.active = false;
  for (const inst of instances) {
    if (inst.needsFrame()) {
      scheduleSharedFrame();
      return;
    }
  }
}

function handleGlobalUp(event: PointerEvent) {
  if (event.pointerType !== "mouse") pointerState.active = false;
  for (const inst of instances) inst.onPointerUp(event.pointerType);
  scheduleSharedFrame();
}

function handleGlobalGeometryChange() {
  let anyActive = false;
  for (const inst of instances) {
    inst.markRectDirty();
    if (inst.isVisible() && (pointerState.active || inst.needsFrame())) {
      anyActive = true;
    }
  }
  if (anyActive) scheduleSharedFrame();
}

function registerInstance(inst: SpotlightInstance) {
  instances.add(inst);
  if (!hubAttached && typeof window !== "undefined") {
    hubAttached = true;
    window.addEventListener("pointermove", handleGlobalMove, { passive: true });
    window.addEventListener("pointerup", handleGlobalUp, { passive: true });
    window.addEventListener("pointercancel", handleGlobalUp, { passive: true });
    window.addEventListener("scroll", handleGlobalGeometryChange, {
      capture: true,
      passive: true,
    });
    window.addEventListener("resize", handleGlobalGeometryChange, {
      passive: true,
    });
    document.addEventListener("pointerout", handleGlobalOut, { passive: true });
  }
  return () => {
    instances.delete(inst);
    if (instances.size === 0) {
      if (sharedRaf) {
        cancelAnimationFrame(sharedRaf);
        sharedRaf = 0;
      }
      if (hubAttached) {
        hubAttached = false;
        window.removeEventListener("pointermove", handleGlobalMove);
        window.removeEventListener("pointerup", handleGlobalUp);
        window.removeEventListener("pointercancel", handleGlobalUp);
        window.removeEventListener("scroll", handleGlobalGeometryChange, {
          capture: true,
        });
        window.removeEventListener("resize", handleGlobalGeometryChange);
        document.removeEventListener("pointerout", handleGlobalOut);
      }
    }
  };
}

const CARD =
  "relative isolate overflow-hidden rounded-3xl p-8 [background-color:var(--spotlight-card-surface)] [box-shadow:var(--spotlight-card-shadow)]";

const SpotlightCard = ({
  children,
  className = "",
  style,
  spotlightColor = "var(--foreground)",
  intensity = 0.12,
  spotlightSize = 175,
  softness = 0.7,
  shape = "circle",
  borderGlow = 0.42,
  proximity = 48,
  smoothing = 0.2,
  ambient = false,
  flare = true,
  grain = 0,
  theme = "dark",
  ...rest
}: SpotlightCardProps) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const lightRef = useRef<HTMLSpanElement>(null);
  const grainRef = useRef<HTMLSpanElement>(null);
  const edgeRef = useRef<HTMLSpanElement>(null);
  const fillScale = theme === "light" ? 0.28 : 1;
  const edgeScale = theme === "light" ? 0.7 : 1;
  const form = SHAPES.includes(shape) ? shape : "circle";
  const settings: Settings = {
    shape: form,
    fill: falloff(spotlightColor, softness),
    edge: falloff(spotlightColor, 1),
    size: Math.max(20, spotlightSize),
    intensity: clamp(intensity, 0, 1) * fillScale,
    borderGlow: clamp(borderGlow, 0, 1) * edgeScale,
    proximity: Math.max(0, proximity),
    smoothing: clamp(smoothing, 0, 1),
    ambient,
    flare,
    grain: clamp(grain, 0, 1),
  };
  const settingsRef = useRef(settings);

  useEffect(() => {
    settingsRef.current = settings;
    scheduleSharedFrame();
  });

  useEffect(() => {
    const root = rootRef.current;
    const light = lightRef.current;
    const edge = edgeRef.current;
    if (!root || !light || !edge) return undefined;

    const reduce =
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (reduce) return undefined;

    const state = {
      x: 0,
      y: 0,
      presence: 0,
      flare: 0,
      time: Math.random() * 60,
      pressed: false,
      visible: true,
    };
    const drawn = {
      light: "",
      edge: "",
      noise: "",
      lightOpacity: "0",
      edgeOpacity: "0",
      noiseOpacity: "0",
    };
    let cachedRect: DOMRect | null = null;
    let rectDirty = true;
    let focus: Element | null = null;

    const gradient = (
      s: Settings,
      size: number,
      x: number,
      y: number,
      stops: string,
    ) => {
      if (s.shape === "beam") {
        const reach = Math.max(size * 0.6, y + size * 0.55);
        return `radial-gradient(${(size * 0.55).toFixed(1)}px ${reach.toFixed(1)}px at ${x.toFixed(1)}px 0px, ${stops})`;
      }
      return `radial-gradient(circle ${size.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px, ${stops})`;
    };

    const paint = (s: Settings) => {
      const nextLightOpacity =
        state.presence === 0
          ? "0"
          : String(
              Math.min(
                1,
                state.presence * s.intensity * (1 + 0.7 * state.flare),
              ),
            );
      const nextEdgeOpacity =
        state.presence === 0
          ? "0"
          : String(
              Math.min(
                1,
                state.presence * s.borderGlow * (1 + 0.7 * state.flare),
              ),
            );

      if (state.presence > 0) {
        const size = s.size * (1 + 0.2 * state.flare);
        const fill = gradient(s, size, state.x, state.y, s.fill);
        const rim = gradient(
          s,
          size * 0.6,
          state.x,
          s.shape === "beam" ? 0 : state.y,
          s.edge,
        );
        if (fill !== drawn.light) {
          drawn.light = fill;
          light.style.background = fill;
        }
        if (rim !== drawn.edge) {
          drawn.edge = rim;
          edge.style.background = rim;
        }
      }

      if (nextLightOpacity !== drawn.lightOpacity) {
        drawn.lightOpacity = nextLightOpacity;
        light.style.opacity = nextLightOpacity;
      }
      if (nextEdgeOpacity !== drawn.edgeOpacity) {
        drawn.edgeOpacity = nextEdgeOpacity;
        edge.style.opacity = nextEdgeOpacity;
      }

      const noise = grainRef.current;
      if (noise) {
        const nextNoiseOpacity =
          state.presence === 0 || s.grain === 0
            ? "0"
            : String(state.presence * s.grain);
        if (state.presence > 0 && s.grain > 0) {
          const size = s.size * (1 + 0.2 * state.flare);
          const grainy = gradient(
            s,
            size,
            state.x,
            state.y,
            "#000 0%, transparent 100%",
          );
          if (grainy !== drawn.noise) {
            drawn.noise = grainy;
            noise.style.webkitMaskImage = grainy;
            noise.style.maskImage = grainy;
          }
        }
        if (nextNoiseOpacity !== drawn.noiseOpacity) {
          drawn.noiseOpacity = nextNoiseOpacity;
          noise.style.opacity = nextNoiseOpacity;
        }
      }
    };

    const instance: SpotlightInstance = {
      isVisible: () => state.visible,
      needsFrame: () =>
        state.presence > 0 ||
        state.flare > 0 ||
        focus !== null ||
        settingsRef.current.ambient,
      markRectDirty: () => {
        rectDirty = true;
      },
      readRect: () => {
        if (rectDirty || !cachedRect) {
          cachedRect = root.getBoundingClientRect();
          rectDirty = false;
        }
      },
      onPointerUp: (pointerType: string) => {
        if (!state.pressed && pointerType === "mouse") return;
        state.pressed = false;
      },
      step: (dt, px, py, active) => {
        const s = settingsRef.current;
        if (!state.visible && state.presence === 0 && state.flare === 0) {
          return false;
        }
        const rect = cachedRect;
        if (!rect || (rect.width === 0 && rect.height === 0)) {
          return false;
        }

        let tx = state.x;
        let ty = state.y;
        let target = 0;

        if (focus && root.contains(focus)) {
          const box = focus.getBoundingClientRect();
          tx = box.left + box.width / 2 - rect.left;
          ty = box.top + box.height / 2 - rect.top;
          target = 1;
        } else if (active && state.visible) {
          const rx = px - rect.left;
          const ry = py - rect.top;
          const dx = Math.max(0, -rx, rx - rect.width);
          const dy = Math.max(0, -ry, ry - rect.height);
          // Fast-path skip: pointer outside proximity box and card already dark.
          if (
            state.presence === 0 &&
            state.flare === 0 &&
            !s.ambient &&
            (dx > s.proximity || dy > s.proximity)
          ) {
            return false;
          }
          tx = rx;
          ty = ry;
          if (dx === 0 && dy === 0) {
            target = 1;
          } else if (s.proximity > 0) {
            const gap = Math.hypot(dx, dy);
            target = Math.max(0, 1 - gap / s.proximity) ** 2;
          }
        }

        if (target < 0.6 && s.ambient && state.visible) {
          state.time += dt;
          const drift = 0.6 - target;
          tx +=
            (rect.width * (0.5 + 0.34 * Math.sin(state.time * 0.43)) - tx) *
            (drift / 0.6);
          ty +=
            (rect.height * (0.5 + 0.3 * Math.sin(state.time * 0.61 + 1.3)) -
              ty) *
            (drift / 0.6);
          target = 0.6;
        }

        if (state.presence === 0 && target === 0 && state.flare === 0) {
          return false;
        }

        if (state.presence < 0.02 && target > 0 && !s.ambient) {
          state.x = tx;
          state.y = ty;
        }

        const follow =
          s.smoothing === 0
            ? 1
            : 1 - Math.exp(-dt / (0.015 + s.smoothing * 0.22));
        state.x += (tx - state.x) * follow;
        state.y += (ty - state.y) * follow;

        const fade = 1 - Math.exp(-dt / (target > state.presence ? 0.1 : 0.32));
        state.presence += (target - state.presence) * fade;
        if (Math.abs(target - state.presence) < 0.002) state.presence = target;

        const press = state.pressed && s.flare ? 1 : 0;
        state.flare +=
          (press - state.flare) * (1 - Math.exp(-dt / (press ? 0.05 : 0.28)));
        if (Math.abs(press - state.flare) < 0.002) state.flare = press;

        paint(s);

        const moving =
          Math.abs(tx - state.x) > 0.1 || Math.abs(ty - state.y) > 0.1;
        const settled =
          !moving && state.presence === target && state.flare === press;
        return !settled || (s.ambient && state.visible);
      },
    };

    const onDown = (event: PointerEvent) => {
      pointerState.x = event.clientX;
      pointerState.y = event.clientY;
      pointerState.active = true;
      state.pressed = true;
      rectDirty = true;
      scheduleSharedFrame();
    };
    const onFocusIn = (event: FocusEvent) => {
      if (
        !(event.target instanceof Element) ||
        !event.target.matches(":focus-visible")
      )
        return;
      focus = event.target;
      rectDirty = true;
      scheduleSharedFrame();
    };
    const onFocusOut = (event: FocusEvent) => {
      if (root.contains(event.relatedTarget as Node | null)) return;
      focus = null;
      scheduleSharedFrame();
    };

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            state.visible = entries.some((entry) => entry.isIntersecting);
            if (state.visible) {
              rectDirty = true;
              if (pointerState.active || settingsRef.current.ambient) {
                scheduleSharedFrame();
              }
            }
          })
        : null;
    observer?.observe(root);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            rectDirty = true;
          })
        : null;
    resizeObserver?.observe(root);

    const unsubscribe = registerInstance(instance);
    root.addEventListener("pointerdown", onDown, { passive: true });
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    if (settingsRef.current.ambient) scheduleSharedFrame();

    return () => {
      observer?.disconnect();
      resizeObserver?.disconnect();
      unsubscribe();
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className={cn(CARD, className)}
      style={
        {
          "--spotlight-card-surface": "var(--card)",
          "--spotlight-card-border": "transparent",
          "--spotlight-card-shadow": "none",
          ...style,
        } as React.CSSProperties
      }
      {...rest}
    >
      <span
        ref={lightRef}
        className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] opacity-0 motion-reduce:hidden"
        aria-hidden="true"
      />
      {grain > 0 && (
        <span
          ref={grainRef}
          className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-[length:160px_160px] opacity-0 mix-blend-overlay motion-reduce:hidden"
          style={{ backgroundImage: NOISE }}
          aria-hidden="true"
        />
      )}
      {children}
      <span
        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit] p-px [-webkit-mask-composite:xor] [-webkit-mask:linear-gradient(#000_0_0)_content-box,linear-gradient(#000_0_0)] [background:var(--spotlight-card-border)] [mask:linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)]"
        aria-hidden="true"
      />
      <span
        ref={edgeRef}
        className="pointer-events-none absolute inset-0 z-[1] rounded-[inherit] p-px opacity-0 [-webkit-mask-composite:xor] [-webkit-mask:linear-gradient(#000_0_0)_content-box,linear-gradient(#000_0_0)] [mask:linear-gradient(#000_0_0)_content-box_exclude,linear-gradient(#000_0_0)] motion-reduce:hidden"
        aria-hidden="true"
      />
    </div>
  );
};

export default SpotlightCard;
