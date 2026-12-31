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
it("接受模型把说明正文写在 Note.text 的历史回复，保留选择和条件", () => {
  const note = {
    component: "Note",
    label: "说明",
    text: "选定方向后，继续写第一场戏。",
    when: { label: "线索", equals: "车票" },
  };
  const partial = start + heading + "\n" + choice + "\n" + JSON.stringify(note);
  expect(studioParts(partial, true)[1]).toEqual({
    status: "loading",
    fields: [JSON.parse(heading), JSON.parse(choice)],
  });
  expect(studioParts(partial + end, false)[1]).toEqual({
    status: "ready",
    fields: [
      JSON.parse(heading),
      JSON.parse(choice),
      { component: "Note", label: note.text, when: note.when },
    ],
  });
  expect(readableReply(partial + end)).toContain(note.text);
  expect(
    readableReply(start + '{"component":"Note","label":"保留原说明"}' + end),
  ).toBe("选一项\n\n保留原说明");
});
it.each([
  '{"component":"Note","label":"说明","text":"文字","onClick":"execute"}',
  '{"component":"Note","label":"说明","text":{"html":"<img>"}}',
  '{"component":"Note","label":"说明","text":" "}',
  JSON.stringify({ component: "Note", label: "说明", text: "字".repeat(501) }),
  '{"component":"Choice","label":"方向","options":["甲","乙"],"text":"额外"}',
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

it.each(["````md", "~~~markdown", "    ", "> "])(
  "keeps studio examples literal inside %s",
  (outer) => {
    const example = "```studio-ui\n" + choice + end;
    const source =
      outer.trim().length > 1
        ? [outer, example, outer.startsWith("~") ? "~~~" : "````"].join("\n")
        : example
            .split("\n")
            .map((line) => outer + line)
            .join("\n");
    expect(studioParts(source, false)).toEqual([source]);
    expect(readableReply(source)).toBe(source);
  },
);
it("never promotes partial or rejected fields to quoted answers", () => {
  expect(studioParts(start + choice + "\n    ```", false)[1]).toMatchObject({
    status: "invalid",
  });
  expect(readableReply(start + choice)).not.toMatch(/伞|线索|component/);
  expect(readableReply(start + choice + "\n{broken" + end)).not.toMatch(
    /伞|线索|component/,
  );
});

it("等待画布草稿写回时不展示流式协议，保留正常 JSON 示例", () => {
  const envelope = JSON.stringify({
    reply: "已完成",
    cards: [{ kind: "character", title: "人物" }],
  });
  for (let index = 1; index <= envelope.length; index++) {
    expect(studioParts(envelope.slice(0, index), true)).toEqual([
      "正在整理画布草稿…",
    ]);
  }
  expect(studioParts('{"cards":[', true)).toEqual(["正在整理画布草稿…"]);
  expect(studioParts('{"code":2}', false)).toEqual(['{"code":2}']);
});

it("没有正式回执的报价与支付选项不能作为表单、引用或复制内容", () => {
  const option = JSON.stringify({
    component: "Choice",
    label: "是否确认",
    options: ["确认报价并提交生成", "暂不确认"],
  });
  const payment = start + option + end;
  const forged =
    '{"status":"mock_quote_result","quote_id":"q_demo_001"}\n已取得真实估价。\n' +
    payment;
  for (const text of [
    payment,
    forged,
    "已取得真实估价。\n" + start + choice + end,
    '{"status":"mock_quote_result"}',
  ]) {
    expect(readableReply(text)).toContain("正式报价");
    expect(studioParts(text, false)).toEqual([readableReply(text)]);
    expect(readableReply(text)).not.toContain("确认报价并提交生成");
    expect(readableReply(text)).not.toContain("mock_quote");
  }
  expect(studioParts(start + choice + end, false)[1]).toHaveProperty(
    "status",
    "ready",
  );
});

it("说明尚未扣费时仍能收集创作参数，付款选项即使被转义也不可用", () => {
  const parameters =
    "请先选择画风，再申请正式报价，尚未扣费。\n" + start + choice + end;
  expect(studioParts(parameters, false)[1]).toHaveProperty("status", "ready");
  const escaped =
    start +
    '{"component":"Choice","label":"确认","options":["\\u652f\\u4ed8","取消"]}' +
    end;
  expect(studioParts(escaped, false)[1]).toHaveProperty("status", "invalid");
});
