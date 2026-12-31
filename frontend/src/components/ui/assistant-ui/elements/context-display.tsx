"use client";

// assistant-ui Context Display visuals. The host supplies the verified input
// fraction, which can differ from total tokens divided by a model window.
const RING_SIZE = 18;
const RING_STROKE = 2.5;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function ContextDisplayRing({ ratio }: { ratio: number }) {
  return (
    <svg
      aria-hidden="true"
      data-slot="context-display-ring"
      viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
      className="-rotate-90"
      fill="none"
      strokeWidth={RING_STROKE}
    >
      <circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        className="stroke-border"
      />
      {ratio > 0 && (
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          stroke="currentColor"
          strokeLinecap="round"
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={(1 - ratio) * RING_CIRCUMFERENCE}
          className="motion-safe:transition-[stroke-dashoffset]"
        />
      )}
    </svg>
  );
}

export function ContextDisplayBar({
  ratio,
  "aria-valuenow": value,
  ...props
}: React.ComponentProps<"div"> & { ratio: number; "aria-valuenow": number }) {
  return (
    <div
      data-slot="context-display-track"
      className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted inset-ring inset-ring-border forced-colors:border"
      role="meter"
      aria-valuenow={value}
      {...props}
    >
      <div
        className="h-full rounded-full bg-foreground motion-safe:transition-[width]"
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}
