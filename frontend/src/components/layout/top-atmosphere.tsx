import { useId } from "react";
import { cn } from "cn";

/** Subtle Jimeng-style sky-blue radial top wash with a masked 4-point sparkle field. */
export function TopAtmosphere({
  className,
  scrollFade = false,
}: {
  className?: string;
  scrollFade?: boolean;
}) {
  const id = useId();
  const glowId = `${id}-glow`;
  const patternId = `${id}-pattern`;
  const blurId = `${id}-blur`;
  const maskId = `${id}-mask`;

  return (
    <div
      className={cn("top-atmosphere", className)}
      data-scroll-fade={scrollFade || undefined}
      aria-hidden="true"
    >
      <svg
        className="top-atmosphere-artwork"
        focusable="false"
        preserveAspectRatio="xMidYMin meet"
        viewBox="0 0 1200 400"
      >
        <defs>
          <radialGradient
            id={glowId}
            cx="0"
            cy="0"
            r="10"
            gradientTransform="matrix(-1.6461e-13 17.9 -60 3.0403e-12 600 0)"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0" className="top-atmosphere-glow-stop-inner" />
            <stop offset="0.5" className="top-atmosphere-glow-stop-mid" />
            <stop offset="1" className="top-atmosphere-glow-stop-outer" />
          </radialGradient>
          <pattern
            id={patternId}
            x="200"
            y="2"
            width="20.901"
            height="20.959"
            patternUnits="userSpaceOnUse"
            preserveAspectRatio="none"
            viewBox="0 0 20.901 20.959"
          >
            <svg
              focusable="false"
              height="8"
              preserveAspectRatio="xMidYMid meet"
              viewBox="0 0 25 24"
              width="8"
              x="-1.2"
              y="-0.67"
            >
              <path
                className="top-atmosphere-star"
                d="M22.044 12.695a.77.77 0 0 0-.596-.734c-4.688-1.152-7.18-3.92-7.986-9.924a.358.358 0 0 0-.006-.033.573.573 0 0 0-1.137 0l-.007.033c-.805 6.004-3.298 8.772-7.986 9.924a.77.77 0 0 0-.596.734v.033a.82.82 0 0 0 .625.796c3.3.859 6.851 2.872 7.9 6.022.086.26.332.443.613.454h.037a.673.673 0 0 0 .614-.454c1.048-3.15 4.598-5.163 7.9-6.021a.82.82 0 0 0 .625-.797v-.033Z"
              />
            </svg>
          </pattern>
          <filter
            id={blurId}
            x="127.652"
            y="-82.73"
            width="944.696"
            height="412.461"
            colorInterpolationFilters="sRGB"
            filterUnits="userSpaceOnUse"
          >
            <feGaussianBlur stdDeviation="42.1739" />
          </filter>
          <mask
            id={maskId}
            x="127.652"
            y="-82.73"
            width="944.696"
            height="412.461"
            maskContentUnits="userSpaceOnUse"
            maskUnits="userSpaceOnUse"
          >
            <ellipse
              cx="600"
              cy="123.5"
              rx="388"
              ry="121.883"
              className="top-atmosphere-mask-fill"
              filter={`url(#${blurId})`}
            />
          </mask>
        </defs>
        <rect
          className="top-atmosphere-glow"
          width="1200"
          height="400"
          fill={`url(#${glowId})`}
        />
        <rect
          x="200"
          y="2"
          width="800"
          height="320.216"
          fill={`url(#${patternId})`}
          mask={`url(#${maskId})`}
        />
      </svg>
    </div>
  );
}
