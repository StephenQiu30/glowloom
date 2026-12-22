/** Edits are always sampled from the original pixels. Landmark coordinates
 * are ephemeral, in source image pixels, and never part of a subject write. */
export type Point = { x: number; y: number; visibility?: number };
export type Geometry = { faces: Point[][]; bodies: Point[][] };
export type Adjustments = Record<string, number>;
type Warp = Point & { rx: number; ry: number; dx: number; dy: number };
const controls = (names: string) =>
  names.split(" ").map((name) => ({
    label: name.replace("*", ""),
    min: name.endsWith("*") ? 0 : -50,
    max: name.endsWith("*") ? 100 : 50,
  }));
export const retouchControls = {
  脸型: controls(
    "瘦脸 短脸* 下巴长度 小头* 发际线 上半脸 中庭 下半脸 下颌* 颧骨*",
  ),
  美颜: controls("美白* 磨皮* 清晰度* 美白牙齿* 祛法令纹* 祛黑眼圈*"),
  眉眼: controls(
    "眼睛大小* 眼睛宽度 眼尾上扬 眉毛粗细 眼距 眼睛位置 内眼角* 眉毛位置 眉距 眉形 眉毛倾斜",
  ),
  鼻子: controls("鼻子大小 鼻翼* 山根 鼻梁 鼻子位置 鼻尖"),
  嘴唇: controls("嘴巴大小 嘴巴位置 嘴巴宽度 嘴角"),
  身体: controls(
    "颈部* 手臂* 肩宽 瘦身* 瘦腰* 长腿* 胸部 臀部 身体磨皮* 身体提亮*",
  ),
};

const middle = (a: Point, b: Point, t = 0.5): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export function makeWarps(values: Adjustments, geometry: Geometry) {
  const out: Warp[] = [];
  const value = (key: string) => (values[key] ?? 0) / 100;
  function move(p: Point, rx: number, ry: number, dx: number, dy: number) {
    if ((dx || dy) && rx > 0 && ry > 0)
      out.push({ x: p.x, y: p.y, rx, ry, dx, dy });
  }
  for (const f of geometry.faces) {
    const w = distance(f[234], f[454]),
      h = distance(f[10], f[152]);
    if (w < 8 || h < 8) continue;
    const slide = (index: number, dx: number, dy: number, r = 0.23, s = r) =>
      move(f[index], r * w, s * h, dx * w, dy * h);
    // Symmetric pairs use image-left / image-right, independent of the model's handedness.
    for (const [
      sign,
      cheek,
      jaw,
      temple,
      outer,
      inner,
      upper,
      lower,
      brow,
      arch,
      browEnd,
      wing,
      mouth,
    ] of [
      [-1, 234, 172, 127, 33, 133, 159, 145, 107, 105, 70, 98, 61],
      [1, 454, 397, 356, 263, 362, 386, 374, 336, 334, 300, 327, 291],
    ]) {
      slide(
        cheek,
        -sign *
          (0.075 * value("瘦脸") +
            0.046 * value("颧骨") +
            0.05 * value("小头")),
        0,
        0.34,
        0.28,
      );
      slide(
        jaw,
        -sign *
          (0.105 * value("瘦脸") +
            0.055 * value("下颌") +
            0.04 * value("小头")),
        0,
        0.35,
        0.27,
      );
      slide(
        temple,
        -sign * 0.06 * value("小头"),
        0.028 * value("小头"),
        0.32,
        0.34,
      );
      const eyeShift = 0.055 * value("眼距");
      const eyeExpand = 0.026 * value("眼睛大小") + 0.052 * value("眼睛宽度");
      slide(
        outer,
        sign * (eyeExpand + eyeShift),
        -0.042 * value("眼尾上扬"),
        0.137,
        0.096,
      );
      slide(
        inner,
        sign * (eyeShift - eyeExpand - 0.024 * value("内眼角")),
        0,
        0.097,
        0.079,
      );
      slide(
        upper,
        sign * eyeShift,
        -0.014 * value("眼睛大小") - 0.06 * value("眼睛位置"),
        0.13,
        0.055,
      );
      slide(
        lower,
        sign * eyeShift,
        0.014 * value("眼睛大小") - 0.06 * value("眼睛位置"),
        0.13,
        0.055,
      );
      slide(
        brow,
        sign * 0.052 * value("眉距"),
        -0.068 * value("眉毛位置") + 0.044 * value("眉毛倾斜"),
        0.12,
        0.078,
      );
      slide(
        arch,
        0,
        -0.043 * value("眉形") - 0.07 * value("眉毛位置"),
        0.15,
        0.078,
      );
      slide(
        browEnd,
        0,
        -0.06 * value("眉毛位置") - 0.049 * value("眉毛倾斜"),
        0.12,
        0.084,
      );
      const browSize = 0.014 * value("眉毛粗细");
      for (const d of [-1, 1])
        move(
          { x: f[arch].x, y: f[arch].y + d * h * 0.016 },
          w * 0.17,
          h * 0.036,
          0,
          d * browSize * h,
        );
      slide(
        wing,
        sign * (0.048 * value("鼻子大小") - 0.024 * value("鼻翼")),
        0,
        0.13,
        0.105,
      );
      slide(
        mouth,
        sign * (0.06 * value("嘴巴宽度") + 0.047 * value("嘴巴大小")),
        -0.05 * value("嘴角") - 0.036 * value("嘴巴位置"),
        0.14,
        0.11,
      );
    }
    slide(
      10,
      0,
      0.082 * value("发际线") + 0.07 * value("上半脸") + 0.055 * value("小头"),
      0.55,
      0.27,
    );
    slide(
      152,
      0,
      0.122 * value("下巴长度") -
        0.065 * value("短脸") -
        0.038 * value("小头") +
        0.09 * value("下半脸"),
      0.42,
      0.22,
    );
    slide(168, 0, -0.056 * value("山根"), 0.104, 0.13);
    slide(6, 0, -0.061 * value("鼻梁"), 0.08, 0.16);
    slide(
      1,
      0,
      0.043 * value("鼻子大小") -
        0.06 * value("鼻子位置") +
        0.07 * value("中庭"),
      0.17,
      0.15,
    );
    slide(4, 0, -0.035 * value("鼻尖"), 0.081, 0.068);
    slide(
      0,
      0,
      -0.024 * value("嘴巴大小") - 0.04 * value("嘴巴位置"),
      0.18,
      0.061,
    );
    slide(
      17,
      0,
      0.024 * value("嘴巴大小") - 0.04 * value("嘴巴位置"),
      0.18,
      0.061,
    );
  }
  for (const b of geometry.bodies) {
    const shoulder = middle(b[11], b[12]),
      hip = middle(b[23], b[24]);
    const w = distance(b[11], b[12]),
      h = distance(shoulder, hip);
    if (w < 8 || h < 8) continue;
    for (const [i, j, k] of [
      [11, 23, 25],
      [12, 24, 26],
    ]) {
      const sign = b[i].x < shoulder.x ? -1 : 1;
      const waist = middle(b[i], b[j], 0.72),
        chest = middle(b[i], b[j], 0.28);
      move(
        b[i],
        w * 0.45,
        h * 0.35,
        sign * w * (0.21 * value("肩宽") - 0.056 * value("瘦身")),
        h * 0.05 * value("颈部"),
      );
      move(
        chest,
        w * 0.42,
        h * 0.29,
        sign * w * (0.128 * value("胸部") - 0.06 * value("瘦身")),
        0,
      );
      move(
        waist,
        w * 0.42,
        h * 0.36,
        -sign * w * (0.094 * value("瘦腰") + 0.062 * value("瘦身")),
        0,
      );
      move(
        b[j],
        w * 0.43,
        h * 0.33,
        sign * w * (0.124 * value("臀部") - 0.058 * value("瘦身")),
        -h * 0.14 * value("长腿"),
      );
      if ((b[k].visibility ?? 0) > 0.3)
        move(b[k], w * 0.46, h * 0.6, 0, -h * 0.07 * value("长腿"));
      const arm = middle(b[i], b[i + 2]);
      for (const d of [-1, 1])
        move(
          { x: arm.x + d * 0.096 * w, y: arm.y },
          0.16 * w,
          0.32 * h,
          -d * w * 0.035 * value("手臂"),
          0,
        );
    }
  }
  return out;
}

// Accumulate smooth, compact-support displacement fields, then sample once
// with bilinear interpolation. Cost is bounded by each control's region.
export function deformPixels(
  input: Uint8ClampedArray,
  width: number,
  height: number,
  warps: Warp[],
) {
  const output = input.slice();
  if (!warps.length) return output;
  const dx = new Float32Array(width * height),
    dy = new Float32Array(width * height);
  for (const w of warps) {
    const left = Math.max(0, Math.floor(w.x - w.rx)),
      right = Math.min(width, Math.ceil(w.x + w.rx));
    const top = Math.max(0, Math.floor(w.y - w.ry)),
      bottom = Math.min(height, Math.ceil(w.y + w.ry));
    for (let y = top; y < bottom; y++) {
      const row = ((y - w.y) / w.ry) ** 2;
      for (let x = left; x < right; x++) {
        const d = 1 - row - ((x - w.x) / w.rx) ** 2;
        if (d <= 0) continue;
        const a = d * d;
        dx[y * width + x] += a * w.dx;
        dy[y * width + x] += a * w.dy;
      }
    }
  }
  for (let i = 0; i < dx.length; i++) {
    if (!(dx[i] || dy[i])) continue;
    const x = Math.min(width - 1, Math.max(0, (i % width) - dx[i])),
      y = Math.min(height - 1, Math.max(0, Math.floor(i / width) - dy[i]));
    const l = Math.floor(x),
      t = Math.floor(y),
      fx = x - l,
      fy = y - t;
    const p = (t * width + l) * 4,
      q = p + (l < width - 1 ? 4 : 0),
      d = t < height - 1 ? width * 4 : 0;
    for (let channel = 0; channel < 4; channel++) {
      const a = p + channel,
        b = q + channel;
      output[4 * i + channel] =
        ((1 - fx) * input[a] + fx * input[b]) * (1 - fy) +
        ((1 - fx) * input[a + d] + fx * input[b + d]) * fy;
    }
  }
  return output;
}

function paintSkin(
  context: CanvasRenderingContext2D,
  values: Adjustments,
  { faces, bodies }: Geometry,
) {
  const { width, height } = context.canvas;
  const beauty = retouchControls.美颜.some(({ label }) => values[label]);
  const body = values["身体提亮"] || values["身体磨皮"];
  if (!beauty && !body) return;
  const pixels = context.getImageData(0, 0, width, height);
  const blurred = document.createElement("canvas");
  blurred.width = width;
  blurred.height = height;
  const blur = blurred.getContext("2d");
  if (!blur) throw new Error("无法渲染图片");
  blur.filter = "blur(" + Math.max(1.1, Math.min(width, height) / 166) + "px)";
  blur.drawImage(context.canvas, 0, 0);
  const soft = blur.getImageData(0, 0, width, height).data;
  const data = pixels.data;
  function blend(
    center: Point,
    rx: number,
    ry: number,
    light: number,
    soften: number,
    teeth = false,
  ) {
    if (!(light || soften) || rx < 1 || ry < 1) return;
    const right = Math.min(width, Math.ceil(center.x + rx)),
      bottom = Math.min(height, Math.ceil(center.y + ry));
    for (let y = Math.max(0, Math.floor(center.y - ry)); y < bottom; y++) {
      for (let x = Math.max(0, Math.floor(center.x - rx)); x < right; x++) {
        const d = 1 - ((x - center.x) / rx) ** 2 - ((y - center.y) / ry) ** 2;
        if (d <= 0) continue;
        const i = (y * width + x) * 4;
        if (teeth && (data[i + 1] < 98 || Math.abs(data[i] - data[i + 2]) > 58))
          continue;
        const weight = Math.min(1, d * 2.4);
        for (let channel = i; channel < i + 3; channel++) {
          const base = data[channel],
            delta = soft[channel] - base;
          const smooth = soften > 0 ? Math.max(0, 1 - Math.abs(delta) / 45) : 1;
          data[channel] =
            base + weight * (delta * soften * smooth + (255 - base) * light);
        }
      }
    }
  }
  if (beauty)
    for (const f of faces) {
      const w = distance(f[234], f[454]),
        h = distance(f[10], f[152]);
      blend(
        middle(f[10], f[152]),
        w * 0.55,
        h * 0.56,
        (values["美白"] ?? 0) * 0.0019,
        (values["磨皮"] ?? 0) * 0.009 - (values["清晰度"] ?? 0) * 0.009,
      );
      blend(
        middle(f[13], f[14]),
        distance(f[61], f[291]) * 0.46,
        h * 0.047,
        (values["美白牙齿"] ?? 0) * 0.0038,
        0,
        true,
      );
      for (const [eye, corner, wing] of [
        [145, 61, 98],
        [374, 291, 327],
      ]) {
        blend(
          { x: f[eye].x, y: f[eye].y + h * 0.046 },
          w * 0.14,
          h * 0.063,
          (values["祛黑眼圈"] ?? 0) * 0.0014,
          (values["祛黑眼圈"] ?? 0) * 0.006,
        );
        blend(
          middle(f[corner], f[wing]),
          w * 0.095,
          h * 0.124,
          (values["祛法令纹"] ?? 0) * 0.00092,
          (values["祛法令纹"] ?? 0) * 0.009,
        );
      }
    }
  if (body)
    for (const b of bodies) {
      const w = distance(b[11], b[12]);
      const light = (values["身体提亮"] ?? 0) * 0.0016,
        soften = (values["身体磨皮"] ?? 0) * 0.0075;
      for (const [i, j, k] of [
        [11, 23, 25],
        [12, 24, 26],
      ]) {
        for (const [from, to] of [
          [i, i + 2],
          [i + 2, i + 4],
          [j, k],
          [k, k + 2],
        ]) {
          if ((b[from].visibility ?? 0) > 0.4)
            blend(
              middle(b[from], b[to]),
              w * 0.21,
              distance(b[from], b[to]) * 0.7,
              light,
              soften,
            );
        }
      }
      blend(
        middle(middle(b[11], b[12]), middle(b[23], b[24])),
        w * 0.62,
        distance(b[11], b[23]) * 0.68,
        light,
        soften,
      );
    }
  context.putImageData(pixels, 0, 0);
}

export function renderCharacter(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
  geometry: Geometry,
  values: Adjustments,
  preview = false,
) {
  const max = preview ? 1100 : 4096;
  const scale = Math.min(
    1,
    max / Math.max(image.naturalWidth, image.naturalHeight),
  );
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("无法打开图片编辑器");
  const { width, height } = canvas;
  context.drawImage(image, 0, 0, width, height);
  const scaled = (points: Point[]) =>
    points.map((p) => ({ ...p, x: p.x * scale, y: p.y * scale }));
  const fit = {
    faces: geometry.faces.map(scaled),
    bodies: geometry.bodies.map(scaled),
  };
  paintSkin(context, values, fit);
  const warps = makeWarps(values, fit);
  if (!warps.length) return;
  const pixels = context.getImageData(0, 0, width, height);
  pixels.data.set(deformPixels(pixels.data, width, height, warps));
  context.putImageData(pixels, 0, 0);
}
