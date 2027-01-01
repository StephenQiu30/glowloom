import { Scan, Square } from "lucide-react";

export function MediaRatioIcon({
  width,
  height,
  size = 24,
}: {
  width: number;
  height: number;
  size?: number;
}) {
  const longSide = Math.max(width, height);

  return (
    <span
      aria-hidden="true"
      className={
        size === 24
          ? "grid h-7 w-9 shrink-0 place-items-center"
          : "grid shrink-0 place-items-center"
      }
      style={size === 24 ? undefined : { width: size, height: size }}
    >
      {width > 0 && height > 0 ? (
        <Square
          preserveAspectRatio="none"
          style={{
            width: (width / longSide) * size,
            height: (height / longSide) * size,
          }}
        />
      ) : (
        <Scan className="size-6" />
      )}
    </span>
  );
}
