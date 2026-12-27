import { expect, it } from "@jest/globals";
import {
  studioParts,
  readableReply,
  submittedOptions,
} from "@/components/conversations/studio-ui";

const start = "选一项\n```studio-ui\n";
const heading = '{"component":"Heading","label":"第一幕"}';
const choice = '{"component":"Choice","label":"线索","options":["车票","伞"]}';
const end = "\n```";
it("同名、分隔符歧义和不满足数量限制的多选都不回填", () => {
  const field = {
    component: "Multi" as const,
    label: "线索？",
    options: ["车票", "伞", "信"],
    min: 2,
    max: 2,
  };
  const answer = "线索：伞、车票";
  expect(Object.values(submittedOptions([field], answer))).toEqual([
    ["伞", "车票"],
  ]);
  expect(
    submittedOptions([field, { ...field, label: "线索" }], answer),
  ).toEqual({});
  expect(
    submittedOptions(
      [{ ...field, options: [...field.options, "伞、车票"] }],
      answer,
    ),
  ).toEqual({});
  for (const value of ["伞", "车票、伞、信", "车票、钥匙", "伞、伞"]) {
    expect(submittedOptions([field], "线索：" + value)).toEqual({});
  }
});

it("does not reveal protocol text at any stream boundary and only accepts complete records", () => {
  const message = start + heading + "\n" + choice + end;
  for (let offset = 0; offset <= message.length; offset++) {
    const parts = studioParts(message.slice(0, offset), true);
    expect(
      parts
        .filter((p) => typeof p === "string")
        .join("")
        .trim(),
    ).toBe("选一项".slice(0, offset));
  }
  expect(
    studioParts(start + heading + "\n" + choice.slice(0, -1), true)[1],
  ).toEqual({ status: "loading", fields: [JSON.parse(heading)] });
  expect(readableReply(message)).toBe("选一项\n\n第一幕\n线索：车票、伞");
});
it.each([
  '{"component":"constructor","label":"越权"}',
  '{"component":"Choice","label":"操作","options":["是","否"],"onClick":"execute"}',
  '{"component":"Range","label":"时长","min":10,"max":1}',
  '{"component":"Multi","label":"线索","options":["重复","重复"]}',
  '{"component":"Multi","label":"环境声","options":["风","雨"],"min":3}',
  '{"component":"Multi","label":"环境声","options":["风","雨"],"max":3}',
  '{"component":"Multi","label":"环境声","options":["风","雨"],"min":2,"max":1}',
  '{"component":"Multi","label":"环境声","options":["风","雨"],"min":0}',
  '{"component":"Multi","label":"环境声","options":["风","雨"],"min":1.5}',
  '{"component":"Choice","label":"脚步","options":["近","远"],"when":{"label":"环境声","equals":"风"}}',
  choice +
    '\n{"component":"Multi","label":"特写","options":["近","远"],"when":{"label":"线索","equals":"不存在"}}',
  '{"component":"Text","label":"秘密","url":"https://example.org"}',
  '{"component":"Text","label":"细节","placeholder":{"onClick":"execute"}}',
  '{"component":"Text","label":"细节","placeholder":"示例","onClick":"execute"}',
  '{"component":"Text","label":"细节","optional":"true"}',
  JSON.stringify({
    component: "Text",
    label: "细节",
    placeholder: "字".repeat(161),
  }),
  '{"component":"Choice","label":"道具","options":["雨伞","信封"],"optional":true}',
  choice + "\n" + choice,
  "{invalid",
  Array.from({ length: 13 }, (_, i) =>
    JSON.stringify({ component: "Text", label: String(i) }),
  ).join("\n"),
])("rejects invalid cards without affecting adjacent prose (%#)", (line) => {
  expect(studioParts(start + line + end + "\n尾声", false)).toMatchObject([
    "选一项\n",
    { status: "invalid" },
    "尾声",
  ]);
});
it("distinguishes incomplete final output and independent cards", () => {
  expect(studioParts(start + choice, false)[1]).toMatchObject({
    status: "invalid",
  });
  expect(
    studioParts(start + heading + end + "\n" + start + choice + end, false),
  ).toHaveLength(4);
  expect(studioParts("```js\nconst x=1;\n```", false)).toEqual([
    "```js\nconst x=1;\n```",
  ]);
});
