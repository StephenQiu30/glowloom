import { describe, expect, it } from "@jest/globals";
import { PerspectiveCamera, Vector3 } from "three";
import {
  editDirector,
  emptyDirectorConfig,
  readDirector,
} from "@/components/canvas-editor/director/director-model";
import {
  buildDirectorStage,
  readDirectorStage,
  stageAngles,
  stageMoves,
  type StagePlan,
} from "@/components/canvas-editor/director/director-stage";

const plan: StagePlan = {
  灯光: "日光",
  机位: "正面全景",
  运镜: "推近",
  布景: [
    { 物件: "男性", 位置: "左中", 动作: "向右走" },
    { 物件: "女性", 位置: "右中", 动作: "面向左" },
    { 物件: "长椅", 位置: "后中", 动作: "面向前" },
  ],
};
const opts = {
  prompt: "两个人在公园碰面",
  actor: "detailed",
  duration: 3,
} as const;
describe("搭景方案", () => {
  it("只允许内置物件及有限枚举，不接受附件、路径、空清单、超长或非结构化回答", () => {
    const value = {
      灯光: plan.灯光,
      机位: plan.机位,
      运镜: plan.运镜,
      人物: [
        { 人物: "男性", 位置: "左中", 动作: "向右走" },
        { 人物: "女性", 位置: "右中", 动作: "面向左" },
      ],
      道具: [{ 物件: "长椅", 数量: "1", 位置: "后中" }],
    };
    expect(readDirectorStage(JSON.stringify(value))).toEqual(plan);
    const item = value.道具[0];
    for (const answer of [
      { 人物: [], 道具: [] },
      { 道具: Array(9).fill(item) },
      { 道具: [{ ...item, 数量: "8" }] },
      { 道具: [{ ...item, 物件: "/foreign.glb" }] },
      { 道具: [{ ...item, id: "user" }] },
      { 人物: [{ ...value.人物[0], 位置: "桌上" }] },
      { 灯光: "..." },
      { source: "url" },
    ])
      expect(() =>
        readDirectorStage(JSON.stringify({ ...value, ...answer })),
      ).toThrow(/搭景/);
    expect(() => readDirectorStage("server: hello")).toThrow(/搭景/);
  });
  it("相同道具逐个实例化，保留中间物件并分散左右两侧，所有实例均可独立编辑", () => {
    const pairs = readDirectorStage(
      JSON.stringify({
        灯光: "影棚",
        机位: "俯拍",
        运镜: "固定",
        人物: [],
        道具: [
          { 物件: "方桌", 数量: "1", 位置: "正中" },
          { 物件: "椅子", 数量: "2", 位置: "正中" },
        ],
      }),
    );
    expect(pairs.布景.map((row) => row.位置)).toEqual(["正中", "左中", "右中"]);
    const next = buildDirectorStage(emptyDirectorConfig(), pairs, opts);
    expect(new Set(next.objects.map((o) => o.id)).size).toBe(3);
    expect(next.objects.map((o) => o.builtin_model)).toEqual([
      "kenney-table",
      "kenney-chair",
      "kenney-chair",
    ]);
  });
  it("可将一个方案作为一次场景编辑保存，切回旧镜头和撤销时保留原始机位、灯光和对象", () => {
    const source = editDirector(
      editDirector(emptyDirectorConfig(), {
        type: "add-object",
        primitive: "box",
      }),
      { type: "add-light", light: "point" },
    );
    source.mode = "dynamic";
    const previous = structuredClone(source);
    const result = buildDirectorStage(source, plan, opts);
    expect(source).toEqual(previous);
    expect(result.id).toBe(source.id);
    expect(result.objects[0]).toEqual(source.objects[0]);
    expect(result.cameras[0]).toEqual(source.cameras[0]);
    expect(result.lights).toEqual(source.lights);
    expect(result.shots[0]).toEqual(source.shots[0]);
    const [person, other, bench] = result.objects.slice(1);
    expect(person.builtin_actor).toBe("male_standard");
    expect(person.transform.position[0]).toBeGreaterThan(
      source.objects[0].transform.position[0],
    );
    expect(person.transform.position[0]).toBeLessThan(
      other.transform.position[0],
    );
    expect(person.keyframes.at(-1)!.transform.position[0]).toBeGreaterThan(
      person.transform.position[0],
    );
    expect(person.motion_clips?.[0]).toMatchObject({
      source_animation: "Walk_Loop",
      duration: 3,
    });
    expect(other.transform.rotation[1]).toBeCloseTo(-Math.PI / 2);
    expect(bench.kind).toBe("model");
    expect(bench.transform.position[2]).toBeLessThan(
      other.transform.position[2],
    );
    const camera = result.cameras.at(-1)!;
    expect(camera.keyframes.at(-1)?.time).toBe(3);
    expect(result.shots.at(-1)).toMatchObject({
      id: result.active_shot_id,
      camera_id: camera.id,
      prompt: opts.prompt,
      duration: 3,
      camera_move: "push_in",
    });
    expect(readDirector(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });
  it("静态模式保留朝向，简易人模、相机和道具不写入动态轨道", () => {
    const result = buildDirectorStage(emptyDirectorConfig(), plan, {
      ...opts,
      actor: "simple",
    });
    expect(result.objects[0].primitive).toBe("character");
    expect(
      result.objects.every(
        (o) => !o.keyframes.length && !o.motion_clips?.length,
      ),
    ).toBe(true);
    expect(result.cameras.at(-1)?.keyframes).toEqual([]);
    expect(result.shots.at(-1)?.camera_move).toBe("static");
    expect(result.lights.length).toBeGreaterThan(0);
  });
  it("桌面道具与桌子同组，重复物件分开摆放，竖构图后移机位", () => {
    const base = emptyDirectorConfig();
    base.ground!.height = 1;
    const table: StagePlan = {
      ...plan,
      布景: [
        { 物件: "台灯", 位置: "桌上", 动作: "面向前" },
        { 物件: "方桌", 位置: "正中", 动作: "面向前" },
        { 物件: "椅子", 位置: "右中", 动作: "面向前" },
        { 物件: "椅子", 位置: "右中", 动作: "面向前" },
      ],
    };
    const wide = buildDirectorStage(base, table, opts);
    const tall = buildDirectorStage(
      { ...base, aspect_ratio: "9:16" },
      table,
      opts,
    );
    const [lamp, desk, a, b] = wide.objects.map((o) => o.transform.position);
    expect(lamp).toEqual([desk[0], desk[1] + 0.75, desk[2]]);
    expect(desk[1]).toEqual(1);
    expect(a).not.toEqual(b);
    expect(tall.cameras.at(-1)!.transform.position[2]).toBeGreaterThan(
      wide.cameras.at(-1)!.transform.position[2],
    );
  });
  it("小件成组排布，推近后完整入镜且镜头不混入旧场物件", () => {
    const source = emptyDirectorConfig();
    source.mode = "dynamic";
    const old = buildDirectorStage(
      source,
      {
        ...plan,
        布景: [...plan.布景, { 物件: "树木", 位置: "右后", 动作: "面向前" }],
      },
      opts,
    );
    const next = buildDirectorStage(
      old,
      {
        ...plan,
        布景: Array.from({ length: 8 }, (_, i) => ({
          物件: "花卉",
          位置: i % 2 === 0 ? "左中" : "右中",
          动作: "面向前",
        })),
      },
      opts,
    );
    const flowers = next.objects.slice(old.objects.length);
    const xs = flowers.map((f) => f.transform.position[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(2);
    expect(
      new Set(flowers.map((f) => f.transform.position[2])).size,
    ).toBeGreaterThan(1);
    const camera = next.cameras.at(-1)!;
    const [x, , z] = camera.transform.position;
    const tree = old.objects.at(-1)!.transform.position;
    const slope = (Math.tan((camera.fov * Math.PI) / 360) * 16) / 9;
    expect(Math.abs(x - tree[0])).toBeGreaterThan(slope * (z - tree[2]) + 1);
    const end = camera.keyframes.at(-1)!.transform.position;
    expect(end[2]).toBeLessThan(z);
    for (const flower of flowers) {
      const [fx, , fz] = flower.transform.position;
      expect(Math.abs(x - fx) + 0.1).toBeLessThan((end[2] - fz) * slope);
    }
  });
  it("竖屏单一小道具推拉不穿模，推近后机位仍有空间容纳主体", () => {
    const base = emptyDirectorConfig();
    base.mode = "dynamic";
    base.aspect_ratio = "9:16";
    const stage = buildDirectorStage(
      base,
      { ...plan, 布景: [{ 物件: "花卉", 位置: "正中", 动作: "面向前" }] },
      opts,
    );
    const camera = stage.cameras.at(-1)!;
    const end = camera.keyframes.at(-1)!.transform.position;
    expect(end[2]).toBeLessThan(camera.transform.position[2]);
    expect(end[2]).toBeGreaterThan(
      0.2 / Math.tan((camera.fov * Math.PI) / 360) + 0.1,
    );
  });
  it.each(stageAngles.map(([, angle]) => angle))(
    "追加 %s 并运镜时，旧场地不穿入新取景，旧镜头构图不变",
    (angle) => {
      const initial = emptyDirectorConfig();
      initial.mode = "dynamic";
      const park = {
        ...plan,
        布景: [
          ...plan.布景,
          { 物件: "树木", 位置: "右后", 动作: "面向前" } as const,
        ],
      };
      const old = buildDirectorStage(initial, park, opts);
      for (const move of stageMoves) {
        const next = buildDirectorStage(
          old,
          { ...park, 机位: angle, 运镜: move },
          opts,
        );
        const newShot = next.cameras.at(-1)!;
        expect(next.objects.slice(0, old.objects.length)).toEqual(old.objects);
        const tests = [
          { camera: newShot, foreign: old.objects },
          {
            camera: old.cameras.at(-1)!,
            foreign: next.objects.slice(old.objects.length),
          },
        ];
        for (const { camera, foreign } of tests) {
          const lens = new PerspectiveCamera(
            camera.fov,
            16 / 9,
            camera.near,
            camera.far,
          );
          for (const frame of [camera, ...camera.keyframes]) {
            lens.position.fromArray(frame.transform.position);
            lens.lookAt(new Vector3().fromArray(frame.target ?? camera.target));
            lens.updateMatrixWorld();
            for (const object of foreign) {
              const point = new Vector3().fromArray(object.transform.position);
              if (object.builtin_model === "kenney-tree") point.y += 3;
              const projected = point.project(lens);
              expect(
                Math.max(
                  Math.abs(projected.x),
                  Math.abs(projected.y),
                  Math.abs(projected.z),
                ),
              ).toBeGreaterThan(1);
            }
          }
        }
      }
    },
  );
  it("没有配套桌子时给出可修正的提示，机位满时不修改原场景", () => {
    const source = emptyDirectorConfig();
    expect(() =>
      buildDirectorStage(
        source,
        { ...plan, 布景: [{ 物件: "台灯", 位置: "桌上", 动作: "面向前" }] },
        opts,
      ),
    ).toThrow(/桌/);
    for (let i = 1; i < 16; i++)
      source.cameras.push({ ...source.cameras[0], id: crypto.randomUUID() });
    expect(() => buildDirectorStage(source, plan, opts)).toThrow(/机位/);
    expect(source.objects).toEqual([]);
  });
});
