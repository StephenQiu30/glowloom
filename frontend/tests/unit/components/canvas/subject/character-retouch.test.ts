import { it, expect } from "@jest/globals";
import {
  deformPixels,
  retouchControls,
  makeWarps,
} from "@/components/canvas-editor/subject/character-retouch";

it("滑块默认值不改变图片，未定位到目标不变形", () => {
  expect(makeWarps({}, { faces: [], bodies: [] })).toHaveLength(0);
  expect(
    makeWarps({ 眼睛大小: 100, 肩宽: 10 }, { faces: [], bodies: [] }),
  ).toHaveLength(0);
  expect(
    retouchControls["眉眼"].find((c) => c.label === "眼睛大小"),
  ).toMatchObject({ min: 0, max: 100 });
  expect(
    retouchControls["脸型"].find((c) => c.label === "下巴长度"),
  ).toMatchObject({ min: -50, max: 50 });
});
it("像素位移仅限指定区域，采样自原图且不修改输入", () => {
  const data = new Uint8ClampedArray(13 * 13 * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = i / 4;
    data[i + 3] = 255;
  }
  const copy = data.slice();
  const output = deformPixels(data, 13, 13, [
    { x: 6, y: 6, rx: 4, ry: 4, dx: 2, dy: 0 },
  ]);
  expect(output[4 * (6 * 13 + 6)]).toBe(data[4 * (6 * 13 + 4)]);
  expect(output[0]).toBe(data[0]);
  expect(output[4 * (6 * 13 + 1)]).toBe(data[4 * (6 * 13 + 1)]);
  expect(output[3 + 4 * 85]).toBe(255);
  expect(data).toEqual(copy);
});
