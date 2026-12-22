import type { FaceLandmarker, PoseLandmarker } from "@mediapipe/tasks-vision";
import type { Geometry, Point } from "./character-retouch";

// Bundle both runtime files on our origin. A photo is decoded and processed
// on this device. No user-selected URL is used to locate executable code.
const files = {
  wasmLoaderPath: new URL(
    "@mediapipe/tasks-vision/vision_wasm_internal.js",
    import.meta.url,
  ).href,
  wasmBinaryPath: new URL(
    "@mediapipe/tasks-vision/vision_wasm_internal.wasm",
    import.meta.url,
  ).href,
};

type PixelSource = HTMLImageElement | HTMLCanvasElement;
const size = (img: PixelSource) =>
  img instanceof HTMLImageElement
    ? [img.naturalWidth, img.naturalHeight]
    : [img.width, img.height];
function region(
  img: PixelSource,
  x: number,
  y: number,
  w: number,
  h: number,
  max = 960,
) {
  const [width, height] = size(img);
  const left = Math.max(0, x),
    top = Math.max(0, y);
  const cw = Math.min(width, x + w) - left,
    ch = Math.min(height, y + h) - top;
  if (cw < 4 || ch < 4) return;
  const canvas = document.createElement("canvas"),
    scale = Math.min(1, max / Math.max(cw, ch));
  canvas.width = Math.round(cw * scale);
  canvas.height = Math.round(ch * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法读取角色图片");
  ctx.drawImage(img, left, top, cw, ch, 0, 0, canvas.width, canvas.height);
  return {
    canvas,
    map: (points: Point[]) =>
      points.map(({ x, y, visibility }) => ({
        x: x * cw + left,
        y: y * ch + top,
        visibility,
      })),
  };
}

export class CharacterDetection {
  private face?: FaceLandmarker;
  private pose?: PoseLandmarker;
  private queue = Promise.resolve();
  private disposed = false;
  private cache = new WeakMap<PixelSource, Geometry>();
  close() {
    if (this.disposed) return;
    this.disposed = true;
    this.face?.close();
    this.pose?.close();
  }
  private active() {
    if (this.disposed) throw new DOMException("已关闭", "AbortError");
  }
  detect(img: PixelSource, onlyFace = false) {
    const pending = this.queue.then(() => this.read(img, onlyFace));
    this.queue = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  private async read(img: PixelSource, onlyFace: boolean): Promise<Geometry> {
    this.active();
    const cached = this.cache.get(img);
    if (cached) return cached;
    const { FaceLandmarker, PoseLandmarker } =
      await import("@mediapipe/tasks-vision");
    this.active();
    if (!this.face) {
      this.face = await FaceLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: "/vision/face_landmarker.task",
          delegate: "CPU",
        },
        runningMode: "IMAGE",
        numFaces: 3,
        minFaceDetectionConfidence: 0.45,
      });
      if (this.disposed) this.face.close();
      this.active();
    }
    const [width, height] = size(img);
    const whole = region(img, 0, 0, width, height);
    if (!whole) throw new Error("图片尺寸过小");
    const faces = this.face.detect(whole.canvas).faceLandmarks.map(whole.map);
    const bodies: Point[][] = [];
    if (!onlyFace) {
      if (!this.pose) {
        this.pose = await PoseLandmarker.createFromOptions(files, {
          baseOptions: {
            modelAssetPath: "/vision/pose_landmarker_lite.task",
            delegate: "CPU",
          },
          runningMode: "IMAGE",
          numPoses: 3,
          minPoseDetectionConfidence: 0.4,
        });
        if (this.disposed) this.pose.close();
        this.active();
      }
      const result = this.pose.detect(whole.canvas);
      try {
        for (const body of result.landmarks.map(whole.map)) {
          const nose = body[0],
            left = body[11],
            right = body[12];
          if (!nose || !left || !right) continue;
          if (
            [left, right].every(
              (p) => p.y < height && (p.visibility ?? 0) > 0.45,
            )
          )
            bodies.push(body);
          // Long shots need a second pass over the head. Avoid fitting two
          // meshes to one face when the whole image already resolved it.
          const span = Math.max(
            Math.abs(left.x - right.x),
            Math.abs(left.y - nose.y) * 1.4,
            Math.abs(body[7].x - body[8].x) * 2,
          );
          if (
            faces.some(
              (points) =>
                Math.hypot(points[1].x - nose.x, points[1].y - nose.y) <
                span * 0.4,
            )
          )
            continue;
          const head = region(
            img,
            nose.x - span * 0.48,
            nose.y - span * 0.55,
            span * 0.96,
            span,
          );
          if (!head) continue;
          const candidate = this.face.detect(head.canvas).faceLandmarks[0];
          if (candidate) faces.push(head.map(candidate));
        }
      } finally {
        result.close();
      }
    }
    const value = { faces, bodies };
    this.cache.set(img, value);
    return value;
  }
}
