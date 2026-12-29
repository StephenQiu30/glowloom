"use client";

import {
  GenerativeUIRender,
  TextMessagePartProvider,
} from "@assistant-ui/react";
import {
  createContext,
  memo,
  useContext,
  useDeferredValue,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ElicitationForm } from "@/components/ui/assistant-ui/elements/elicitation-form";
import { MarkdownText } from "@/components/ui/assistant-ui/elements/markdown-text";
import { OptionList } from "@/components/ui/assistant-ui/elements/option-list";
import { Label } from "@/components/ui/label";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { markdownBlocks } from "@/lib/markdown";
import { readStoryboardTable, storyboardBlocks } from "./storyboard-table";
import { StoryboardTable, type AskAboutShot } from "./storyboard-view";
import {
  answerPrefix,
  studioForms,
  visibleStudioText,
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
  const compact =
    field.options.length % 2 === 0 &&
    field.options.every((option) => Array.from(option).length <= 7);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <p className="font-medium">{field.label}</p>
        {hint && (
          <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>
        )}
      </div>
      <OptionList
        aria-label={field.label}
        options={field.options.map((label) => ({ id: label, label, disabled }))}
        selectionMode={multiple ? "multiple" : "single"}
        selected={value}
        maxSelections={max}
        onChange={change}
        className={compact ? "@[16rem]:grid-cols-2" : undefined}
      />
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
    <h3 className="text-[15px] leading-6 font-semibold">{field.label}</h3>
  ),
  Note: ({ field }: ControlProps) => (
    <p className="text-[13px] leading-relaxed text-muted-foreground">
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
          rows={1}
          aria-required={!optionalDetail(field)}
          className="max-h-32 min-h-10 resize-none leading-5"
          placeholder={field.placeholder}
          value={value[0] ?? ""}
          onChange={(e) => change([e.target.value])}
        />
      </Label>
    ) : null,
  Range: ({ field, value, change, disabled }: ControlProps) =>
    field.component === "Range" ? (
      <div className="grid gap-3 pb-2">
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
  const required = inputs.filter(({ props }) => !optionalDetail(props.field));
  const answered = required.filter(({ props: { field, value } }) =>
    field.component === "Multi"
      ? value.length >= (field.min ?? 1) &&
        value.length <= (field.max ?? field.options.length)
      : value.some((v) => v.trim()),
  ).length;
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
    <ElicitationForm
      className="my-3"
      state={
        part.status === "loading" ? "loading" : applied ? "accepted" : "request"
      }
      progress={{ answered, total: required.length }}
      missingRequired={answered < required.length || !lines.length}
      onAccept={inputs.length && apply ? () => apply(response) : undefined}
    >
      <GenerativeUIRender spec={{ root }} components={controls} />
    </ElicitationForm>
  );
}
const ReplyText = memo(function ReplyText({
  value,
  live,
  incomplete,
  blocks,
}: {
  value: string;
  live: boolean;
  incomplete: boolean;
  blocks?: ReadonlyMap<number, ReactNode>;
}) {
  return (
    <TextMessagePartProvider text={value} isRunning={live}>
      <MarkdownText blocks={blocks} incomplete={incomplete} />
    </TextMessagePartProvider>
  );
});

// Changing the draft, hover state or shot callback must not reparse a long
// completed response. Both kinds of interactive block use the same source tree.
function parseReply(text: string, live: boolean, incomplete: boolean) {
  const value = visibleStudioText(text, live);
  const hasTable = value.includes("|");
  const hasBoard =
    !incomplete &&
    value.length <= 65536 &&
    hasTable &&
    /镜号|镜头|分镜/u.test(value);
  const hasForm = value.includes("```studio-ui");
  const nodes = hasForm || hasBoard ? markdownBlocks(value) : [];
  return {
    value,
    legacy:
      !hasTable && !incomplete ? readStoryboardTable(value, live) : undefined,
    forms: hasForm ? studioForms(value, live, nodes) : [],
    boards: hasBoard ? storyboardBlocks(value, live, nodes) : [],
  };
}

type StudioReplyProps = {
  text: string;
  live?: boolean;
  incomplete?: boolean;
  apply?: Apply;
  onAsk?: AskAboutShot;
  nextInput?: string;
};

export function StudioReply(props: StudioReplyProps) {
  // Defer the text and its interactive offsets together. Switching assistant-ui
  // renderers mid-stream remounts earlier tables and loses their scroll state.
  const pending = useDeferredValue(props.live ? props.text : null);
  const text =
    props.live && pending && props.text.startsWith(pending)
      ? pending
      : props.text;
  return <ReplyContent {...props} text={text} />;
}

const ReplyContent = memo(function ReplyContent({
  text,
  live = false,
  incomplete = false,
  apply,
  onAsk,
  nextInput,
}: StudioReplyProps) {
  const {
    value,
    legacy: board,
    forms,
    boards,
  } = useMemo(
    () => parseReply(text, live, incomplete),
    [text, live, incomplete],
  );
  // Legacy numbered shots have no GFM table node.
  if (board)
    return (
      <>
        {board.before && (
          <ReplyText value={board.before} live={live} incomplete={false} />
        )}
        <StoryboardTable shots={board.shots} live={live} onAsk={onAsk} />
        {board.after && (
          <ReplyText value={board.after} live={live} incomplete={false} />
        )}
      </>
    );
  const blocks = new Map<number, ReactNode>();
  for (const { start, part } of forms)
    blocks.set(
      start,
      <Surface
        part={part}
        apply={incomplete ? undefined : apply}
        live={live}
        nextInput={forms.length === 1 ? nextInput : undefined}
      />,
    );
  for (const { start, shots } of boards) {
    blocks.set(
      start,
      <StoryboardTable shots={shots} live={live} onAsk={onAsk} />,
    );
  }
  return (
    <ReplyText
      value={value}
      live={live}
      incomplete={incomplete}
      blocks={blocks.size ? blocks : undefined}
    />
  );
});
