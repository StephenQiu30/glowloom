"use client";

import { GenerativeUIRender } from "@assistant-ui/react";
import { createContext, useContext, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { MarkdownContent } from "@/components/canvas-editor/runtime/components/editor/markdown-content.tsx";
import {
  answerPrefix,
  studioParts,
  submittedOptions,
  type StudioField,
  type StudioPart,
} from "./studio-ui";

// One editor owns the draft for all cards in this thread. A local "applied"
// flag would keep a card locked after the author cleared or sent its draft.
export const StudioDraftText = createContext("");

type ControlProps = {
  field: StudioField;
  value: string[];
  disabled: boolean;
  change: (v: string[]) => void;
};
function Options({ field, value, disabled, change }: ControlProps) {
  if (!("options" in field)) return null;
  const multiple = field.component === "Multi";
  const min = multiple ? (field.min ?? 1) : 1;
  const max = multiple ? (field.max ?? field.options.length) : 1;
  const hint =
    multiple && (field.min || field.max)
      ? min === max
        ? `选 ${min} 项`
        : `选 ${min}–${max} 项`
      : multiple && !field.label.includes("多选")
        ? "可多选"
        : "";
  return (
    <div role="group" aria-label={field.label} className="space-y-2">
      <p className="text-sm font-medium">
        {field.label}
        {hint && (
          <span className="ml-2 text-xs text-muted-foreground">{hint}</span>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        {field.options.map((option) => {
          const pressed = value.includes(option);
          return (
            <Button
              type="button"
              key={option}
              variant={pressed ? "default" : "outline"}
              size="sm"
              aria-pressed={pressed}
              disabled={
                disabled || (multiple && !pressed && value.length >= max)
              }
              className="h-auto min-h-9 max-w-full rounded-xl px-3 py-2 text-left wrap-anywhere whitespace-normal"
              onClick={() =>
                change(
                  field.component === "Choice"
                    ? [option]
                    : pressed
                      ? value.filter((x) => x !== option)
                      : [...value, option],
                )
              }
            >
              {option}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
// Earlier replies indicated optional details only in the visible field label.
function optionalLabel(label: string) {
  return /[（(](?:可选(?:输入)?|选填)[）)]$/u.test(label);
}
function optionalDetail(field: StudioField) {
  return (
    field.component === "Text" && (field.optional ?? optionalLabel(field.label))
  );
}
const controls = {
  Heading: ({ field }: ControlProps) => (
    <h3 className="font-semibold">{field.label}</h3>
  ),
  Note: ({ field }: ControlProps) => (
    <p className="text-sm leading-relaxed text-muted-foreground">
      {field.label}
    </p>
  ),
  Choice: Options,
  Multi: Options,
  Text: ({ field, value, change, disabled }: ControlProps) =>
    field.component === "Text" ? (
      <Label className="grid grid-cols-1 gap-2 text-sm font-medium">
        <span>
          {field.label}
          {field.optional && !optionalLabel(field.label) && "（选填）"}
        </span>
        <Textarea
          disabled={disabled}
          maxLength={500}
          placeholder={field.placeholder}
          value={value[0] ?? ""}
          onChange={(e) => change([e.target.value])}
        />
      </Label>
    ) : null,
  Range: ({ field, value, change, disabled }: ControlProps) =>
    field.component === "Range" ? (
      <div className="space-y-3 pb-2">
        <div className="flex justify-between gap-2 text-sm font-medium">
          {field.label}
          <output className="tabular-nums">{value[0]}</output>
        </div>
        <Slider
          disabled={disabled}
          min={field.min}
          max={field.max}
          aria-label={field.label}
          value={[Number(value[0])]}
          onValueChange={(v) => change([String(v[0])])}
        />
      </div>
    ) : null,
};
type Apply = (text: string) => void;
function Surface({
  part,
  apply,
  live,
  nextInput,
}: {
  part: Exclude<StudioPart, string>;
  apply?: Apply;
  live: boolean;
  nextInput?: string;
}) {
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const answers =
    nextInput !== undefined && !apply && !live
      ? submittedOptions(part.fields, nextInput)
      : edits;
  const draft = useContext(StudioDraftText);

  // A remembered answer in a hidden branch must not activate its children.
  const visible: StudioField[] = [];
  for (const field of part.fields) {
    const when = "when" in field && field.when;
    if (when) {
      const parent = visible.find((f) => f.label === when.label);
      if (!parent || !answers[JSON.stringify(parent)]?.includes(when.equals))
        continue;
    }
    visible.push(field);
  }
  const root = visible.map((field) => {
    const key = JSON.stringify(field);
    const value =
      answers[key] ?? (field.component === "Range" ? [String(field.min)] : []);

    return {
      component: field.component,
      key,
      props: {
        field,
        value,
        disabled: !apply && !live,
        change: (v: string[]) => setEdits((old) => ({ ...old, [key]: v })),
      },
    };
  });
  const inputs = root.filter(
    (node) => node.component !== "Heading" && node.component !== "Note",
  );
  const complete = inputs.every(({ props: { field, value } }) =>
    field.component === "Multi"
      ? value.length >= (field.min ?? 1) &&
        value.length <= (field.max ?? field.options.length)
      : optionalDetail(field) || value.some((v) => v.trim()),
  );
  const lines = inputs
    .filter(({ props }) => props.value.some((v) => v.trim()))
    .map(
      ({ props }) =>
        answerPrefix(props.field) + props.value.map((v) => v.trim()).join("、"),
    );
  // A model-authored heading may contradict the creator's next instruction.
  // Only send answered fields to the editable draft.
  const response = lines.join("\n");
  const applied =
    !!response && ("\n" + draft + "\n").includes("\n" + response + "\n");
  if (part.status === "invalid")
    return (
      <p role="status" className="text-sm text-muted-foreground">
        交互内容不完整，请让助手重新生成。
      </p>
    );
  return (
    <div
      className="my-3 grid min-w-0 grid-cols-1 gap-3 wrap-anywhere"
      aria-busy={part.status === "loading"}
    >
      <GenerativeUIRender spec={{ root }} components={controls} />
      {part.status === "loading" ? (
        <span role="status" className="text-xs text-muted-foreground">
          正在生成…
        </span>
      ) : inputs.length > 0 && apply ? (
        <Button
          type="button"
          className="justify-self-end rounded-full"
          disabled={!complete || !lines.length || applied}
          onClick={() => apply(response)}
        >
          {applied ? "已放入草稿" : "放入草稿"}
        </Button>
      ) : null}
    </div>
  );
}
export function StudioReply({
  text,
  live = false,
  apply,
  nextInput,
  className,
}: {
  text: string;
  live?: boolean;
  apply?: Apply;
  nextInput?: string;
  className: string;
}) {
  const parts = studioParts(text, live);
  const singleForm =
    !!nextInput &&
    parts.filter((part) => typeof part !== "string").length === 1;
  return parts.map((part, i) =>
    typeof part === "string" ? (
      <MarkdownContent key={i} value={part} className={className} />
    ) : (
      <Surface
        key={i}
        part={part}
        apply={apply}
        live={live}
        nextInput={singleForm ? nextInput : undefined}
      />
    ),
  );
}
