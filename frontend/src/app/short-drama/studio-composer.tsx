import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { FieldError } from "@/components/ui/field";
import { useId, useRef, useState } from "react";
import {
  ArrowUp,
  FileText,
  Film,
  Frame,
  Paintbrush,
  PenLine,
  Plus,
  SlidersHorizontal,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelectOption,
  NativeSelect,
} from "@/components/ui/native-select";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { InputGroup, InputGroupText } from "@/components/ui/input-group";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { PromptEditor } from "@/components/generation/prompt-editor";
import { emptyPromptDraft } from "@/components/generation/prompt-document";
import type { ComposerSession } from "@/components/generation/composer-session";
import { redrawMarkets, type StudioInput } from "./studio-input";
import { studioStyleText, validateStudioInputReferences } from "./studio-input";
import { StudioReferences } from "./studio-references";
import type {
  PersonalReferenceItem,
  ReferenceOwner,
} from "@/components/media/personal-reference-picker";
import { StyleLibraryPopover } from "@/components/styles/style-library-popover";
import type { StyleDetail } from "@/components/styles/style-api";

const settings = [
  { key: "topic", label: "选题", field: "题材或主题", icon: PenLine },
  { key: "ratio", label: "比例", field: "画面比例", icon: Frame },
  {
    key: "episodes",
    label: "生成设置",
    field: "计划集数",
    icon: SlidersHorizontal,
  },
] as const;

const starters = [
  [
    "剧本医生",
    "请根据我提供的剧本，梳理情节、人物动机和每集钩子，并提出修改建议。",
  ],
  [
    "玄幻仙侠短剧创意",
    "请构思一部玄幻仙侠短剧，主角意外获得一件灵器，却因此被昔日同门追杀。",
  ],
  [
    "都市恋爱短剧创意",
    "请构思一部都市恋爱短剧，主角因一次身份误会与旧日恋人重逢。",
  ],
  [
    "小说拆解",
    "请将我提供的小说拆解为短剧大纲，列出关键人物、主线冲突和各集反转。",
  ],
  [
    "创意生成剧本",
    "请将我提供的创意扩写为分集剧本，包含场景、人物动作与对白。",
  ],
] as const;

export function StudioComposer({
  mode,
  disabled,
  onStart,
  owner,
  onAuthenticate,
}: {
  mode: StudioInput["kind"];
  disabled: boolean;
  onStart: (input: StudioInput) => void;
  owner?: ReferenceOwner;
  onAuthenticate?: () => void;
}) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useRef<ComposerSession>(null);
  const [initialDraft] = useState(emptyPromptDraft);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState("");
  const [referenceError, setReferenceError] = useState("");
  const [references, setReferences] = useState<PersonalReferenceItem[]>([]);
  const [stylePreset, setStylePreset] = useState<Readonly<StyleDetail> | null>(
    null,
  );
  const [values, setValues] = useState<
    Partial<Record<(typeof settings)[number]["key"] | "market", string>>
  >({});
  const creative = mode === "create";
  const uploading = mode === "upload";
  const fileType = uploading ? "TXT、DOCX 或 MD" : "MP4 或 MOV";
  const fileLimit = uploading ? 20 : 500;

  function selectFile(selected?: File) {
    if (!selected) return;
    const format = uploading ? /\.(txt|docx|md)$/i : /\.(mp4|mov)$/i;
    if (
      !format.test(selected.name) ||
      selected.size < 1 ||
      selected.size > fileLimit * 1024 * 1024
    ) {
      setFileError(`请选择 ${fileLimit} MB 以内的 ${fileType} 文件。`);
      return;
    }
    setFileError("");
    setFile(selected);
  }

  function update(key: keyof typeof values, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
  }

  function start() {
    const shared = {
      ...(references.length ? { references } : {}),
      ...(stylePreset ? { stylePreset } : {}),
    };
    const problem = validateStudioInputReferences({
      kind: "create",
      prompt: "",
      ...shared,
    });
    if (problem) {
      setReferenceError(problem);
      return;
    }
    setReferenceError("");
    if (creative) {
      const notes = settings.flatMap(({ key, field }) => {
        const value = values[key]?.trim();
        return value ? [`${field}：${value}`] : [];
      });
      onStart({
        kind: "create",
        prompt: [text.trim(), ...notes].filter(Boolean).join("\n"),
        ...shared,
      });
    } else if (uploading) {
      onStart({ kind: "upload", text, file, ...shared });
    } else {
      onStart({
        kind: "redraw",
        file,
        style: studioStyleText(stylePreset ?? undefined),
        market: values.market ?? "",
        ...shared,
      });
    }
  }

  const stylePicker = owner ? (
    <StyleLibraryPopover
      owner={owner}
      value={stylePreset}
      onChange={setStylePreset}
      disabled={disabled}
    >
      <Button variant="ghost" size="sm" data-size="toolbar">
        <Paintbrush aria-hidden="true" />
        <span className="max-w-24 truncate" title={stylePreset?.name}>
          {stylePreset?.name ?? "风格"}
        </span>
      </Button>
    </StyleLibraryPopover>
  ) : (
    <Button
      variant="ghost"
      size="sm"
      data-size="toolbar"
      onClick={onAuthenticate}
      disabled={disabled}
    >
      <Paintbrush aria-hidden="true" />
      风格
    </Button>
  );

  const tile = (
    <>
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted">
        {file ? <FileText aria-hidden="true" /> : <Plus aria-hidden="true" />}
      </span>
      <span className="max-w-full truncate" title={file?.name}>
        {file?.name ??
          (creative ? "添加参考" : uploading ? "上传剧本" : "上传源视频")}
      </span>
      <span className="text-xs font-normal text-muted-foreground">
        {creative ? "添加参考链接" : `${fileType} · ${fileLimit} MB 以内`}
      </span>
    </>
  );
  const tileClass =
    "h-auto min-h-24 w-full min-w-0 flex-col gap-2 rounded-2xl border border-dashed border-border px-3 py-4 @2xl:min-h-46";

  return (
    <>
      <Card className="@container gap-0 overflow-visible rounded-t-none rounded-b-3xl border border-t-0 border-border p-0 ring-0">
        <CardContent className="grid gap-3 p-3 md:gap-4 md:p-4 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,3.5fr)]">
          <div className="min-w-0">
            {creative ? (
              <StudioReferences
                {...{ owner, disabled, onAuthenticate }}
                value={references}
                onChange={setReferences}
              />
            ) : (
              <>
                <Input
                  ref={fileInput}
                  type="file"
                  hidden
                  accept={uploading ? ".txt,.docx,.md" : ".mp4,.mov"}
                  onChange={(event) => {
                    selectFile(event.target.files?.[0]);
                    event.target.value = "";
                  }}
                />
                <Button
                  variant="ghost"
                  className={tileClass}
                  onClick={() => fileInput.current?.click()}
                >
                  {tile}
                </Button>
                {fileError && <FieldError>{fileError}</FieldError>}
                {file && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setFile(undefined);
                      setFileError("");
                    }}
                  >
                    移除文件
                  </Button>
                )}
              </>
            )}
          </div>
          {mode === "redraw" ? (
            <div className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/40 p-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <Film aria-hidden="true" className="size-4" /> 转绘设置
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor={`${id}-style`}>转绘风格</FieldLabel>
                  {stylePicker}
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-market`}>目标市场</FieldLabel>
                  <NativeSelect
                    id={`${id}-market`}
                    value={values.market ?? redrawMarkets[0][0]}
                    onChange={(event) => update("market", event.target.value)}
                    className="w-full"
                  >
                    {redrawMarkets.map(([value, label]) => (
                      <NativeSelectOption key={value} value={value}>
                        {label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
            </div>
          ) : (
            <InputGroup className="h-28 items-start rounded-2xl border-transparent bg-transparent @2xl:h-46">
              <PromptEditor
                label={creative ? "剧本创作要求" : "剧本文本"}
                contextKey={id}
                replicaId={id}
                draft={initialDraft}
                inputGroup
                editable={!disabled}
                className="h-28 overflow-y-auto p-2.5 @2xl:h-46"
                placeholder={
                  creative ? "输入短剧想法" : "粘贴剧本文本，可按「第1集」分集…"
                }
                onReady={(session) => {
                  editor.current = session;
                }}
                onDispose={() => {
                  editor.current = null;
                }}
                onChange={({ draft }, transaction) => {
                  if (!transaction?.docChanged) return;
                  setText(
                    draft.document.content
                      .map((block) =>
                        (block.content ?? [])
                          .map((inline) =>
                            inline.type === "text"
                              ? inline.text
                              : inline.type === "hardBreak"
                                ? "\n"
                                : "",
                          )
                          .join(""),
                      )
                      .join("\n"),
                  );
                }}
              />
            </InputGroup>
          )}
        </CardContent>
        <CardFooter className="flex-wrap justify-between gap-2 border-t-0 bg-transparent px-3 pt-0 pb-3 md:px-4 md:pb-4">
          {creative && (
            <Toolbar className="flex-wrap gap-x-2 gap-y-1">
              <ToolbarGroup
                appearance="plain"
                separated
                className="shrink-0"
                aria-label="素材和风格"
              >
                <StudioReferences
                  {...{ owner, disabled, onAuthenticate }}
                  value={references}
                  onChange={setReferences}
                  compact
                />
                <StudioReferences
                  {...{ owner, disabled, onAuthenticate }}
                  value={references}
                  onChange={setReferences}
                  compact
                  libraryOnly
                />
                {stylePicker}
              </ToolbarGroup>
              <ToolbarGroup
                appearance="plain"
                separated
                className="shrink-0"
                aria-label="创作设置"
              >
                {settings.map(({ key, label, field, icon: Icon }) => (
                  <Popover key={key}>
                    <PopoverTrigger asChild>
                      <Button size="sm" data-size="toolbar" variant="ghost">
                        <Icon data-icon="inline-start" aria-hidden="true" />
                        {label}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start">
                      <Field>
                        <FieldLabel htmlFor={`${id}-${key}`}>
                          {field}
                        </FieldLabel>
                        {key === "ratio" ? (
                          <NativeSelect
                            id={`${id}-${key}`}
                            value={values[key] ?? ""}
                            onChange={(event) =>
                              update(key, event.target.value)
                            }
                          >
                            <NativeSelectOption value="">
                              由 Agent 建议
                            </NativeSelectOption>
                            {["9:16", "16:9", "1:1", "4:3", "3:4"].map(
                              (ratio) => (
                                <NativeSelectOption key={ratio} value={ratio}>
                                  {ratio}
                                </NativeSelectOption>
                              ),
                            )}
                          </NativeSelect>
                        ) : (
                          <Input
                            id={`${id}-${key}`}
                            type={key === "episodes" ? "number" : "text"}
                            min={key === "episodes" ? 1 : undefined}
                            maxLength={200}
                            value={values[key] ?? ""}
                            onChange={(event) =>
                              update(key, event.target.value)
                            }
                          />
                        )}
                      </Field>
                    </PopoverContent>
                  </Popover>
                ))}
              </ToolbarGroup>
            </Toolbar>
          )}
          {uploading && stylePicker}
          <Toolbar className="ml-auto shrink-0 gap-3 whitespace-nowrap">
            {creative && (
              <InputGroupText className="text-xs tabular-nums">
                {Array.from(text).length} 字
              </InputGroupText>
            )}
            <Button
              type="button"
              size={creative ? "icon" : "default"}
              className={creative ? "size-10 rounded-full" : undefined}
              aria-label={creative ? "开始创作" : undefined}
              disabled={
                disabled ||
                (creative &&
                  !text.trim() &&
                  !references.length &&
                  !stylePreset) ||
                (uploading && !file && !text.trim()) ||
                (mode === "redraw" && !file)
              }
              onClick={start}
            >
              {creative ? (
                <ArrowUp aria-hidden="true" />
              ) : uploading ? (
                "开始导入"
              ) : (
                "开始转绘"
              )}
            </Button>
          </Toolbar>
        </CardFooter>
      </Card>
      {referenceError && <FeedbackToast message={referenceError} />}
      {creative && (
        <div
          role="group"
          aria-label="推荐创作提示词"
          className="mt-4 flex flex-wrap gap-2"
        >
          {starters.map(([label, starter]) => (
            <Button
              key={label}
              variant="outline"
              size="sm"
              className="rounded-full px-3"
              disabled={disabled}
              onClick={() => {
                const instance = editor.current?.editor;
                if (!instance) return;
                const insert = text.trim()
                  ? [
                      {
                        type: "paragraph",
                        content: [{ type: "text", text: starter }],
                      },
                    ]
                  : starter;
                const position = text.trim()
                  ? instance.state.doc.content.size
                  : { from: 0, to: instance.state.doc.content.size };
                if (
                  instance
                    .chain()
                    .insertContentAt(position, insert)
                    .focus("end", { scrollIntoView: false })
                    .run()
                ) {
                  const field = instance.view.dom;
                  field.scrollTop = field.scrollHeight;
                }
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
    </>
  );
}
