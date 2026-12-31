import { Typeset } from "@/components/ui/typeset";
import { FeedbackToast } from "@/components/feedback/feedback-toast";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  ArrowUp,
  Blend,
  Proportions,
  BookOpen,
  Globe,
  Info,
  Frame,
  Paintbrush,
  PenLine,
  X,
  Plus,
  SlidersHorizontal,
  WandSparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudioGenre } from "./studio-genre";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Slider } from "@/components/ui/slider";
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
import { OptionSelect } from "@/components/ui/option-select";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { InputGroupText } from "@/components/ui/input-group";
import {
  DropdownMenu,
  DropdownMenuContent,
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
import {
  ScriptUpload,
  StudioPicker,
  type StudioChoice,
} from "./studio-pickers";
import { languageNames, TranslationFields } from "./studio-translation";
import { commerceHooks, studioTopics, topicPrompt } from "./studio-catalog";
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
    "创意生成剧本",
    "请将我提供的创意扩写为分集剧本，包含场景、人物动作与对白。",
  ],
  [
    "玄幻仙侠短剧创意",
    "请构思一部玄幻仙侠短剧，主角意外获得一件灵器，却因此被昔日同门追杀。",
  ],
  [
    "小说改编",
    "保留小说主线和人物动机，把内心独白转为动作和对白，标注每集悬念。",
  ],
  [
    "都市男频短剧创意",
    "围绕一名陷入职业危机的普通人，设计三次靠专业能力扭转局势的选择。",
  ],
  [
    "东方神话志怪短剧创意",
    "为一件民间器物设计一条超自然规则，写出违背规则的代价。",
  ],
  [
    "小说拆解",
    "请将我提供的小说拆解为短剧大纲，列出关键人物、主线冲突和各集反转。",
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
  [
    "都市恋爱短剧创意",
    "请构思一部都市恋爱短剧，主角因一次身份误会与旧日恋人重逢。",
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
const counts = [1, 5, 10, 30, 60, 80, 100];
function nearestPreset(count: number) {
  return counts.reduce(
    (best, n, i) =>
      Math.abs(n - count) < Math.abs(counts[best] - count) ? i : best,
    0,
  );
}
const scriptSuggestion = "写一部都市短剧：一位钟表匠收到了一封来自明天的信。";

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
  const [videoReady, setVideoReady] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const player = video.current;
    if (!file || !player || mode !== "redraw") return;
    const url = URL.createObjectURL(file);
    player.src = url;
    return () => {
      player.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [file, mode]);
  const [fileError, setFileError] = useState("");
  const [referenceError, setReferenceError] = useState("");
  const [references, setReferences] = useState<PersonalReferenceItem[]>([]);
  const [stylePreset, setStylePreset] = useState<Readonly<StyleDetail> | null>(
    null,
  );
  const [tags, setTags] = useState<string[]>([]);
  const [values, setValues] = useState<
    Partial<Record<(typeof settings)[number]["key"] | "market", string>>
  >(mode === "create" ? { market: "中国大陆", episodes: "10" } : {});
  const [mentionOpen, setMentionOpen] = useState(false);
  const [styleConfirmation, setStyleConfirmation] = useState(false);
  const pickStyleAfterClose = useRef(false);
  const styleTrigger = useRef<HTMLButtonElement>(null);
  const commerce = mode === "commerce";
  const creative = mode === "create" || commerce;
  const suggestion = commerce
    ? "帮我写个2分钟左右的电商短剧，卖自带线充电宝，剧情紧凑、有反转，突出出门不用再带充电线。"
    : scriptSuggestion;
  const recommendations = commerce ? commerceStarters : starters;
  const [commerceMedia, setCommerceMedia] = useState<CommerceMedia>({});
  const [hook, setHook] = useState<StudioChoice>();
  const [idea, setIdea] = useState<StudioChoice>();
  const [videoMode, setVideoMode] = useState("redraw");
  const translating = mode === "redraw" && videoMode === "translation";
  const [languages, setLanguages] = useState({ source: "zh", target: "en" });
  const [skillSearch, setSkillSearch] = useState("");
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const invalidEpisodes = Boolean(
    (mode === "create" && !values.episodes) ||
    (!!values.episodes &&
      (!Number.isSafeInteger(Number(values.episodes)) ||
        Number(values.episodes) < 1)),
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

    setVideoReady(false);
    setFile(selected);
  }

  function update(key: keyof typeof values, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
  }

  const missingCreativeInput =
    !text.trim() &&
    !tags.length &&
    !values.topic?.trim() &&
    !references.length &&
    !Object.keys(commerceMedia).length &&
    !stylePreset;
  function start(
    action: "create" | "skill" | "preferences" | "withoutStyle" = "create",
  ) {
    if (disabled || invalidEpisodes || (creative && missingCreativeInput))
      return;
    if (mode === "redraw" && (!file || !videoReady)) return;
    if (translating) {
      onStart({
        kind: "redraw",
        translation: languages,
        file,
        style: "",
        market: "",
      });
      return;
    }
    if (
      commerce &&
      commerceMedia.商品 &&
      commerceMedia.商品.id === commerceMedia.角色?.id
    ) {
      setReferenceError("请为商品与角色选择不同的素材。");
      return;
    }
    const media = commerce
      ? [
          ...commerceSlots.flatMap(({ label }) => commerceMedia[label] ?? []),
          ...references,
        ]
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
      !stylePreset &&
      action === "create"
    ) {
      setStyleConfirmation(true);
      return;
    }
    if (creative) {
      const notes = settings.flatMap(({ key, field }) => {
        const value =
          key === "topic"
            ? [...tags, values.topic?.trim()].filter(Boolean).join("、")
            : values[key]?.trim();
        return value ? [`${field}：${value}`] : [];
      });
      const prompt = [
        commerce && "请创作电商短剧。",
        text.trim(),
        ...(commerce
          ? commerceSlots.flatMap(({ label }) =>
              commerceMedia[label]
                ? [label + "：" + commerceMedia[label]!.title]
                : [],
            )
          : []),
        idea && "创意：" + idea.description,
        hook && "开场钩子：" + hook.description,
        ...notes,
        values.market && "目标市场：" + values.market,
      ]
        .filter(Boolean)
        .join("\n");
      if (Array.from(prompt).length > 100000) {
        setReferenceError("创作要求与设置合计不能超过 100000 字。");
        return;
      }
      onStart({
        kind: "create",
        ...(action === "skill" ? { chooseSkill: true } : {}),
        ...(action === "preferences" ? { openPreferences: true } : {}),
        prompt,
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

  const StyleIcon = !commerce ? Blend : Paintbrush;
  const RatioIcon = !commerce ? Proportions : Frame;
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
        <StyleIcon aria-hidden="true" />
        <Typeset
          as="span"
          className="max-w-24 truncate"
          title={stylePreset?.name}
        >
          {stylePreset?.name ?? "风格"}
        </Typeset>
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
      <StyleIcon aria-hidden="true" />
      风格
    </Button>
  );

  const ratioPicker = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          data-size="toolbar"
          variant="ghost"
          aria-label="画面比例"
        >
          <RatioIcon data-icon="inline-start" aria-hidden="true" />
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
  );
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
            <DialogTitle>不选风格，继续创建项目？</DialogTitle>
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
                start("withoutStyle");
              }}
            >
              继续创建
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StudioComposerCard
        underModes
        className={
          !creative
            ? styles.uploadComposer
            : mode === "create"
              ? styles.createComposer
              : styles.commerceComposer
        }
        media={
          !creative ? null : commerce ? (
            <CommerceSources
              owner={owner}
              value={commerceMedia}
              onChange={setCommerceMedia}
              disabled={disabled}
              onAuthenticate={onAuthenticate}
            />
          ) : (
            <StudioReferences
              {...{ owner, disabled, onAuthenticate }}
              value={references}
              onChange={setReferences}
            />
          )
        }
        footer={
          <>
            {creative && (
              <Toolbar className="flex-wrap gap-x-2 gap-y-1">
                <ToolbarGroup
                  appearance="plain"
                  separated
                  className="max-w-full flex-wrap"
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
                    mention={{
                      open: mentionOpen,
                      onOpenChange: setMentionOpen,
                    }}
                    libraryOnly
                  />
                  <Popover
                    open={skillMenuOpen}
                    onOpenChange={(open) => {
                      setSkillMenuOpen(open);
                      if (!open) setSkillSearch("");
                    }}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        disabled={disabled}
                        size="sm"
                        data-size="toolbar"
                        variant="ghost"
                      >
                        <WandSparkles
                          data-icon="inline-start"
                          aria-hidden="true"
                        />
                        技能
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      className="grid gap-3"
                      onCloseAutoFocus={(event) => {
                        if (editor.current?.editor.isFocused)
                          event.preventDefault();
                      }}
                    >
                      <Input
                        type="search"
                        aria-label="搜索技能"
                        placeholder="搜索技能"
                        value={skillSearch}
                        onChange={(e) => setSkillSearch(e.target.value)}
                      />
                      <div className="flex max-h-52 flex-col overflow-y-auto">
                        {recommendations
                          .filter(([label]) =>
                            label.includes(skillSearch.trim()),
                          )
                          .map(([label, starter]) => (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="justify-start"
                              key={label}
                              onClick={() => {
                                setSkillMenuOpen(false);
                                setSkillSearch("");
                                appendStarter(starter);
                              }}
                            >
                              {label}
                            </Button>
                          ))}
                      </div>
                      {!commerce && (
                        <Button
                          disabled={
                            disabled || invalidEpisodes || missingCreativeInput
                          }
                          onClick={() => {
                            setSkillMenuOpen(false);
                            start("skill");
                          }}
                        >
                          创建项目并选择技能
                        </Button>
                      )}
                    </PopoverContent>
                  </Popover>
                  {commerce && (
                    <>
                      <StudioPicker
                        title="创意"
                        items={commerceStarters.map(([label, description]) => ({
                          label,
                          description,
                        }))}
                        onChoose={setIdea}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={disabled}
                          aria-pressed={!!idea}
                        >
                          <PenLine data-icon="inline-start" />
                          创意
                        </Button>
                      </StudioPicker>
                      <StudioPicker
                        title="Hook"
                        items={commerceHooks}
                        custom={hook?.description ?? ""}
                        onChoose={setHook}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={disabled}
                          aria-label="开场钩子"
                          aria-pressed={!!hook}
                        >
                          Hook
                        </Button>
                      </StudioPicker>
                    </>
                  )}
                  {stylePicker}
                </ToolbarGroup>
                {!commerce && (
                  <ToolbarGroup
                    appearance="plain"
                    separated
                    className="max-w-full flex-wrap"
                    aria-label="题材与选题"
                  >
                    <StudioGenre
                      id={id + "-topic"}
                      selected={tags}
                      onSelect={setTags}
                      disabled={disabled}
                      custom={values.topic ?? ""}
                      onCustom={(value) => update("topic", value)}
                    />
                    <StudioPicker
                      title="剧本选题库"
                      items={studioTopics.map((topic) => ({
                        label: topic.title,
                        description: topic.premise,
                        category: topic.category,
                      }))}
                      onChoose={(item) => {
                        const topic = studioTopics.find(
                          (t) => t.title === item.label,
                        );
                        if (topic) appendStarter(topicPrompt(topic));
                      }}
                    >
                      <Button size="sm" variant="ghost" disabled={disabled}>
                        <BookOpen data-icon="inline-start" />
                        选题库
                      </Button>
                    </StudioPicker>
                  </ToolbarGroup>
                )}
                <ToolbarGroup
                  appearance="plain"
                  separated
                  className="max-w-full flex-wrap"
                  aria-label="创作设置"
                >
                  {!commerce && ratioPicker}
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
                        <Typeset as="span" className="max-w-48 truncate">
                          {!commerce
                            ? [
                                values.market === "海外"
                                  ? "面向海外市场"
                                  : "面向中国市场",
                                values.episodes
                                  ? values.episodes + " 集"
                                  : "请填写集数",
                              ].join(" · ")
                            : [
                                values.market,
                                values.episodes && `${values.episodes} 集`,
                              ]
                                .filter(Boolean)
                                .join(" · ") ||
                              (commerce ? "偏好" : "生成设置")}
                        </Typeset>
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="start"
                      aria-label="生成设置"
                      className="grid w-80 max-w-[calc(100vw-2rem)] gap-3"
                    >
                      <FieldGroup className="gap-3">
                        {commerce && ratioPicker}
                        {!commerce ? (
                          <FieldSet disabled={disabled} className="gap-2">
                            <FieldLegend variant="label">
                              剧本本土化
                            </FieldLegend>
                            <ToggleGroup
                              type="single"
                              variant="outline"
                              className="w-full"
                              aria-label="剧本本土化"
                              value={values.market}
                              onValueChange={(v) => {
                                if (v) update("market", v);
                              }}
                            >
                              <ToggleGroupItem value="中国大陆">
                                国内剧本
                              </ToggleGroupItem>
                              <ToggleGroupItem value="海外">
                                出海剧本
                              </ToggleGroupItem>
                            </ToggleGroup>
                          </FieldSet>
                        ) : (
                          <Field>
                            <FieldLabel htmlFor={id + "-audience"}>
                              目标市场
                            </FieldLabel>
                            <OptionSelect
                              id={id + "-audience"}
                              value={values.market ?? ""}
                              disabled={disabled}
                              placeholder="由 Agent 建议"
                              onValueChange={(value) => update("market", value)}
                              options={[
                                { value: "", label: "由 Agent 建议" },
                                ...redrawMarkets
                                  .slice(1)
                                  .map(([value, label]) => ({ value, label })),
                              ]}
                            />
                          </Field>
                        )}
                        <Field data-invalid={invalidEpisodes}>
                          <FieldLabel htmlFor={`${id}-episodes`}>
                            计划集数
                          </FieldLabel>
                          {!commerce && (
                            <Slider
                              aria-label="生成集数"
                              disabled={disabled}
                              min={0}
                              max={counts.length - 1}
                              step={1}
                              value={[nearestPreset(Number(values.episodes))]}
                              onValueChange={([index]) =>
                                update("episodes", String(counts[index]))
                              }
                            />
                          )}
                          <Input
                            disabled={disabled}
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
                          <ToggleGroup
                            type="single"
                            size="sm"
                            className="flex-wrap"
                            aria-label="常用集数"
                            value={values.episodes ?? ""}
                            onValueChange={(value) => {
                              if (value || commerce) update("episodes", value);
                            }}
                          >
                            {counts.map((n) => (
                              <ToggleGroupItem
                                disabled={disabled}
                                aria-label={n + " 集"}
                                key={n}
                                value={String(n)}
                              >
                                {commerce
                                  ? n + " 集"
                                  : String(n).padStart(2, "0")}
                              </ToggleGroupItem>
                            ))}
                          </ToggleGroup>
                          {invalidEpisodes && (
                            <FieldError>请输入大于零的整数。</FieldError>
                          )}
                        </Field>
                        <Button
                          disabled={
                            disabled || invalidEpisodes || missingCreativeInput
                          }
                          variant="outline"
                          onClick={() => start("preferences")}
                        >
                          创建项目并设置模型与偏好
                        </Button>
                      </FieldGroup>
                    </PopoverContent>
                  </Popover>
                </ToolbarGroup>
              </Toolbar>
            )}
            {mode === "redraw" && (
              <Toolbar className="flex-wrap gap-2">
                <ToggleGroup
                  className="rounded-lg bg-background p-0.5"
                  type="single"
                  aria-label="一键出海/复刻"
                  disabled={disabled}
                  value={videoMode}
                  onValueChange={(v) => {
                    if (v) setVideoMode(v);
                  }}
                >
                  <ToggleGroupItem
                    className="h-7 data-[state=on]:bg-muted"
                    value="redraw"
                  >
                    转绘
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    className="h-7 data-[state=on]:bg-muted"
                    value="translation"
                  >
                    翻译
                  </ToggleGroupItem>
                </ToggleGroup>
                {translating ? (
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="ghost" size="sm" disabled={disabled}>
                        {languageNames[languages.source]} →{" "}
                        {languageNames[languages.target]}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start">
                      <TranslationFields
                        value={languages}
                        onChange={setLanguages}
                        disabled={disabled}
                      />
                    </PopoverContent>
                  </Popover>
                ) : (
                  <>
                    {stylePicker}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="sm" disabled={disabled}>
                          <Globe data-icon="inline-start" />
                          {values.market &&
                          values.market !== redrawMarkets[0][0]
                            ? values.market
                            : "目标地区"}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuRadioGroup
                          value={values.market ?? redrawMarkets[0][0]}
                          onValueChange={(v) => update("market", v)}
                        >
                          {redrawMarkets.map(([value, label]) => (
                            <DropdownMenuRadioItem key={value} value={value}>
                              {label}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuRadioGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    {ratioPicker}
                  </>
                )}
              </Toolbar>
            )}
            {uploading && (
              <Toolbar>
                {stylePicker}
                {ratioPicker}
              </Toolbar>
            )}
            <Toolbar className="ml-auto shrink-0 gap-3 whitespace-nowrap">
              {!commerce && creative && (
                <InputGroupText className="text-xs tabular-nums">
                  {Array.from(text).length}
                  {!commerce && "/100000"} 字
                </InputGroupText>
              )}
              <Button
                type="button"
                size="icon"
                className={
                  !creative
                    ? "rounded-full disabled:bg-muted-foreground/30 disabled:text-muted-foreground disabled:opacity-100"
                    : creative
                      ? "size-10 rounded-full @2xl:size-9"
                      : undefined
                }
                aria-label={
                  commerce
                    ? "开始电商短剧"
                    : creative || uploading
                      ? "开始创作"
                      : translating
                        ? "创建翻译项目"
                        : "开始转绘"
                }
                disabled={
                  disabled ||
                  invalidEpisodes ||
                  (creative && missingCreativeInput) ||
                  (uploading && !file && !text.trim()) ||
                  (mode === "redraw" && (!file || !videoReady))
                }
                onClick={() => start()}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
            </Toolbar>
          </>
        }
      >
        {mode === "redraw" ? (
          <Field data-invalid={!!fileError} data-disabled={disabled}>
            <Input
              aria-invalid={!!fileError}
              aria-describedby={fileError ? id + "-file-error" : undefined}
              disabled={disabled}
              ref={fileInput}
              type="file"
              hidden
              accept=".mp4,.mov"
              onChange={(event) => {
                selectFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            <div
              className="relative flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-border p-3 data-[empty=true]:min-h-46"
              data-empty={!file}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!disabled) selectFile(e.dataTransfer.files[0]);
              }}
            >
              <Button
                variant="ghost"
                disabled={disabled}
                className="h-auto max-w-full flex-col gap-4 text-muted-foreground after:absolute after:inset-0"
                onClick={() => fileInput.current?.click()}
              >
                {!file && (
                  <span
                    aria-hidden="true"
                    className="relative h-14 w-22 -rotate-2 rounded-sm border bg-[url('/design/tools/video-remake.webp')] bg-cover bg-center"
                  >
                    <span className="absolute -top-2 -right-2 grid size-5 place-items-center rounded-full bg-secondary text-foreground">
                      <Plus />
                    </span>
                  </span>
                )}
                <Typeset as="span" className="max-w-full truncate">
                  {file?.name || "上传视频"}
                </Typeset>
              </Button>
              {!file && (
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="relative h-auto max-w-full text-xs font-normal whitespace-normal text-muted-foreground"
                    >
                      请确认上传的视频拥有合法版权或已获得授权，格式要求
                      <Info data-icon="inline-end" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto text-xs">
                    支持 MP4 / MOV，5–60 秒，最大 500 MB。
                  </PopoverContent>
                </Popover>
              )}
            </div>
            {file && (
              <video
                key={file.name}
                ref={video}
                controls
                preload="metadata"
                className="max-h-44 w-full rounded-xl"
                aria-label="预览源视频"
                onLoadedMetadata={(event) => {
                  const duration = event.currentTarget.duration;
                  const valid =
                    Number.isFinite(duration) &&
                    duration >= 5 &&
                    duration <= 60;
                  setVideoReady(valid);
                  setFileError(valid ? "" : "请选择 5–60 秒的视频。");
                }}
                onError={() => {
                  setVideoReady(false);
                  setFileError("无法读取视频，请检查格式或重新选择。");
                }}
              />
            )}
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
        ) : uploading ? (
          <ScriptUpload
            value={text}
            disabled={disabled}
            file={file}
            error={fileError}
            formats={fileType}
            limit={fileLimit}
            onFile={selectFile}
            onError={setFileError}
            onChange={(value) => {
              setFile(undefined);
              setText(value);
              setFileError("");
            }}
          />
        ) : (
          <div
            className="relative min-w-0"
            onKeyDownCapture={(event) => {
              if (
                creative &&
                !disabled &&
                event.key === "@" &&
                !event.nativeEvent.isComposing &&
                (event.target as HTMLElement).isContentEditable &&
                (!text || /\s$/u.test(text))
              ) {
                event.preventDefault();
                setMentionOpen(true);
                return;
              }
              if (
                creative &&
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
            {commerce && references.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1">
                {references.map((ref) => (
                  <Button
                    variant="secondary"
                    size="xs"
                    key={ref.id}
                    disabled={disabled}
                    className="max-w-full"
                    aria-label={"移除参考" + ref.title}
                    onClick={() =>
                      setReferences(
                        references.filter((item) => item.id !== ref.id),
                      )
                    }
                  >
                    <Typeset as="span" className="truncate">
                      {ref.title}
                    </Typeset>
                    <X data-icon="inline-end" />
                  </Button>
                ))}
              </div>
            )}
            {commerce && (idea || hook) && (
              <div className="mb-2 flex flex-wrap gap-1">
                {idea && (
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => setIdea(undefined)}
                    aria-label="清空创意"
                  >
                    创意：{idea.label}
                    <X data-icon="inline-end" />
                  </Button>
                )}
                {hook && (
                  <Button
                    size="xs"
                    variant="secondary"
                    className="max-w-full"
                    onClick={() => setHook(undefined)}
                    aria-label="清空Hook"
                  >
                    <Typeset as="span" className="truncate">
                      Hook：{hook.label}
                    </Typeset>
                    <X data-icon="inline-end" />
                  </Button>
                )}
              </div>
            )}
            {tags.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1">
                {tags.map((tag) => (
                  <Button
                    key={tag}
                    disabled={disabled}
                    size="xs"
                    variant="secondary"
                    aria-label={"移除题材" + tag}
                    onClick={() => setTags(tags.filter((item) => item !== tag))}
                  >
                    #{tag}
                    <X data-icon="inline-end" />
                  </Button>
                ))}
              </div>
            )}
            <StudioPrompt
              onSkillShortcut={
                creative ? () => setSkillMenuOpen(true) : undefined
              }
              onEditorChange={(session) => {
                editor.current = session;
              }}
              label={commerce ? "电商短剧创作要求" : "剧本创作要求"}
              disabled={disabled}
              placeholder=""
              onTextChange={setText}
            />
            {creative && !text && (
              <Button
                type="button"
                disabled={disabled}
                variant="ghost"
                size="xs"
                className="absolute top-1 left-0 h-auto max-w-full justify-start gap-1 p-0 text-left text-sm font-normal whitespace-normal text-muted-foreground hover:bg-transparent"
                aria-label="使用此提示词"
                onClick={() => appendStarter(suggestion)}
              >
                <span>{suggestion}</span>
                <Kbd className="shrink-0 whitespace-nowrap">Tab ⇥</Kbd>
              </Button>
            )}
          </div>
        )}
      </StudioComposerCard>
      {referenceError && <FeedbackToast message={referenceError} />}
      {mode === "create" && (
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
                  className="h-9 rounded-full border border-border bg-card px-5 font-normal"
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
