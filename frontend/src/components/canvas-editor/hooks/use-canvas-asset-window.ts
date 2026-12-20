import { useLayoutEffect, useRef, useState } from "react";

const initialItems = 64;
const overscanRows = 3;

type WindowRange = {
  first: number;
  end: number;
  top: number;
  bottom: number;
};

// Grid columns follow the panel's container query. Measure a real item so
// density, font size and list/grid changes use the same units as scrolling.
export function useCanvasAssetWindow(count: number, layout: "grid" | "list") {
  const viewport = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<WindowRange>();
  const windowed = count > initialItems;
  useLayoutEffect(() => {
    const element = viewport.current;
    const list = element?.querySelector("ul");
    if (!windowed || !element || !list) return;

    let columns = 1;
    let stride = 0;
    const update = () => {
      if (!stride || !element.clientHeight) return;
      const rows = Math.ceil(count / columns);
      const first = Math.max(
        0,
        Math.min(rows - 1, Math.floor(element.scrollTop / stride)) -
          overscanRows,
      );
      const end = Math.min(
        rows,
        Math.ceil((element.scrollTop + element.clientHeight) / stride) +
          overscanRows,
      );
      const next = {
        first: first * columns,
        end: Math.min(count, end * columns),
        top: first * stride,
        bottom: (rows - end) * stride,
      };
      setRange((old) =>
        old &&
        old.first === next.first &&
        old.end === next.end &&
        old.top === next.top &&
        old.bottom === next.bottom
          ? old
          : next,
      );
    };
    const measure = () => {
      const height = list.firstElementChild?.getBoundingClientRect().height;
      if (!height) return;
      const style = getComputedStyle(list);
      columns =
        layout === "grid" ? style.gridTemplateColumns.split(" ").length : 1;
      stride = height + (Number.parseFloat(style.rowGap) || 0);
      update();
    };
    measure();
    const observer = globalThis.ResizeObserver && new ResizeObserver(measure);
    observer?.observe(element);
    observer?.observe(list);
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      observer?.disconnect();
      element.removeEventListener("scroll", update);
    };
  }, [count, layout, windowed]);

  const current = windowed && range && range.first < count ? range : undefined;
  return {
    viewport,
    first: current?.first ?? 0,
    end: current?.end ?? (windowed ? initialItems : count),
    padding: current && {
      paddingTop: current.top,
      paddingBottom: current.bottom,
    },
  };
}
