/** Measured Jimeng connection contract, canvas-view.aa2f82f8c1 (gradient readback 2026-11-04). */
export const CONNECTION_FLOW_PERIOD_MS = 2600;
export const CONNECTION_FLOW_BASE = "#008EE5";
export const CONNECTION_FLOW_STOPS: ReadonlyArray<readonly [number, string]> = [
  [0, "#008EE5"],
  [0.1349, "#018FE5"],
  [0.2727, "#14A7EC"],
  [0.4104, "#1CB1E5"],
  [0.5214, "#75CCB9"],
  [0.6037, "#D6B20A"],
  [0.6756, "#E29618"],
  [0.7144, "#E48120"],
  [0.7529, "#E29618"],
  [0.8, "#D6B20A"],
  [0.8528, "#75CCB9"],
  [0.95, "#18ACE9"],
  [1, "#008EE5"],
];

export function connectionFlowWindow(length: number, time: number) {
  const sweep = Math.min(312, Math.max(120, length * 0.55));
  const progress =
    (((time % CONNECTION_FLOW_PERIOD_MS) + CONNECTION_FLOW_PERIOD_MS) %
      CONNECTION_FLOW_PERIOD_MS) /
    CONNECTION_FLOW_PERIOD_MS;
  const head = progress * (length + sweep + 72);
  return { progress, sweep, head, tail: head - sweep };
}

export function connectionFlowTexture(stops = CONNECTION_FLOW_STOPS) {
  const pixels = new Uint8Array(256 * 4);
  for (let index = 0; index < 256; index++) {
    const position = index / 255;
    let next = 1;
    while (next < stops.length - 1 && position > stops[next][0]) next++;
    const [start, from] = stops[next - 1];
    const [end, to] = stops[next];
    const ratio = (position - start) / (end - start);
    for (let channel = 0; channel < 3; channel++) {
      const offset = 1 + channel * 2;
      const a = parseInt(from.slice(offset, offset + 2), 16);
      const b = parseInt(to.slice(offset, offset + 2), 16);
      pixels[index * 4 + channel] = Math.round(a + (b - a) * ratio);
    }
    pixels[index * 4 + 3] = 255;
  }
  return pixels;
}

export type ConnectionFlowView = {
  width: number;
  height: number;
  dpr: number;
  x: number;
  y: number;
  zoom: number;
};

/** Each segment repeats both endpoints for its six vertices. Read them
 * once on mesh changes, never once per animation frame. */
export function connectionFlowBounds(vertices: Float32Array) {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (let i = 0; i < vertices.length; i += 54) {
    left = Math.min(left, vertices[i], vertices[i + 2]);
    top = Math.min(top, vertices[i + 1], vertices[i + 3]);
    right = Math.max(right, vertices[i], vertices[i + 2]);
    bottom = Math.max(bottom, vertices[i + 1], vertices[i + 3]);
  }
  return { left, top, right, bottom };
}

/** Keep the original screen-space raster grid. Outward rounding in blocks
 * avoids resizing the backing buffer for every small change to a curve. */
export function connectionFlowViewport(
  bounds: ReturnType<typeof connectionFlowBounds>,
  view: ConnectionFlowView,
): ConnectionFlowView | null {
  const { x, y, dpr, zoom, width, height } = view;
  // The vertex shader extends each segment by 7 px along both axes.
  const pad = 12;
  const left = x + bounds.left * zoom - pad,
    top = y + bounds.top * zoom - pad;
  const right = x + bounds.right * zoom + pad,
    bottom = y + bounds.bottom * zoom + pad;
  if (
    right <= 0 ||
    bottom <= 0 ||
    left >= width ||
    top >= height ||
    width <= 0 ||
    height <= 0
  )
    return null;
  // fwidth samples 2x2 fragments. Trim an even number of device pixels
  // on each side, including at fractional DPR and odd viewport sizes.
  const step = Math.ceil(32 * dpr) * 2;
  const axis = (from: number, to: number, size: number) => {
    const pixels = Math.max(1, Math.round(size * dpr));
    const unit = size / pixels;
    const start = Math.max(0, Math.floor(from / unit / step) * step);
    const end = Math.min(
      pixels,
      Math.ceil(to / unit / step) * step + (pixels % 2),
    );
    return { offset: start * unit, size: (end - start) * unit };
  };
  const horizontal = axis(left, right, width);
  const vertical = axis(top, bottom, height);
  return {
    x: x - horizontal.offset,
    y: y - vertical.offset,
    zoom,
    dpr,
    width: horizontal.size,
    height: vertical.size,
  };
}

/** World-space arc length uses the same 64/16 segment sampling as the reference. */
export function connectionFlowMesh(path: string, fanout = false) {
  const values = path.replaceAll(/[MC,]/g, " ").trim().split(/\s+/).map(Number);
  if (values.length !== 8 || values.some((value) => !Number.isFinite(value)))
    return new Float32Array();
  const [x0, y0, x1, y1, x2, y2, x3, y3] = values;
  const count = fanout ? 16 : 64;
  const points = new Float32Array((count + 1) * 3);
  points[0] = x0;
  points[1] = y0;
  let length = 0,
    previousX = x0,
    previousY = y0;
  for (let index = 1; index <= count; index++) {
    const t = index / count,
      u = 1 - t;
    const x =
      u ** 3 * x0 + 3 * u ** 2 * t * x1 + 3 * u * t ** 2 * x2 + t ** 3 * x3;
    const y =
      u ** 3 * y0 + 3 * u ** 2 * t * y1 + 3 * u * t ** 2 * y2 + t ** 3 * y3;
    length += Math.hypot(x - previousX, y - previousY);
    points.set([x, y, length], index * 3);
    previousX = x;
    previousY = y;
  }
  if (!length) return new Float32Array();
  const vertices = new Float32Array(count * 54);
  let offset = 0;
  for (let index = 0; index < count; index++) {
    for (const [along, side] of [
      [0, -1],
      [0, 1],
      [1, -1],
      [1, -1],
      [0, 1],
      [1, 1],
    ]) {
      vertices.set(
        [
          points[index * 3],
          points[index * 3 + 1],
          points[index * 3 + 3],
          points[index * 3 + 4],
          points[index * 3 + 2],
          points[index * 3 + 5],
          length,
          along,
          side,
        ],
        offset,
      );
      offset += 9;
    }
  }
  return vertices;
}
