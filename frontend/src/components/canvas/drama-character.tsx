import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import {
  ChevronDown,
  ClipboardList,
  CloudSun,
  Type,
  Focus,
  ImagePlus,
  LayoutPanelTop,
  Library,
  Mic,
  Pencil,
  MoreHorizontal,
  Shirt,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import { FieldSet, FieldLegend, FieldGroup } from "@/components/ui/field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuRadioGroup,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import {
  assetVariant,
  episodeLabels,
  characterViews,
  type CharacterData,
  type CharacterSettings,
  type DramaData,
} from "@/components/canvas-editor/lib/drama-document";
import type { DramaAction } from "./drama-nodes";

const casting: { tab: string; fields: Record<string, string> }[] = [
  {
    tab: "剧情人物",
    fields: {
      题材世界:
        "都市职场 县城悬疑 民国谍战 古装宫廷 江湖武侠 架空仙侠 都市情感 豪门家族 校园青春 乡村生活 古装探案 古装市井",
      剧中定位: "主线主角 关键搭档 主要对手 线索人物 情感牵引 群像成员",
    },
  },
  {
    tab: "基础信息",
    fields: {
      性别: "女 男 非二元",
      年龄阶段: "儿童 少年 青年 成熟成人 中年 老年",
      肤色: "浅 偏浅 中等 偏深 深",
      皮肤质感: "自然写实 清透细腻 电影柔润 纪实肌理 柔焦颗粒 时尚锐净",
      体型: "纤细 适中 健壮 圆润",
    },
  },
  {
    tab: "五官",
    fields: {
      脸型: "鹅蛋脸 圆脸 方脸 长窄脸 瓜子脸 菱形脸",
      鼻: "自然直鼻 挺直高鼻梁 低平鼻梁 微翘鼻 圆鼻头 轻弧鼻梁",
      唇: "自然薄唇 饱满唇 清晰唇峰 平直唇线 宽唇 微扬嘴角",
      眼: "杏眼 圆眼 细长眼 上扬眼尾 下垂眼尾 单眼皮",
      眉: "自然平眉 柔和弯眉 挑眉 细长柳叶眉 剑眉 自然浓眉",
      骨相结构: "自然柔和 饱满前额 高颧骨 眉骨突出 清晰下颌 短中庭",
    },
  },
];
const wardrobe = Object.entries({
  发型: "光头 寸头 短直发 长直发 波浪卷 紧密卷 编发 马尾 盘发／发髻 半束发",
  妆容: "素颜感 通勤淡妆 烟熏晚妆 复古红唇妆 桃粉妆 古装淡妆 英气妆 花钿妆 宫廷浓妆 冷艳古妆",
  服装风格:
    "松弛日常 青春学院 运动活力 街头潮酷 复古文艺 温柔轻盈 干练通勤 沉稳精英 精致贵气 隆重华丽 朴素亲和 清雅书卷 温婉端丽 飘逸出尘 飒爽江湖 威武肃杀 庄重威仪 华贵雍容",
  整体色调:
    "黑 灰 白 米 棕 红 橙 黄 粉 紫 蓝 青 绿 金 银 城市灰阶 藏蓝通勤 奶咖暖调 灰粉莓红 橄榄暖米 墨黑珊瑚 青瓷温白 朱砂暗金 青绿山水 水墨留白 秋山赭色 黛蓝月白",
  配饰与随身道具:
    "眼镜 腕表 戒指 耳饰 项链／玉佩 发簪 手机 随身包 文件／合同 信件 折扇 佩剑",
}).map(([tab, values]) => ({ tab, fields: { [tab]: values } }));

export type CharacterPanel = "casting" | "wardrobe";
export type AssetAction =
  DramaAction | "audio" | "upload" | "library" | "description";

export function CharacterDialog({
  kind,
  initial,
  onClose,
  onApply,
  disabled,
}: {
  kind: CharacterPanel;
  initial: CharacterSettings;
  disabled: boolean;
  onClose: () => void;
  onApply: (settings: CharacterSettings) => void;
}) {
  const [values, setValues] = useState(initial);
  const tabs = kind === "casting" ? casting : wardrobe;
  function set(field: string, chosen: string[]) {
    setValues((current) => {
      const result = { ...current };
      if (chosen.length) result[field] = chosen;
      else delete result[field];
      return result;
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="flex h-165 min-h-0 flex-col gap-5 overflow-hidden p-5 sm:max-w-200 sm:p-6"
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
      >
        <DialogHeader>
          <DialogTitle>
            {kind === "casting" ? "短剧选角" : "角色服化道"}
          </DialogTitle>
          <DialogDescription className="sr-only">
            选择角色特征，应用后加入当前角色的生成提示词。
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue={tabs[0].tab} className="min-h-0 flex-1 gap-5">
          <div className="shrink-0 overflow-x-auto">
            <TabsList variant="line">
              {tabs.map(({ tab }) => (
                <TabsTrigger key={tab} value={tab}>
                  {tab}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {tabs.map(({ tab, fields }) => (
            <TabsContent
              key={tab}
              value={tab}
              className="min-h-0 overflow-y-auto overscroll-contain px-1 py-1"
            >
              <FieldGroup>
                {Object.entries(fields).map(([field, choices]) => {
                  const chips = choices.split(" ").map((value) => (
                    <ToggleGroupItem
                      value={value}
                      key={value}
                      className="min-w-16 rounded-lg px-3 data-[state=on]:border-foreground data-[state=on]:bg-foreground data-[state=on]:text-background"
                    >
                      {value}
                    </ToggleGroupItem>
                  ));
                  return (
                    <FieldSet key={field} className="gap-2">
                      <FieldLegend variant="label">{field}</FieldLegend>
                      {field === "配饰与随身道具" ? (
                        <ToggleGroup
                          aria-label={field}
                          type="multiple"
                          variant="outline"
                          className="flex-wrap"
                          value={values[field] ?? []}
                          onValueChange={(next) => set(field, next)}
                        >
                          {chips}
                        </ToggleGroup>
                      ) : (
                        <ToggleGroup
                          aria-label={field}
                          type="single"
                          variant="outline"
                          className="flex-wrap"
                          value={values[field]?.[0] ?? ""}
                          onValueChange={(next) =>
                            set(field, next ? [next] : [])
                          }
                        >
                          {chips}
                        </ToggleGroup>
                      )}
                    </FieldSet>
                  );
                })}
              </FieldGroup>
            </TabsContent>
          ))}
        </Tabs>
        <div
          aria-label="已选设定"
          className="flex max-h-24 min-h-7 flex-wrap items-center gap-1.5 overflow-y-auto"
        >
          {Object.entries(values).flatMap(([field, selected]) =>
            selected.map((item) => (
              <Button
                key={field + item}
                size="xs"
                variant="secondary"
                aria-label={"移除" + item}
                onClick={() =>
                  set(
                    field,
                    selected.filter((v) => v !== item),
                  )
                }
              >
                {item}
                <X data-icon="inline-end" />
              </Button>
            )),
          )}
        </div>
        <DialogFooter className="flex-row items-center">
          <Button
            variant="ghost"
            className="mr-auto"
            disabled={!Object.keys(values).length}
            onClick={() => setValues({})}
          >
            全部重置
          </Button>
          <DialogClose asChild>
            <Button variant="outline">取消</Button>
          </DialogClose>
          <Button disabled={disabled} onClick={() => onApply(values)}>
            应用设定
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const characterActions = [
  [UserRound, "角色设定卡", "casting"],
  [Shirt, "选择角色服化道", "wardrobe"],
  [ImagePlus, "参考图建角色", "reference"],
] as const;
const sceneActions = [
  [ClipboardList, "场景设定板", "profile"],
  [CloudSun, "昼夜天气变体", "weather"],
  [Focus, "无人物空镜", "empty"],
] as const;
type AssetProps = {
  data: Exclude<DramaData, { kind: "board" }>;
  disabled: boolean;
  onAction: (action: AssetAction) => void;
  hasAudio: boolean;
};
export function DramaAssetMenu({
  data,
  disabled,
  hasAudio,
  onAction,
  onView,
}: AssetProps & { onView: (view: string) => void }) {
  const role = data.kind === "character";
  const Icon = role ? UserRound : LayoutPanelTop;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" disabled={disabled}>
          <Icon data-icon="inline-start" />
          {role ? "角色设计" : "场景设计"}
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        onPointerDown={(e) => e.stopPropagation()}
      >
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => onAction("description")}>
            <Pencil />
            {role ? "角色描述信息" : "场景描述信息"}
          </DropdownMenuItem>
          {(role ? characterActions : sceneActions).map(
            ([ActionIcon, title, action]) => (
              <DropdownMenuItem key={action} onSelect={() => onAction(action)}>
                <ActionIcon />
                {action === "reference" ? "以此图建角色" : title}
              </DropdownMenuItem>
            ),
          )}
          {data.kind === "character" && (
            <>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <LayoutPanelTop />
                  角色板视图
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent
                  data-canvas-shortcuts-ignore
                  data-canvas-no-zoom
                >
                  <ViewOptions view={data.view} onChange={onView} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem onSelect={() => onAction("audio")}>
                <Mic />
                {hasAudio ? "替换角色音频" : "添加角色音频"}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function ViewOptions({
  view,
  onChange,
}: {
  view: string;
  onChange: (view: string) => void;
}) {
  return (
    <DropdownMenuRadioGroup
      value={view || "无"}
      onValueChange={(value) => onChange(value === "无" ? "" : value)}
    >
      {["无", ...characterViews].map((value) => (
        <DropdownMenuRadioItem key={value} value={value}>
          {value}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}
export function DramaPropCard({
  disabled,
  onPick,
  onReference,
  onPrompt,
}: {
  disabled: boolean;
  onPick: (upload: boolean) => void;
  onReference: () => void;
  onPrompt: () => void;
}) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-1 rounded-[inherit] bg-card text-card-foreground">
      <Button
        variant="secondary"
        size="sm"
        className="w-40"
        disabled={disabled}
        onClick={() => onPick(true)}
      >
        <Upload />
        上传
      </Button>
      <Button
        variant="secondary"
        size="sm"
        className="w-40"
        disabled={disabled}
        onClick={() => onPick(false)}
      >
        <Library />
        素材库
      </Button>
      <Typeset className="mt-3 text-xs text-muted-foreground">
        你还可以试试：
      </Typeset>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={onPrompt}>
        <Type />
        文生图
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={onReference}
      >
        <ImagePlus />
        图生图
      </Button>
      <Button variant="ghost" size="sm" disabled title="请先上传或生成图片">
        <Pencil />
        局部重绘
      </Button>
    </div>
  );
}
export function DramaAssetCard({
  title,
  data,
  disabled,
  onAction,
  hasAudio,
}: AssetProps & { title?: string }) {
  const role = data.kind === "character";
  const description = (
    <div className="flex shrink-0 items-center gap-2 text-xs">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <Typeset as="span" variant="label" className="truncate">
            {data.variant || title || assetVariant(data)}
          </Typeset>
          <Badge variant="secondary">待补充</Badge>
        </div>
        <Typeset className="mt-1 truncate text-muted-foreground">
          出现集数：
          {data.episodes?.length
            ? "第 " + episodeLabels(data.episodes) + " 集"
            : "暂无"}
        </Typeset>
      </div>
      <Button
        disabled={disabled}
        variant="ghost"
        size="icon-xs"
        className={role ? "self-start" : "ml-auto"}
        aria-label={role ? "编辑角色描述信息" : "编辑场景描述信息"}
        onClick={() => onAction("description")}
      >
        {role ? <Pencil /> : <MoreHorizontal />}
      </Button>
    </div>
  );
  return (
    <div
      className="flex size-full flex-col gap-2 overflow-auto rounded-[inherit] bg-card p-4 text-card-foreground"
      data-canvas-wheel-scroll
    >
      {role && description}
      <div className="flex min-h-fit flex-1 flex-col items-center justify-center gap-1.5 rounded-lg bg-muted/50 p-2">
        <div className="flex flex-wrap items-center justify-center gap-1">
          <Button
            className="min-w-24"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => onAction("upload")}
          >
            <Upload data-icon="inline-start" />
            上传
          </Button>
          <Button
            className="min-w-24"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => onAction("library")}
          >
            <Library data-icon="inline-start" />
            素材库
          </Button>
        </div>
        <div className="grid gap-0.5">
          <Typeset className="text-xs text-muted-foreground">
            你还可以试试：
          </Typeset>
          {(role ? characterActions : sceneActions).map(
            ([Icon, title, action]) => (
              <Button
                key={action}
                variant="ghost"
                size="sm"
                disabled={disabled}
                className="justify-start"
                onClick={() => onAction(action)}
              >
                <Icon data-icon="inline-start" />
                {title}
                {data.kind === "character" &&
                  (action === "casting" || action === "wardrobe") &&
                  Object.keys(data[action]).length > 0 && (
                    <Badge className="ml-auto" variant="secondary">
                      {Object.values(data[action]).flat().length}
                    </Badge>
                  )}
              </Button>
            ),
          )}
        </div>
      </div>
      {role ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={disabled}
          onClick={() => onAction("audio")}
        >
          <Mic data-icon="inline-start" />
          {hasAudio ? "替换角色音频" : "添加角色音频"}
        </Button>
      ) : (
        description
      )}
    </div>
  );
}

export function CharacterControls({
  parsed = false,
  data,
  disabled,
  onOpen,
  onChange,
}: {
  data: CharacterData;
  disabled: boolean;
  parsed?: boolean;
  onOpen: (kind: CharacterPanel) => void;
  onChange: (
    patch: Partial<Pick<CharacterData, "casting" | "wardrobe" | "view">>,
  ) => void;
}) {
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-2 pt-2"
      data-canvas-shortcuts-ignore
    >
      {(["casting", "wardrobe"] as const).map((key) => {
        const Icon = key === "casting" ? UserRound : Shirt;
        const title = key === "casting" ? "角色设定卡" : "角色服化道";
        const count = Object.values(data[key]).flat().length;
        return (
          <ButtonGroup key={key} className="flex-auto">
            <Button
              variant="secondary"
              className="flex-1"
              disabled={disabled}
              size="sm"
              onClick={() => onOpen(key)}
              aria-label={count ? title + "，已选 " + count + " 项" : title}
            >
              <Icon data-icon="inline-start" />
              {title}
              {count > 0 && <Badge variant="outline">{count}</Badge>}
            </Button>
            {count > 0 && (
              <Button
                size="icon-sm"
                variant="secondary"
                disabled={disabled}
                aria-label={"清除「" + title + "」的全部设置"}
                onClick={() => onChange({ [key]: {} })}
              >
                <X />
              </Button>
            )}
          </ButtonGroup>
        );
      })}
      {!parsed && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-label={"角色板视图 " + (data.view || "无")}
            >
              <LayoutPanelTop data-icon="inline-start" />
              {data.view || "角色板视图"}
              <ChevronDown data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent data-canvas-shortcuts-ignore>
            <ViewOptions
              view={data.view}
              onChange={(view) => onChange({ view })}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
