import { useId } from "react";
import { cn } from "cn";

/** Subtle sky-blue radial top wash with a smoothly masked 4-point sparkle field. */
export function TopAtmosphere({
  className,
  scrollFade = false,
}: {
  className?: string;
  scrollFade?: boolean;
}) {
  const id = useId();
  const patternId = `${id}-pattern`;
  const maskGradientId = `${id}-mask-gradient`;
  const maskId = `${id}-mask`;

  return (
    <div
      className={cn("top-atmosphere", className)}
      data-scroll-fade={scrollFade || undefined}
      aria-hidden="true"
    >
      <div className="top-atmosphere-glow" />
      <svg
        className="top-atmosphere-artwork"
        focusable="false"
        preserveAspectRatio="xMidYMin meet"
        viewBox="0 0 1200 400"
      >
        <defs>
          <pattern
            id={patternId}
            x="0"
            y="0"
            width="21"
            height="21"
            patternUnits="userSpaceOnUse"
          >
            <svg
              focusable="false"
              height="8"
              preserveAspectRatio="xMidYMid meet"
              viewBox="0 0 25 24"
              width="8"
              x="6.5"
              y="6.5"
            >
              <path
                className="top-atmosphere-star"
                d="M22.044 12.695a.77.77 0 0 0-.596-.734c-4.688-1.152-7.18-3.92-7.986-9.924a.358.358 0 0 0-.006-.033.573.573 0 0 0-1.137 0l-.007.033c-.805 6.004-3.298 8.772-7.986 9.924a.77.77 0 0 0-.596.734v.033a.82.82 0 0 0 .625.796c3.3.859 6.851 2.872 7.9 6.022.086.26.332.443.613.454h.037a.673.673 0 0 0 .614-.454c1.048-3.15 4.598-5.163 7.9-6.021a.82.82 0 0 0 .625-.797v-.033Z"
              />
            </svg>
          </pattern>
          <radialGradient
            id={maskGradientId}
            cx="0"
            cy="0"
            r="1"
            gradientTransform="translate(600 80) scale(460 220)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" className="top-atmosphere-mask-stop-inner" />
            <stop offset="0.45" className="top-atmosphere-mask-stop-mid" />
            <stop offset="0.78" className="top-atmosphere-mask-stop-tail" />
            <stop offset="1" className="top-atmosphere-mask-stop-outer" />
          </radialGradient>
          <mask
            id={maskId}
            x="0"
            y="0"
            width="1200"
            height="400"
            maskContentUnits="userSpaceOnUse"
            maskUnits="userSpaceOnUse"
          >
            <rect
              x="0"
              y="0"
              width="1200"
              height="400"
              fill={`url(#${maskGradientId})`}
            />
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="1200"
          height="400"
          fill={`url(#${patternId})`}
          mask={`url(#${maskId})`}
        />
      </svg>
    </div>
  );
}
