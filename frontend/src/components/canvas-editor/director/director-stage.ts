import { Box3, Vector3 } from "three";
import { z } from "zod";
import { separateDirectorStage } from "./director-stage-framing";
import { directorAspectRatio } from "./director-view-layout";
import {
  createDirectorActor,
  createDirectorModel,
  DIRECTOR_ACTORS,
} from "./director-assets";
import {
  directorCameraPreset,
  DIRECTOR_CAMERA_PRESETS,
} from "./director-cameras";
import {
  applyDirectorEnvironment,
  DIRECTOR_ENVIRONMENTS,
} from "./director-environment";
import {
  editDirector,
  newDirectorShot,
  readDirector,
  type Director,
  type DirectorObject,
} from "./director-model";
import {
  DIRECTOR_MODELS,
  type DirectorBuiltinModel,
} from "./director-model-catalog";
import { DIRECTOR_BUILTIN_MOTION_PRESETS } from "./director-motion-catalog";
import { placeDirectorMotionClip } from "./director-motion-model";
import {
  actorPathFrames,
  cameraMotionFrames,
  CAMERA_MOTIONS,
} from "./director-paths";

const cast = DIRECTOR_ACTORS.filter((a) => a.shape === "standard").map((a) => ({
  ...a,
  label: a.name.split(" · ")[0],
}));
export const stageProps = DIRECTOR_MODELS.map((a) => a.name);
export const stageObjects = [...cast.map((a) => a.label), ...stageProps];
export const stageAngles = DIRECTOR_CAMERA_PRESETS.filter(([id]) =>
  ["medium", "wide", "top", "high45", "low"].includes(id),
);
export const stageMoves = [
  "固定",
  ...CAMERA_MOTIONS.filter(([id]) =>
    ["push_in", "pull_out", "pan_left", "pan_right"].includes(id),
  ).map(([, name]) => name),
];
export const groundPositions = [
  "左前",
  "左中",
  "左后",
  "前中",
  "正中",
  "后中",
  "右前",
  "右中",
  "右后",
] as const;
export const stagePositions = [...groundPositions, "桌上"] as const;
export const orientations = ["面向前", "面向左", "面向右", "背向镜头"] as const;
export const stageActions = [
  ...orientations,
  "向左走",
  "向右走",
  "向前走",
  "向后走",
] as const;
export const stageLimit = 8;
export class StagePlanError extends Error {}

const stageCamera = {
  灯光: z.enum(DIRECTOR_ENVIRONMENTS.map(([, name]) => name)),
  机位: z.enum(stageAngles.map(([, name]) => name)),
  运镜: z.enum(stageMoves),
};
const items = z.strictObject({
  物件: z.enum(stageProps),
  数量: z.enum(Array.from({ length: stageLimit }, (_, i) => String(i + 1))),
  位置: z.enum(stagePositions),
});
export function stageSchema(prompt: string) {
  const namedProp = stageProps.some((name) => prompt.includes(name));
  return z.strictObject({
    ...stageCamera,
    人物: z
      .array(
        z.strictObject({
          人物: z.enum(cast.map((a) => a.label)),
          位置: z.enum(groundPositions),
          动作: z.enum(stageActions),
        }),
      )
      .max(stageLimit),
    道具: z
      .array(items)
      .min(namedProp ? 1 : 0)
      .max(stageLimit),
  });
}
type Entry = {
  物件: string;
  位置: (typeof stagePositions)[number];
  动作: (typeof stageActions)[number];
};
export type StagePlan = Omit<
  z.infer<ReturnType<typeof stageSchema>>,
  "人物" | "道具"
> & { 布景: Entry[] };
export type StageSettings = {
  prompt: string;
  actor: "simple" | "detailed";
  duration: number;
};

const sides: Partial<Record<Entry["位置"], Entry["位置"][]>> = {
  前中: ["左前", "右前"],
  正中: ["左中", "右中"],
  后中: ["左后", "右后"],
};
export function readDirectorStage(text: string, prompt = ""): StagePlan {
  try {
    const { 人物, 道具, ...camera } = stageSchema(prompt).parse(
      JSON.parse(text),
    );
    const 布景: Entry[] = 人物.map(({ 人物, ...pose }) => ({
      物件: 人物,
      ...pose,
    }));
    const occupied = new Set<Entry["位置"]>(
      [...人物, ...道具].map((row) => row.位置),
    );
    for (const { 物件, 数量, 位置 } of 道具) {
      const pair = sides[位置];
      const positions =
        Number(数量) === 2 && pair && pair.every((p) => !occupied.has(p))
          ? pair
          : Array<Entry["位置"]>(Number(数量)).fill(位置);
      for (const point of positions) {
        occupied.add(point);
        布景.push({ 物件, 位置: point, 动作: "面向前" });
      }
    }
    if (布景.length && 布景.length <= stageLimit) return { ...camera, 布景 };
  } catch {
    // Never send a malformed or untrusted model response to the editor.
  }
  throw new StagePlanError(
    `未能生成有效的搭景方案，请将场景精简至 ${stageLimit} 个物件以内后重试`,
  );
}
export function reviewStagePlan(plan: StagePlan, dynamic: boolean): StagePlan {
  return {
    ...plan,
    运镜: dynamic ? plan.运镜 : "固定",
    布景: plan.布景.map((item) => {
      if ((dynamic && isStageActor(item.物件)) || !item.动作.endsWith("走"))
        return item;
      return {
        ...item,
        动作:
          orientations.find((label) => angles[label] === angles[item.动作]) ??
          "面向前",
      };
    }),
  };
}
export function isStageActor(name: string) {
  return cast.some((a) => a.label === name);
}
const angles: Record<Entry["动作"], number> = {
  面向前: 0,
  面向左: -Math.PI / 2,
  面向右: Math.PI / 2,
  背向镜头: Math.PI,
  向左走: -Math.PI / 2,
  向右走: Math.PI / 2,
  向前走: 0,
  向后走: Math.PI,
};
function newObject(
  scene: Director,
  item: Entry,
  actor: StageSettings["actor"],
) {
  const preset = DIRECTOR_MODELS.find((p) => p.name === item.物件);
  if (preset)
    return {
      object: createDirectorModel(preset),
      height: preset.heightM,
      preset,
    };
  const role = cast.find((a) => a.label === item.物件);
  if (!role) throw new StagePlanError("请选择可用的角色或道具");
  if (actor === "detailed")
    return { object: createDirectorActor(role.id), height: role.heightM };
  const simple = editDirector(scene, {
    type: "add-object",
    primitive: "character",
  }).objects.at(-1)!;
  simple.name = role.label;
  return { object: simple, height: role.heightM };
}

function walk(object: DirectorObject, duration: number, distance: number) {
  const angle = object.transform.rotation[1];
  object.keyframes = actorPathFrames(
    object.transform,
    [
      { x: 0, z: 0 },
      { x: distance * Math.sin(angle), z: distance * Math.cos(angle) },
    ],
    0,
    duration,
    true,
  );
  if (object.kind !== "actor") return;
  const motion = DIRECTOR_BUILTIN_MOTION_PRESETS.find(
    (p) => p.name === "Walk_Loop",
  )!;
  const id = crypto.randomUUID();
  object.motion_clips = placeDirectorMotionClip(
    [],
    {
      id,
      name: motion.label,
      source_animation: motion.name,
      start: 0,
      duration,
      playback_rate: 1,
      loop: true,
    },
    duration,
  );
  object.active_motion_clip_id = id;
}

type Placement = {
  object: DirectorObject;
  preset?: DirectorBuiltinModel;
  height: number;
  item: Entry;
};
function footprint({ preset, height, item }: Placement) {
  if (!preset) return { width: height / 2, depth: height / 2 };
  const { widthM, depthM } = preset;
  return Math.abs(angles[item.动作]) === Math.PI / 2
    ? { width: depthM, depth: widthM }
    : { width: widthM, depth: depthM };
}

function arrange(scene: Director, items: Placement[], duration: number) {
  const ground = scene.ground?.height ?? 0;
  const table = items.find(
    (p) =>
      p.preset &&
      ["kenney-table", "kenney-desk"].includes(p.preset.id) &&
      p.item.位置 !== "桌上",
  );
  // Keep empty space around actors for movement. Scale prop groups from their GLB bounds.
  const groups = stagePositions.map((cell) => {
    const objects = items.filter(({ item }) => item.位置 === cell);
    const columns = Math.ceil(Math.sqrt(objects.length));
    const rows = columns ? Math.ceil(objects.length / columns) : 0;
    const pitch = Math.max(
      0,
      ...objects.map((o) => {
        const { width, depth } = footprint(o);
        return Math.max(width, depth) * 1.15;
      }),
    );
    return { cell, objects, columns, rows, pitch };
  });
  const stride = Math.max(
    ...items.map((p) => (p.preset ? 0 : p.height)),
    ...groups.map((g) => (g.cell === "桌上" ? 0 : g.columns * g.pitch)),
  );
  const bounds = new Box3();
  for (const { cell, objects, columns, rows, pitch } of groups) {
    objects.forEach((placement, i) => {
      const { object, item, preset, height } = placement;
      const { width, depth } = footprint(placement);
      const row = Math.floor(i / columns);
      const count = Math.min(columns, objects.length - row * columns);
      const dx = ((i % columns) - (count - 1) / 2) * pitch;
      const dz = (row - (rows - 1) / 2) * pitch;
      let position: number[];
      if (cell === "桌上") {
        if (!table || !preset || height > table.height)
          throw new StagePlanError("请先摆放方桌或办公桌，桌上仅可放小件道具");
        const top = footprint(table);
        if (
          Math.abs(dx) * 2 + width > top.width ||
          Math.abs(dz) * 2 + depth > top.depth
        )
          throw new StagePlanError("桌面空间不足，请减少桌上物件或调整朝向");
        const [x, y, z] = table.object.transform.position;
        position = [x + dx, y + table.height, z + dz];
      } else {
        const x = cell.includes("左") ? -1 : cell.includes("右") ? 1 : 0;
        const z = cell.includes("后") ? -1 : cell.includes("前") ? 1 : 0;
        position = [stride * x + dx, ground, stride * z + dz];
      }
      object.transform.position = position;
      object.transform.rotation[1] = angles[item.动作];
      if (!preset && scene.mode === "dynamic" && item.动作.endsWith("走"))
        walk(object, duration, stride);
      for (const point of [
        position,
        object.keyframes.at(-1)?.transform.position,
      ]) {
        if (!point) continue;
        const [x, y, z] = point;
        bounds.expandByPoint(new Vector3(x - width / 2, y, z - depth / 2));
        bounds.expandByPoint(
          new Vector3(x + width / 2, y + height, z + depth / 2),
        );
      }
    });
  }
  return bounds;
}

function frameStage(plan: StagePlan, scene: Director, bounds: Box3) {
  const kind = stageAngles.find(([, label]) => label === plan.机位)![0];
  const camera = directorCameraPreset(kind);
  const center = bounds.getCenter(new Vector3());
  const direction = new Vector3()
    .fromArray(camera.transform.position)
    .sub(new Vector3().fromArray(camera.target))
    .normalize();
  const aspect = directorAspectRatio(scene.aspect_ratio);
  const tangent = Math.tan((camera.fov * Math.PI) / 360);
  const up = new Vector3(0, direction.z, -direction.y);
  // Project all corners onto the optical axes. Leave space for the dolly motion.
  let distance = 0;
  for (const edge of [bounds.min, bounds.max])
    for (const y of [bounds.min.y, bounds.max.y])
      for (const z of [bounds.min.z, bounds.max.z]) {
        const p = new Vector3(edge.x, y, z).sub(center);
        distance = Math.max(
          distance,
          p.dot(direction) +
            Math.max(Math.abs(p.x) / aspect, Math.abs(p.dot(up))) / tangent,
        );
      }
  distance *= kind === "wide" ? 1.18 : 1.04;
  const travel = Math.min(2, distance / 5);
  if (plan.运镜 === "推近" && scene.mode === "dynamic") distance += travel;
  const position = center.clone().addScaledVector(direction, distance);
  position.y = Math.max((scene.ground?.height ?? 0) + camera.near, position.y);
  camera.transform.position = position.toArray();
  camera.target = center.toArray();
  camera.focus_distance = position.distanceTo(center);
  return { camera, kind, travel, pan: Math.atan(tangent * aspect) / 5 };
}

/** Construct an isolated preview. Only the reviewed scene is committed to canvas history. */
export function buildDirectorStage(
  source: Director,
  plan: StagePlan,
  settings: StageSettings,
): Director {
  const base = readDirector(source);
  if (base.cameras.length >= 16)
    throw new StagePlanError("机位已满，请先移除闲置机位");
  if (base.shots.length >= 128)
    throw new StagePlanError("镜头已满，请先移除闲置镜头");
  if (base.objects.length + plan.布景.length > 128)
    throw new StagePlanError("物件数量超出上限，请先减少布景");
  const lighting = DIRECTOR_ENVIRONMENTS.find(
    ([, name]) => name === plan.灯光,
  )![0];
  const scene = base.lights.length
    ? base
    : applyDirectorEnvironment(base, lighting);
  const items = plan.布景.map((item) => ({
    item,
    ...newObject(scene, item, settings.actor),
  }));
  const bounds = arrange(scene, items, settings.duration);
  const { camera, kind, travel, pan } = frameStage(plan, scene, bounds);
  const shot = newDirectorShot(camera.id, `镜头 ${scene.shots.length + 1}`);
  shot.prompt = settings.prompt.trim();
  shot.duration = settings.duration;
  shot.shot_size = kind === "wide" ? "wide" : "medium";
  const move = CAMERA_MOTIONS.find(([, label]) => label === plan.运镜);
  if (move && scene.mode === "dynamic") {
    shot.camera_move = move[0];
    camera.keyframes = cameraMotionFrames(camera, move[0], 0, shot.duration, {
      travel,
      pan,
    });
  }
  const objects = items.map((p) => p.object);
  if (!separateDirectorStage(scene, objects, camera, bounds))
    throw new StagePlanError("机位无法避开原场景，请更换角度或使用新的导演台");
  scene.objects.push(...objects);
  scene.cameras.push(camera);
  scene.shots.push(shot);
  scene.active_shot_id = shot.id;
  return readDirector(scene);
}
