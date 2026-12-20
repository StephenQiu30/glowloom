import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, jest } from "@jest/globals";
import { SWRConfig } from "swr";
import { mockFn } from "../../../test-mocks";

const briefs = mockFn(),
  change = mockFn(),
  adopt = mockFn();
jest.doMock("@/api/productBrief", () => ({ listProductBriefs: briefs }));
jest.doMock("@/api/agent", () => ({
  changePackaging: change,
  adoptProductTake: adopt,
}));
jest.doMock("@/components/ui/option-select", () => ({
  OptionSelect: ({
    options,
    onValueChange,
  }: {
    options: { value: string; label: string }[];
    onValueChange: (v: string) => void;
  }) => (
    <>
      {options.map((o) => (
        <button key={o.value} onClick={() => onValueChange(o.value)}>
          {o.label}
        </button>
      ))}
    </>
  ),
}));
jest.doMock("@/components/assets/project-take-picker", () => ({
  ProjectTakePicker: ({
    title,
    onAdopt,
  }: {
    title: string;
    onAdopt: (id: string, rev: number) => void;
  }) => <button onClick={() => onAdopt(id(19), 4)}>{title}采用</button>,
}));

const { ProductShots } =
  require("@/components/studios/product-shots") as typeof import("@/components/studios/product-shots");
const { useProductCommand, replacements, validBrief } =
  require("@/components/studios/product") as typeof import("@/components/studios/product");

const id = (i: number) =>
  "19900000-0000-4000-8000-" + String(i).padStart(12, "0");
const approved: API.ProductBrief = {
  id: id(3),
  sku: "A1",
  name: "水杯",
  image_id: id(4),
  image_revision: 1,
  packaging: "原包装",
  approved_claims: ["便携"],
  brand_color: "#183789",
};
const next = { ...approved, id: id(5), image_id: id(6), packaging: "新版纸盒" };

afterEach(() => {
  cleanup();
  briefs.mockReset();
  adopt.mockReset();
  change.mockReset();
});

it("商品授权请求丢失响应时保持原身份，修改输入须使用另一身份", async () => {
  const { result } = renderHook(() => useProductCommand());
  const attempts: string[] = [];
  const send = async (input: string) =>
    act(async () => {
      await result.current.submit({ input }, async (key) => {
        attempts.push(key);
        throw new Error("lost");
      });
    });
  await send("first");
  await send("first");
  await send("second");
  expect(attempts[0]).toBeTruthy();
  expect(attempts[0]).toBe(attempts[1]);
  expect(attempts[2]).not.toBe(attempts[0]);
});

it("授权过期、名称或卖点变化和同图版本都不能作为仅更换包装", () => {
  expect(validBrief(approved)).toBe(true);
  expect(validBrief({ ...approved, id: "" })).toBe(false);
  expect(
    replacements(approved, [
      approved,
      { ...next, unavailable: true },
      { ...next, name: "其他" },
      { ...next, sku: "A2" },
      { ...next, approved_claims: ["防水"] },
      { ...next, image_id: approved.image_id },
      next,
    ]),
  ).toEqual([next]);
});

it("修改包装带上第二镜原摘要，重试前从原运行重新读取当前采用版本", async () => {
  const params = { pid: id(0), rid: id(1), sid: id(2) };
  const middle = {
    node_id: id(11),
    shot_digest: "b".repeat(64),
    asset_id: id(18),
    revision: 2,
  };
  const preview = {
    product_brief_id: approved.id,
    shots: [{ node_id: id(10) }, middle, { node_id: id(12) }],
  };
  const refresh = mockFn().mockResolvedValue(undefined);
  briefs.mockResolvedValue([approved, next]);
  change.mockRejectedValueOnce(new Error("lost"));
  adopt.mockResolvedValue({});
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ProductShots
        params={params}
        preview={preview}
        disabled={false}
        refresh={refresh}
      />
    </SWRConfig>,
  );
  fireEvent.click(await screen.findByRole("button", { name: /新版纸盒/ }));
  fireEvent.click(screen.getByRole("button", { name: "只更换第二镜包装" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(change).toHaveBeenCalledWith(params, {
    node_id: middle.node_id,
    shot_digest: middle.shot_digest,
    previous_brief_id: approved.id,
    brief_id: next.id,
  });
  expect(adopt).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "第2镜采用" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(adopt).toHaveBeenCalledWith(params, {
    node_id: middle.node_id,
    shot_digest: middle.shot_digest,
    previous_asset_id: middle.asset_id,
    previous_revision: middle.revision,
    asset_id: id(19),
    revision: 4,
  });
});

const { CommerceVersion } =
  require("@/app/short-drama/commerce-version") as typeof import("@/app/short-drama/commerce-version");
it("切换到同项目已授权的商品版本，不隐式发送或改原版", async () => {
  const choose = jest.fn<(id: string) => void>();
  briefs.mockResolvedValue([approved, next]);
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <CommerceVersion
        owner="actor/space"
        pid={id(1)}
        current={approved}
        chosen={approved.id}
        onChoose={choose}
        disabled={false}
      />
    </SWRConfig>,
  );
  fireEvent.click(screen.getByText(/水杯 · A1 · 原包装/));
  expect(await screen.findByText("便携")).toBeTruthy();
  expect(choose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/新版纸盒/));
  expect(choose).toHaveBeenCalledWith(next.id);
  expect(choose).toHaveBeenCalledTimes(1);
  expect(change).not.toHaveBeenCalled();
});
