import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { SWRConfig } from "swr";
import type { MediaPreferences } from "@/components/conversations/conversation-media-preferences";
import { mockFn } from "../../../test-mocks";

const readCatalog = mockFn();
jest.doMock("@/lib/project-model-catalog", () => ({
  readProjectModelCatalog: readCatalog,
}));
const { ConversationMediaSettings } =
  require("@/components/conversations/conversation-media-settings") as typeof import("@/components/conversations/conversation-media-settings");

afterEach(cleanup);
const field = (field: string, values: string[], for_modes?: string[]) => ({
  field,
  label: field,
  type: "string",
  component: "select",
  enum: values,
  for_modes,
});
function model(
  key: string,
  capability: string,
  modes: string[],
  schema: unknown[],
) {
  return {
    key,
    display_name: key,
    capability,
    available: true,
    availability_release_id: key + "-release",
    current_version: { id: key + "-version", modes, param_schema: schema },
    mode_availability: modes.map((mode) => ({ mode, available: true })),
  };
}
function show(initial?: MediaPreferences) {
  function Panel() {
    const [value, setValue] = useState<MediaPreferences>(initial ?? {});
    return (
      <>
        <ConversationMediaSettings
          projectID="project"
          authorized
          value={value}
          onChange={setValue}
        />
        <output>{JSON.stringify(value)}</output>
      </>
    );
  }
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Panel />
    </SWRConfig>,
  );
  expect(
    screen.getByRole("tab", { name: "视频" }).getAttribute("aria-selected"),
  ).toBe("true");
  fireEvent.mouseDown(screen.getByRole("tab", { name: "图片" }), { button: 0 });
}
it("pins the public release and exact enum keys, keeps media kinds independent and offers only compatible options in smart mode", async () => {
  const image = model(
    "印画",
    "image.generate",
    ["text2image", "image2image"],
    [
      field("ratio", ["3:4"], ["text2image"]),
      field("image_size", ["2K"], ["text2image"]),
      field("quality", ["high"], ["image2image"]),
    ],
  );
  const video = model(
    "镜头",
    "video.generate",
    ["text2video"],
    [field("output_resolution", ["1080p"])],
  );
  readCatalog.mockImplementation(async ({ capability }) =>
    capability === "image.generate"
      ? [image, { ...image, key: "已撤下", available: false }]
      : [video],
  );
  show();
  await screen.findByRole("option", { name: "印画" });
  expect(screen.queryByRole("option", { name: "已撤下" })).toBeNull();
  fireEvent.click(
    within(screen.getByLabelText("画面比例")).getByRole("radio", {
      name: "3:4",
    }),
  );
  expect(screen.queryByLabelText("画质")).toBeNull();
  fireEvent.click(
    within(screen.getByLabelText("尺寸")).getByRole("radio", { name: "2K" }),
  );
  fireEvent.click(
    within(screen.getByRole("listbox", { name: "图片模型" })).getByRole(
      "option",
      {
        name: "印画",
      },
    ),
  );
  fireEvent.mouseDown(screen.getByRole("tab", { name: "视频" }), { button: 0 });
  await screen.findByRole("option", { name: "镜头" });
  expect(screen.queryByLabelText("画面比例")).toBeNull();
  fireEvent.click(
    within(screen.getByLabelText("清晰度")).getByRole("radio", {
      name: "1080P",
    }),
  );
  expect(JSON.parse(document.querySelector("output")!.value)).toEqual({
    image: {
      model_key: "印画",
      release_id: "印画-release",
      params: { ratio: "3:4", image_size: "2K" },
    },
    video: { params: { output_resolution: "1080p" } },
  });
  expect(readCatalog.mock.calls.map(([query]) => query.project_id)).toEqual([
    "project",
    "project",
  ]);
});
it("preserves a withdrawn pin and allows an explicit return to smart selection", async () => {
  readCatalog.mockResolvedValue([]);
  show({ image: { model_key: "已撤下", release_id: "old-release" } });
  await screen.findByText("暂无可用图片模型");
  const models = within(screen.getByRole("listbox", { name: "图片模型" }));
  expect(
    models.getByRole("option", { name: /已撤下/ }).getAttribute("data-checked"),
  ).toBe("true");
  fireEvent.click(models.getByRole("option", { name: "智能模型" }));
  expect(JSON.parse(document.querySelector("output")!.value)).toEqual({});
});

it("matches smart ratio and resolution across models that declare different ratio keys", async () => {
  readCatalog.mockResolvedValue([
    model(
      "模型甲",
      "image.generate",
      ["text2image"],
      [field("ratio", ["16:9"]), field("size", ["1K"])],
    ),
    model(
      "模型乙",
      "image.generate",
      ["text2image"],
      [field("aspect_ratio", ["16:9"]), field("resolution", ["2K"])],
    ),
  ]);
  show();
  await screen.findByRole("option", { name: "模型甲" });
  fireEvent.click(
    within(screen.getByLabelText("画面比例")).getByRole("radio", {
      name: "16:9",
    }),
  );
  const quality = screen.getByLabelText("清晰度");
  expect(within(quality).getByRole("radio", { name: "2K" })).toBeTruthy();
  fireEvent.click(within(quality).getByRole("radio", { name: "2K" }));
  expect(JSON.parse(document.querySelector("output")!.value)).toEqual({
    image: { params: { aspect_ratio: "16:9", resolution: "2K" } },
  });
});

it("keeps image size and quality as independent published parameters", async () => {
  readCatalog.mockResolvedValue([
    model(
      "图片模型甲",
      "image.generate",
      ["text2image"],
      [field("size", ["1024x1024"]), field("quality", ["low", "high"])],
    ),
    model(
      "图片模型乙",
      "image.generate",
      ["text2image"],
      [field("size", ["2048x2048"])],
    ),
  ]);
  show();
  fireEvent.click(await screen.findByRole("option", { name: "图片模型甲" }));
  fireEvent.click(
    within(screen.getByLabelText("尺寸")).getByRole("radio", {
      name: "1024 × 1024",
    }),
  );
  fireEvent.click(
    within(screen.getByLabelText("画质")).getByRole("radio", { name: "高" }),
  );
  expect(
    JSON.parse(document.querySelector("output")!.value).image.params,
  ).toEqual({
    size: "1024x1024",
    quality: "high",
  });
  fireEvent.click(screen.getByRole("option", { name: "图片模型乙" }));
  expect(
    JSON.parse(document.querySelector("output")!.value).image.params,
  ).toBeUndefined();
  expect(screen.queryByLabelText("画质")).toBeNull();
});

it("画幅按宽到窄排列，切换模型后仅显示声明的比例和清晰度", async () => {
  readCatalog.mockResolvedValue([
    model(
      "横屏",
      "image.generate",
      ["text2image"],
      [field("ratio", ["1:1", "16:9", "21:9"]), field("resolution", ["4k"])],
    ),
    model(
      "竖屏",
      "image.generate",
      ["text2image"],
      [field("aspect_ratio", ["9:16"]), field("resolution", ["720p"])],
    ),
  ]);
  show();
  await screen.findByRole("option", { name: "横屏" });
  const ratios = () =>
    within(screen.getByLabelText("画面比例"))
      .getAllByRole("radio")
      .map((el) => el.textContent);
  expect(ratios()).toEqual(["智能", "21:9", "16:9", "1:1", "9:16"]);
  fireEvent.click(screen.getByRole("radio", { name: "4K" }));
  fireEvent.click(screen.getByRole("option", { name: "竖屏" }));
  expect(ratios()).toEqual(["智能", "9:16"]);
  expect(screen.queryByRole("radio", { name: "4K" })).toBeNull();
  expect(screen.getByRole("radio", { name: "720P" })).toBeTruthy();
});
