import { useState } from "react";
import { render } from "../../../feedback";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { ProjectPickerFilters } from "@/components/media/project-picker-filters";
import { defaultProjectPickerFilter } from "@/components/media/project-picker";

import { afterEach, expect, it } from "@jest/globals";

afterEach(cleanup);
function Fixture() {
  const [value, setValue] = useState(defaultProjectPickerFilter);
  return (
    <>
      <ProjectPickerFilters kind="image" value={value} onChange={setValue} />
      <output>{JSON.stringify(value)}</output>
    </>
  );
}
it("全部条件常驻，各组多选、取消及清空互不干扰", () => {
  render(<Fixture />);
  const open = (name: string) =>
    fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });
  const toggle = (name: string) =>
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name }));
  const state = () =>
    JSON.parse(screen.getByRole("status", { hidden: true }).textContent!);
  expect(screen.getByRole("combobox", { name: "素材来源" })).toBeTruthy();
  expect(screen.getByLabelText("开始日期")).toBeTruthy();
  expect(screen.getByLabelText("结束日期（包含当天）")).toBeTruthy();
  expect(screen.getByRole("button", { name: "图片比例" })).toBeTruthy();
  open("实际分辨率");
  toggle("1K");
  toggle("2K");
  toggle("1K");
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  open("图片比例");
  toggle("16:9");
  toggle("1:1");
  expect(state()).toMatchObject({
    ratios: ["16:9", "1:1"],
    resolutions: ["2K"],
  });
  fireEvent.click(screen.getByRole("menuitem", { name: "清空图片比例" }));
  expect(state()).toMatchObject({ ratios: [], resolutions: ["2K"] });
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(state()).toEqual(defaultProjectPickerFilter);
});
