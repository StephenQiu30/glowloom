import { FeedbackToast } from "@/components/feedback/feedback-toast";
import { useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import {
  ArrowUp,
  BookOpen,
  FileText,
  Frame,
  Paintbrush,
  PenLine,
  Plus,
  SlidersHorizontal,
  WandSparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import {
  Field,
  FieldLabel,
  FieldSet,
  FieldLegend,
  FieldGroup,
  FieldError,
} from "@/components/ui/field";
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
import { InputGroupText } from "@/components/ui/input-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import { StudioComposerCard } from "@/components/studios/studio-entry";
import { StudioPrompt } from "@/components/studios/studio-prompt";
import type { ComposerSession } from "@/components/generation/composer-session";
import styles from "./studio.module.css";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import {
  CommerceSources,
  commerceSlots,
  type CommerceMedia,
} from "./studio-commerce";
import { studioTopics, topicPrompt } from "./studio-catalog";
import type { StudioMode } from "./studio-input";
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
  { key: "topic", field: "题材或主题" },
  { key: "ratio", field: "画面比例" },
  {
    key: "episodes",
    field: "计划集数",
  },
] as const;

const aspectRatios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;

const starters = [
  [
    "爆款短剧复刻",
    "请拆解参考短剧的开场、冲突和节奏，为我的人物和场景构思一个原创故事。",
  ],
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
  [
    "都市男频短剧创意",
    "围绕一名陷入职业危机的普通人，设计三次靠专业能力扭转局势的选择。",
  ],
  [
    "小说改编",
    "保留小说主线和人物动机，把内心独白转为动作和对白，标注每集悬念。",
  ],
  [
    "东方神话志怪短剧创意",
    "为一件民间器物设计一条超自然规则，写出违背规则的代价。",
  ],
  [
    "种田赶海短剧创意",
    "围绕渔村一场意外收获，设计经营困境、邻里冲突和第一集反转。",
  ],
  [
    "古装爱情短剧创意",
    "以一场被迫合作展开古装爱情故事，让男女主角各自隐藏一个秘密。",
  ],
  [
    "末世规则短剧创意",
    "设定一条每天变化的生存规则，让主角从第一集的异常中找到线索。",
  ],
] as const;

const commerceStarters = [
  [
    "场景种草",
    "用一个具体的使用场景引出商品，先呈现人物的困境，再用镜头展示解决过程。",
  ],
  ["反差开场", "从一个与结局相反的判断开场，用三次可见的行动揭示真相。"],
  [
    "体验对比",
    "围绕同一项任务设计使用前后的对比镜头，所有效果表述都以商品资料为准。",
  ],
] as const;

export type StudioPromptHandle = { append: (prompt: string) => void };
const suggestion = "写一部都市短剧：一位钟表匠收到了一封来自明天的信。";

export function StudioComposer({
  mode,
  disabled,
  onStart,
  owner,
  onAuthenticate,
  promptRef,
}: {
  promptRef?: Ref<StudioPromptHandle>;
  mode: StudioMode;
  disabled: boolean;
  onStart: (input: StudioInput) => void;
  owner?: ReferenceOwner;
  onAuthenticate?: () => void;
}) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useRef<ComposerSession>(null);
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
  const [styleConfirmation, setStyleConfirmation] = useState(false);
  const pickStyleAfterClose = useRef(false);
  const styleTrigger = useRef<HTMLButtonElement>(null);
  const commerce = mode === "commerce";
  const creative = mode === "create" || commerce;
  const recommendations = commerce ? commerceStarters : starters;
  const [commerceMedia, setCommerceMedia] = useState<CommerceMedia>({});
  const [hook, setHook] = useState("");
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const invalidEpisodes = Boolean(
    values.episodes &&
    (!Number.isSafeInteger(Number(values.episodes)) ||
      Number(values.episodes) < 1),
  );
  useImperativeHandle(promptRef, () => ({ append: appendStarter }));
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

  function start(chooseSkill = false, continueWithoutStyle = false) {
    if (disabled || invalidEpisodes) return;
    const media = commerce
      ? commerceSlots.flatMap(({ label }) => commerceMedia[label] ?? [])
      : references;
    const shared = {
      ...(commerce || values.market || values.ratio || values.episodes
        ? {
            settings: {
              market: values.market,
              ratio: values.ratio,
              episodes: values.episodes ? Number(values.episodes) : undefined,
              ...(commerce
                ? {
                    commerce: true,
                    slots: Object.fromEntries(
                      commerceSlots.flatMap(({ label }) =>
                        commerceMedia[label]
                          ? [[commerceMedia[label]!.id, label]]
                          : [],
                      ),
                    ),
                  }
                : {}),
            },
          }
        : {}),
      ...(media.length ? { references: media } : {}),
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
    if (
      (mode === "create" || uploading) &&
      owner &&
      !chooseSkill &&
      !stylePreset &&
      !continueWithoutStyle
    ) {
      setStyleConfirmation(true);
      return;
    }
    if (creative) {
      const notes = settings.flatMap(({ key, field }) => {
        const value = values[key]?.trim();
        return value ? [`${field}：${value}`] : [];
      });
      onStart({
        kind: "create",
        ...(chooseSkill ? { chooseSkill: true } : {}),
        prompt: [
          commerce && "请创作电商短剧。",
          text.trim(),
          ...(commerce
            ? commerceSlots.flatMap(({ label }) =>
                commerceMedia[label]
                  ? [label + "：" + commerceMedia[label]!.title]
                  : [],
              )
            : []),
          hook && "开场钩子：" + hook,
          ...notes,
          values.market && "目标市场：" + values.market,
        ]
          .filter(Boolean)
          .join("\n"),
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
        ...(values.ratio ? { ratio: values.ratio } : {}),
        ...shared,
      });
    }
  }

  function appendStarter(starter: string) {
    const instance = editor.current?.editor;
    if (!instance) return;
    const hasText = Boolean(text.trim());
    const end = instance.state.doc.content.size;
    const insert = hasText
      ? [{ type: "paragraph", content: [{ type: "text", text: starter }] }]
      : starter;
    if (
      instance
        .chain()
        .insertContentAt(hasText ? end : { from: 0, to: end }, insert)
        .focus("end", { scrollIntoView: false })
        .run()
    ) {
      const field = instance.view.dom;
      field.scrollTop = field.scrollHeight;
    }
  }

  const stylePicker = owner ? (
    <StyleLibraryPopover
      owner={owner}
      value={stylePreset}
      onChange={setStylePreset}
      disabled={disabled}
      flatSelection
    >
      <Button
        ref={styleTrigger}
        id={id + "-style"}
        variant="ghost"
        size="sm"
        data-size="toolbar"
      >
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
      <Dialog open={styleConfirmation} onOpenChange={setStyleConfirmation}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            if (pickStyleAfterClose.current) {
              event.preventDefault();
              pickStyleAfterClose.current = false;
              requestAnimationFrame(() => styleTrigger.current?.click());
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>确认继续生成？</DialogTitle>
            <DialogDescription>
              尚未选择风格，后续人物和场景的风格可能不一致。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                pickStyleAfterClose.current = true;
                setStyleConfirmation(false);
              }}
            >
              选择风格
            </Button>
            <Button
              onClick={() => {
                setStyleConfirmation(false);
                start(false, true);
              }}
            >
              继续生成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StudioComposerCard
        underModes
        className={styles.composer}
        media={
          commerce ? (
            <CommerceSources
              owner={owner}
              value={commerceMedia}
              onChange={setCommerceMedia}
              disabled={disabled}
              onAuthenticate={onAuthenticate}
            />
          ) : creative ? (
            <StudioReferences
              {...{ owner, disabled, onAuthenticate }}
              value={references}
              onChange={setReferences}
            />
          ) : (
            <Field data-invalid={!!fileError} data-disabled={disabled}>
              <Input
                aria-invalid={!!fileError}
                aria-describedby={fileError ? id + "-file-error" : undefined}
                disabled={disabled}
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
                disabled={disabled}
                className={tileClass}
                onClick={() => fileInput.current?.click()}
              >
                {tile}
              </Button>
              {fileError && (
                <FieldError id={id + "-file-error"}>{fileError}</FieldError>
              )}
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
            </Field>
          )
        }
        footer={
          <>
            {creative && (
              <Toolbar className="flex-wrap gap-x-2 gap-y-1">
                <ToolbarGroup
                  appearance="plain"
                  separated
                  className="shrink-0"
                  aria-label="素材和风格"
                >
                  {!commerce && (
                    <>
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
                    </>
                  )}
                  <Popover open={skillMenuOpen} onOpenChange={setSkillMenuOpen}>
                    <PopoverTrigger asChild>
                      <Button
                        disabled={disabled}
                        size="sm"
                        data-size="toolbar"
                        variant="ghost"
                      >
                        <WandSparkles aria-hidden="true" />
                        技能
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="grid gap-3">
                      <p className="text-sm">
                        技能随项目提供。创建项目后可以查看并选择可用技能。
                      </p>
                      <Button
                        disabled={disabled || invalidEpisodes}
                        onClick={() => {
                          setSkillMenuOpen(false);
                          start(true);
                        }}
                      >
                        创建项目并选择技能
                      </Button>
                    </PopoverContent>
                  </Popover>
                  {commerce && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          disabled={disabled}
                          size="sm"
                          data-size="toolbar"
                          variant="ghost"
                        >
                          <PenLine aria-hidden="true" />
                          {commerce ? "创意" : "创作提示"}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuLabel>提示词模板</DropdownMenuLabel>
                        <DropdownMenuGroup>
                          {recommendations.map(([label, prompt]) => (
                            <DropdownMenuItem
                              key={label}
                              onSelect={() => appendStarter(prompt)}
                            >
                              {label}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {commerce && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          disabled={disabled}
                          variant="ghost"
                          size="sm"
                          data-size="toolbar"
                        >
                          开场钩子
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent>
                        <Field>
                          <FieldLabel htmlFor={id + "-hook"}>
                            开场钩子
                          </FieldLabel>
                          <Input
                            id={id + "-hook"}
                            placeholder="第一幕怎样抓住观众？"
                            value={hook}
                            maxLength={200}
                            onChange={(e) => setHook(e.target.value)}
                          />
                        </Field>
                      </PopoverContent>
                    </Popover>
                  )}
                  {stylePicker}
                </ToolbarGroup>
                <ToolbarGroup
                  appearance="plain"
                  separated
                  className="max-w-full flex-wrap"
                  aria-label="题材与选题"
                >
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button size="sm" data-size="toolbar" variant="ghost">
                        <PenLine data-icon="inline-start" aria-hidden="true" />
                        题材
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start">
                      <Field>
                        <FieldLabel htmlFor={`${id}-topic`}>
                          题材或主题
                        </FieldLabel>
                        <Input
                          id={`${id}-topic`}
                          maxLength={200}
                          value={values.topic ?? ""}
                          onChange={(event) =>
                            update("topic", event.target.value)
                          }
                        />
                      </Field>
                    </PopoverContent>
                  </Popover>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        data-size="toolbar"
                        variant="ghost"
                        disabled={disabled}
                      >
                        <BookOpen data-icon="inline-start" aria-hidden="true" />
                        选题库
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      onCloseAutoFocus={(event) => {
                        if (editor.current?.editor.isFocused)
                          event.preventDefault();
                      }}
                    >
                      <DropdownMenuLabel>短剧选题</DropdownMenuLabel>
                      <DropdownMenuGroup>
                        {studioTopics
                          .filter((topic) =>
                            commerce ? topic.category === "电商短剧" : true,
                          )
                          .map((topic) => (
                            <DropdownMenuItem
                              key={topic.title}
                              onSelect={() => appendStarter(topicPrompt(topic))}
                            >
                              {topic.title}
                            </DropdownMenuItem>
                          ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </ToolbarGroup>
                <ToolbarGroup
                  appearance="plain"
                  separated
                  className="max-w-full flex-wrap"
                  aria-label="创作设置"
                >
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="sm"
                        data-size="toolbar"
                        variant="ghost"
                        aria-label="画面比例"
                      >
                        <Frame data-icon="inline-start" aria-hidden="true" />
                        {values.ratio || "画面比例"}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuRadioGroup
                        value={values.ratio || "auto"}
                        onValueChange={(value) =>
                          update("ratio", value === "auto" ? "" : value)
                        }
                      >
                        <DropdownMenuRadioItem value="auto">
                          由 Agent 建议
                        </DropdownMenuRadioItem>
                        {aspectRatios.map((ratio) => (
                          <DropdownMenuRadioItem key={ratio} value={ratio}>
                            {ratio}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        size="sm"
                        data-size="toolbar"
                        variant="ghost"
                        aria-label="生成设置"
                      >
                        <SlidersHorizontal
                          data-icon="inline-start"
                          aria-hidden="true"
                        />
                        <span className="max-w-48 truncate">
                          {[
                            values.market,
                            values.episodes && `${values.episodes} 集`,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "生成设置"}
                        </span>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="grid gap-3">
                      <Field>
                        <FieldLabel htmlFor={id + "-audience"}>
                          目标市场
                        </FieldLabel>
                        <NativeSelect
                          id={id + "-audience"}
                          value={values.market ?? ""}
                          onChange={(e) => update("market", e.target.value)}
                        >
                          <NativeSelectOption value="">
                            由 Agent 建议
                          </NativeSelectOption>
                          {redrawMarkets.slice(1).map(([value, label]) => (
                            <NativeSelectOption key={value} value={value}>
                              {label}
                            </NativeSelectOption>
                          ))}
                        </NativeSelect>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${id}-episodes`}>
                          计划集数
                        </FieldLabel>
                        <Input
                          id={`${id}-episodes`}
                          type="number"
                          aria-invalid={invalidEpisodes}
                          min={1}
                          step={1}
                          value={values.episodes ?? ""}
                          onChange={(event) =>
                            update("episodes", event.target.value)
                          }
                        />
                        <div
                          className="flex flex-wrap gap-1"
                          role="group"
                          aria-label="常用集数"
                        >
                          {[1, 5, 10, 30, 60, 80, 100].map((n) => (
                            <Button
                              key={n}
                              type="button"
                              variant={
                                values.episodes === String(n)
                                  ? "secondary"
                                  : "ghost"
                              }
                              aria-pressed={values.episodes === String(n)}
                              size="sm"
                              onClick={() => update("episodes", String(n))}
                            >
                              {n} 集
                            </Button>
                          ))}
                        </div>
                        {invalidEpisodes && (
                          <FieldError>请输入大于零的整数。</FieldError>
                        )}
                      </Field>
                    </PopoverContent>
                  </Popover>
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
                className={
                  creative ? "size-10 rounded-full @2xl:size-9" : undefined
                }
                aria-label={
                  commerce ? "开始电商短剧" : creative ? "开始创作" : undefined
                }
                disabled={
                  disabled ||
                  invalidEpisodes ||
                  (creative &&
                    !text.trim() &&
                    !references.length &&
                    !Object.keys(commerceMedia).length &&
                    !stylePreset) ||
                  (uploading && !file && !text.trim()) ||
                  (mode === "redraw" && !file)
                }
                onClick={() => start()}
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
          </>
        }
      >
        {mode === "redraw" ? (
          <FieldSet disabled={disabled}>
            <FieldLegend variant="label">转绘设置</FieldLegend>
            <FieldGroup className="grid gap-3 sm:grid-cols-3">
              <Field>
                <FieldLabel htmlFor={`${id}-style`}>转绘风格</FieldLabel>
                {stylePicker}
              </Field>
              <Field>
                <FieldLabel htmlFor={id + "-ratio"}>画面比例</FieldLabel>
                <NativeSelect
                  id={id + "-ratio"}
                  value={values.ratio ?? ""}
                  onChange={(e) => update("ratio", e.target.value)}
                >
                  <NativeSelectOption value="">模型默认</NativeSelectOption>
                  {aspectRatios.map((r) => (
                    <NativeSelectOption key={r} value={r}>
                      {r}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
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
            </FieldGroup>
          </FieldSet>
        ) : (
          <div
            className="relative min-w-0"
            onKeyDownCapture={(event) => {
              if (
                mode === "create" &&
                !disabled &&
                !text &&
                event.key === "Tab" &&
                !event.shiftKey &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                !event.nativeEvent.isComposing &&
                (event.target as HTMLElement).isContentEditable
              ) {
                event.preventDefault();
                appendStarter(suggestion);
              }
            }}
          >
            <StudioPrompt
              onSkillShortcut={
                creative ? () => setSkillMenuOpen(true) : undefined
              }
              onEditorChange={(session) => {
                editor.current = session;
              }}
              label={
                commerce
                  ? "电商短剧创作要求"
                  : creative
                    ? "剧本创作要求"
                    : "剧本文本"
              }
              disabled={disabled}
              placeholder={
                commerce
                  ? "描述商品、受众，以及你想讲的故事…"
                  : creative
                    ? suggestion
                    : "粘贴剧本文本，可按「第1集」分集…"
              }
              onTextChange={setText}
            />
            {mode === "create" && !text && (
              <Button
                type="button"
                disabled={disabled}
                variant="ghost"
                size="xs"
                className="absolute right-1 bottom-1 text-muted-foreground"
                aria-label="使用此提示词"
                onClick={() => appendStarter(suggestion)}
              >
                采用示例 <Kbd>Tab ⇥</Kbd>
              </Button>
            )}
          </div>
        )}
      </StudioComposerCard>
      {referenceError && <FeedbackToast message={referenceError} />}
      {creative && (
        <div
          role="group"
          aria-label="推荐创作提示词"
          className={styles.recommendations}
        >
          <OverflowNavigation label="推荐创作提示词" overlay>
            <div className="flex w-max min-w-full justify-center gap-2">
              {recommendations.map(([label, starter]) => (
                <Button
                  key={label}
                  variant="secondary"
                  size="sm"
                  className="rounded-full border-0 px-3"
                  disabled={disabled}
                  onClick={() => appendStarter(starter)}
                >
                  <span aria-hidden="true">/</span>
                  {label}
                </Button>
              ))}
            </div>
          </OverflowNavigation>
        </div>
      )}
    </>
  );
}
