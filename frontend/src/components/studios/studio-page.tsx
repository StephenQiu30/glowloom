"use client";

import { Typeset } from "@/components/ui/typeset";
import { PageBar } from "@/components/layout/page-toolbar";
import { useId, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import Link from "next/link";
import { cn } from "cn";
import {
  ArrowUpRight,
  Paintbrush,
  Plus,
  ShoppingBag,
  UserRound,
  X,
} from "lucide-react";
import { PageLayout } from "@/components/layout/page-layout";
import { Button } from "@/components/ui/button";
import { AssetCardButton } from "@/components/assets/asset-card-parts";
import type { ComposerSession } from "@/components/generation/composer-session";
import { InputGroupText } from "@/components/ui/input-group";
import { Toolbar, ToolbarGroup } from "@/components/ui/toolbar";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { StudioComposerCard, StudioEntry } from "./studio-entry";
import { MarketingShowcase, MarketingTools } from "./marketing-showcase";
import studioStyles from "./marketing.module.css";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { StudioPrompt } from "./studio-prompt";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { ContentState } from "@/components/layout/content-state";
import {
  Select,
  SelectGroup,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";

import {
  Dialog,
  DialogTitle,
  DialogDescription,
  DialogContent,
} from "@/components/ui/dialog";

import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import { useLoginDialog } from "@/components/layout/basic-layout";
import type { SelectedSubjectMedia } from "@/components/subjects/unified-contracts";

const ProductAd = dynamic(() =>
  import("./product-ad").then((m) => m.ProductAd),
);
const SourcePicker = dynamic(() =>
  import("@/components/subjects/unified-source-picker").then(
    (module) => module.UnifiedSubjectSourcePicker,
  ),
);
const allStyles = "全部";
const motionStyles = [
  { title: "产品定格", image: "cobalt-headphones", category: "产品展示" },
  { title: "幻境光效", image: "moonlight-whale", category: "视觉特效" },
  { title: "山野漫游", image: "alpine-road", category: "氛围场景" },
];
const motionCategories = [
  allStyles,
  ...motionStyles.map((item) => item.category),
];
const marketingCategories = [
  allStyles,
  "社媒营销",
  "商品展示",
  "创意广告",
  "营销海报",
];
const marketingTemplates = [
  { title: "耳机产品展示", image: "cobalt-headphones", category: "商品展示" },
  { title: "香氛广告", image: "amber-perfume", category: "创意广告" },
  { title: "柑橘静物", image: "citrus-still-life", category: "社媒营销" },
];
const referenceTile =
  "h-auto min-h-24 w-full min-w-0 flex-col gap-2 rounded-2xl bg-foreground/6 px-2 hover:bg-foreground/10 data-selected:bg-primary/15 dark:hover:bg-foreground/10 @2xl:min-h-0";
const marketingSources = [
  { label: "商品", icon: ShoppingBag },
  { label: "角色", icon: UserRound },
] as const;
function Parameter({
  label,
  value,
  values,
  onChange,
}: {
  label: string;
  value: string;
  values: string[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="w-auto">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {values.map((value) => (
            <SelectItem key={value} value={value}>
              {value}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

export function StudioPage({ kind }: { kind: "motion" | "marketing" }) {
  const session = useOptionalSession();
  const space = useSpace();
  const login = useLoginDialog();
  // Reset private selections when account or space changes.
  return (
    <StudioWorkspace
      key={`${session?.actor.id ?? "guest"}:${space.selected?.id ?? "none"}`}
      kind={kind}
      actorID={session?.actor.id}
      scopeID={space.selected?.id}
      onLogin={login}
    />
  );
}
function StudioWorkspace({
  kind,
  actorID,
  scopeID,
  onLogin,
}: {
  kind: "motion" | "marketing";
  actorID?: string;
  scopeID?: string;
  onLogin: () => void;
}) {
  const marketing = kind === "marketing";
  const promptID = useId();
  const styleTrigger = useRef<HTMLButtonElement>(null);
  const editor = useRef<ComposerSession>(null);
  const [style, setStyle] = useState("");
  const [preview, setPreview] = useState<
    (typeof marketingTemplates)[number] | null
  >(null);
  const [styleOpen, setStyleOpen] = useState(false);
  const [productOpen, setProductOpen] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [references, setReferences] = useState<
    Record<string, SelectedSubjectMedia>
  >({});
  const [ratio, setRatio] = useState("16:9");
  const [duration, setDuration] = useState(marketing ? "15s" : "10s");
  const [category, setCategory] = useState(allStyles);
  const [tool, setTool] = useState<string | null>(null);
  const styles = marketing ? marketingTemplates : motionStyles;
  const categories = marketing ? marketingCategories : motionCategories;
  const visibleStyles =
    category === allStyles
      ? styles
      : styles.filter((item) => item.category === category);
  function chooseSource(target: string) {
    if (!actorID) {
      onLogin();
      return;
    }
    if (scopeID) setSource(target);
  }
  return (
    <PageLayout screen={marketing ? "marketing-studio" : "motion-studio"}>
      <TopAtmosphere scrollFade />
      <div className={cn(studioStyles.page, !marketing && studioStyles.motion)}>
        {marketing && <MarketingShowcase />}
        <StudioEntry
          className={studioStyles.entry}
          id={`${promptID}-title`}
          title={marketing ? "聊聊你的营销创意" : "聊聊你的动效创意"}
        >
          <StudioComposerCard
            className={studioStyles.composer}
            media={
              <div className={studioStyles.references}>
                <Button
                  ref={styleTrigger}
                  data-selected={style ? "" : undefined}
                  type="button"
                  variant="ghost"
                  className={referenceTile}
                  onClick={() => setStyleOpen(true)}
                  aria-label={style ? `选择参考风格：${style}` : "选择参考风格"}
                >
                  {marketing || style ? (
                    <>
                      <ReferenceCover
                        image={
                          styles.find((item) => item.title === style)?.image ??
                          "amber-perfume"
                        }
                      />
                      <span className="absolute inset-0 bg-linear-to-t from-black/80 to-transparent" />
                    </>
                  ) : (
                    <Paintbrush aria-hidden="true" />
                  )}
                  <Typeset as="span" className="relative max-w-full truncate">
                    {style || (marketing ? "通用" : "参考风格")}
                  </Typeset>
                </Button>
                {marketing &&
                  marketingSources.map(({ label, icon: Icon }) => {
                    const name = references[label]?.file_name;
                    return (
                      <Button
                        key={label}
                        type="button"
                        variant="ghost"
                        className={referenceTile}
                        data-selected={name ? "" : undefined}
                        onClick={() => chooseSource(label)}
                        aria-label={name ? `更换${label}：${name}` : label}
                      >
                        <Icon aria-hidden="true" />
                        <Typeset
                          as="span"
                          className="max-w-full truncate"
                          title={name}
                        >
                          {name || label}
                        </Typeset>
                      </Button>
                    );
                  })}
              </div>
            }
            footer={
              <>
                <ToolbarGroup
                  appearance="plain"
                  separated
                  className="min-w-0 flex-wrap"
                  aria-label="创作参数"
                >
                  {marketing && (
                    <Typeset
                      as="span"
                      className="px-2 text-xs font-medium text-(--brand-accent)"
                    >
                      视频生成
                    </Typeset>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => chooseSource("参考内容")}
                  >
                    <Plus aria-hidden="true" data-icon="inline-start" />
                    参考内容
                  </Button>
                  <Parameter
                    label="画幅"
                    value={ratio}
                    values={["16:9", "9:16", "1:1"]}
                    onChange={setRatio}
                  />
                  <Parameter
                    label="时长"
                    value={duration}
                    values={["5s", "10s", "15s"]}
                    onChange={setDuration}
                  />
                </ToolbarGroup>
                <Toolbar className="ml-auto shrink-0 gap-3 whitespace-nowrap">
                  {marketing && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        if (!actorID) onLogin();
                        else if (scopeID) setProductOpen(true);
                      }}
                    >
                      商品短片
                    </Button>
                  )}
                  <InputGroupText id={`${promptID}-availability`}>
                    生成暂未开放
                  </InputGroupText>
                </Toolbar>
                {Object.entries(references).length > 0 && (
                  <Toolbar
                    className="basis-full flex-wrap"
                    role="group"
                    aria-label="已选参考内容"
                  >
                    {Object.entries(references).map(([target, media]) => (
                      <Button
                        key={target}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="max-w-full"
                        onClick={() =>
                          setReferences((current) =>
                            Object.fromEntries(
                              Object.entries(current).filter(
                                ([key]) => key !== target,
                              ),
                            ),
                          )
                        }
                        aria-label={`移除${target} ${media.file_name}`}
                      >
                        <Typeset
                          as="span"
                          className="max-w-48 min-w-0 truncate"
                          title={media.file_name}
                        >
                          {target} · {media.file_name}
                        </Typeset>
                        <X aria-hidden="true" data-icon="inline-end" />
                      </Button>
                    ))}
                  </Toolbar>
                )}
              </>
            }
          >
            <StudioPrompt
              onEditorChange={(session) => {
                editor.current = session;
              }}
              label="提示词"
              placeholder={
                marketing ? "描述想创作的营销视频" : "描述你想制作的动效"
              }
            />
            <Button
              type="button"
              disabled
              aria-label="生成"
              aria-describedby={`${promptID}-availability`}
              className={studioStyles.generate}
            >
              生成
            </Button>
          </StudioComposerCard>
        </StudioEntry>
        {marketing && productOpen && actorID && scopeID && (
          <ProductAd
            actor={actorID}
            scope={scopeID}
            close={() => setProductOpen(false)}
          />
        )}
        {marketing && <MarketingTools onSelect={setTool} />}
        <section aria-labelledby={`${promptID}-templates`} className="min-w-0">
          <div className="sr-only">
            <Typeset as="h2" variant="section" id={`${promptID}-templates`}>
              {marketing ? "创作模板" : "参考风格"}
            </Typeset>
          </div>
          <Tabs
            value={category}
            onValueChange={setCategory}
            className="min-w-0"
          >
            <PageBar
              inline
              label="模板分类操作"
              filters={
                <OverflowNavigation label="模板分类">
                  <TabsList
                    variant="line"
                    aria-label={marketing ? "营销模板分类" : "参考风格分类"}
                  >
                    {categories.map((value) => (
                      <TabsTrigger key={value} value={value}>
                        {value}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </OverflowNavigation>
              }
            >
              {!marketing && (
                <Button asChild variant="ghost" size="sm">
                  <Link href="/assets?view=motion">
                    查看资产{" "}
                    <ArrowUpRight aria-hidden="true" data-icon="inline-end" />
                  </Link>
                </Button>
              )}
            </PageBar>
            <TabsContent value={category}>
              {visibleStyles.length ? (
                <div
                  className={
                    marketing ? studioStyles.templates : studioStyles.motionGrid
                  }
                >
                  {visibleStyles.map((item) => (
                    <SpotlightCard
                      key={item.title}
                      className="group/template min-w-0 rounded-(--radius-panel) p-0"
                    >
                      <AssetCardButton
                        type="button"
                        className="group/card overflow-hidden rounded-(--radius-panel) bg-transparent text-start font-normal"
                        onClick={() => setPreview(item)}
                        aria-pressed={style === item.title}
                      >
                        <span
                          data-asset-cover
                          className="relative aspect-video w-full overflow-hidden bg-muted"
                        >
                          <ReferenceCover image={item.image} />
                        </span>
                        <Typeset
                          as="span"
                          className="resource-card-title truncate px-3 py-2.5 group-hover/card:bg-secondary/60 group-aria-pressed/card:bg-primary/15"
                        >
                          {item.title}
                        </Typeset>
                      </AssetCardButton>
                      {!marketing && (
                        <Button
                          type="button"
                          size="sm"
                          aria-label={`使用${item.title}`}
                          className="absolute right-2 bottom-2 transition-opacity group-focus-within/template:opacity-100 group-hover/template:opacity-100 [@media(hover:hover)]:opacity-0"
                          onClick={() => {
                            setStyle(item.title);
                            styleTrigger.current?.scrollIntoView?.({
                              block: "center",
                            });
                            editor.current?.editor.commands.focus(undefined, {
                              scrollIntoView: false,
                            });
                          }}
                        >
                          使用
                        </Button>
                      )}
                    </SpotlightCard>
                  ))}
                </div>
              ) : (
                <ContentState
                  title={`暂无${category}模板`}
                  className="min-h-36"
                />
              )}
            </TabsContent>
          </Tabs>
        </section>
      </div>
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open) setPreview(null);
        }}
      >
        {preview && (
          <DialogContent>
            <DialogTitle>{preview.title}</DialogTitle>
            <DialogDescription>{preview.category}</DialogDescription>
            <div className="relative aspect-video overflow-hidden rounded-xl">
              <ReferenceCover image={preview.image} />
            </div>
            <Button
              onClick={() => {
                setStyle(preview.title);
                setPreview(null);
                styleTrigger.current?.scrollIntoView?.({ block: "center" });
              }}
            >
              应用风格
            </Button>
          </DialogContent>
        )}
      </Dialog>
      <Dialog open={styleOpen} onOpenChange={setStyleOpen}>
        <DialogContent
          className="sm:max-w-3xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            styleTrigger.current?.focus();
          }}
        >
          <DialogTitle>选择参考风格</DialogTitle>
          <DialogDescription>
            选择一个风格，添加到当前创作想法。
          </DialogDescription>
          <div className="grid grid-cols-3 gap-4 max-md:grid-cols-2 max-md:gap-3 @max-[42rem]/product-content:grid-cols-2 @max-[42rem]/product-content:gap-3">
            {styles.map((item) => (
              <Button
                variant="ghost"
                type="button"
                key={item.title}
                className="group/card h-auto min-w-0 flex-col items-stretch justify-start gap-2 rounded-(--radius-panel) p-0 text-start font-normal"
                onClick={() => {
                  setStyle(item.title);
                  setStyleOpen(false);
                }}
              >
                <span className="relative aspect-video w-full overflow-hidden rounded-(--radius-panel) bg-muted">
                  <ReferenceCover image={item.image} />
                </span>
                <Typeset as="span">{item.title}</Typeset>
              </Button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!tool}
        onOpenChange={(open) => {
          if (!open) setTool(null);
        }}
      >
        <DialogContent>
          <DialogTitle>{tool}</DialogTitle>
          <DialogDescription>
            此营销工具暂未开放。你可以先在工作室编辑创作想法。
          </DialogDescription>
        </DialogContent>
      </Dialog>
      {source && actorID && scopeID && (
        <SourcePicker
          actorID={actorID}
          scopeID={scopeID}
          allowedKinds={["image", "video", "audio"]}
          onClose={() => setSource(null)}
          onSelect={(media) => {
            setReferences((current) => ({ ...current, [source]: media }));
            setSource(null);
          }}
        />
      )}
    </PageLayout>
  );
}
