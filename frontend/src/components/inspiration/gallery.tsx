"use client";
import Image from "next/image";
import { ReferenceCover } from "./reference-cover";
import { useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { AppCard as Card } from "@/components/shared-ui/card";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/components/ui/input-group";
import { ContentState } from "@/components/layout/content-state";
import { Dialog, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import { TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  AppTabs as Tabs,
  AppTabsList as TabsList,
} from "@/components/shared-ui/tabs";
const homeCategories = [
  "精选",
  "广告营销",
  "影视作品",
  "平面设计",
  "电商",
  "动画动漫",
];
const works = [
  {
    image: "cobalt-headphones",
    title: "声色之间 · 产品概念",
    categories: ["广告营销", "平面设计"],
    scene: "品牌广告",
  },
  {
    image: "moonlight-whale",
    title: "云海鲸歌 · 动画概念",
    categories: ["广告营销", "影视作品", "动画动漫"],
    scene: "品牌广告",
  },
  {
    image: "amber-perfume",
    title: "琥珀香氛 · 暖金时刻",
    categories: ["广告营销", "电商"],
    scene: "品牌广告",
  },
  {
    image: "alpine-road",
    title: "山野公路 · 晨光旅程",
    categories: ["广告营销", "影视作品"],
    scene: "品牌广告",
  },
  {
    image: "cobalt-headphones",
    title: "声色之间 · 耳机广告",
    categories: ["广告营销", "平面设计"],
    scene: "社媒营销",
  },
  {
    image: "moonlight-whale",
    title: "云海鲸歌 · 色彩参考",
    categories: ["广告营销", "影视作品", "动画动漫"],
    scene: "社媒营销",
  },
  {
    image: "amber-perfume",
    title: "琥珀香氛 · 日落篇",
    categories: ["广告营销", "电商"],
    scene: "社媒营销",
  },
  {
    image: "citrus-still-life",
    title: "夏日柑橘 · 静物广告",
    categories: ["广告营销", "影视作品"],
    scene: "社媒营销",
  },
];
const homeWorks = [
  { ...works[0], title: "声色之间的产品灵感" },
  { ...works[2], title: "夏日香氛 · 光的形状" },
  { ...works[1], title: "想象之外，自有故事" },
  { ...works[3], title: "山野公路 · 晨光旅程" },
];

type Preview = { image: string; title: string };
function InspirationPreview({
  item,
  children,
}: {
  item: Preview;
  children: ReactNode;
}) {
  return (
    <Dialog>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent aria-describedby={undefined} className="sm:max-w-3xl">
        <DialogTitle>{item.title}</DialogTitle>

        <div className="relative aspect-video">
          <Image
            src={`/design/reference/${item.image}.png`}
            alt={item.title}
            fill
            unoptimized
            className="object-contain"
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
export function InspirationGallery({ searchQuery }: { searchQuery?: string }) {
  const [category, setCategory] = useState("精选");
  const [localQuery, setQuery] = useState("");
  const query = searchQuery ?? localQuery;
  const matches = homeWorks.filter(
    (w) =>
      (category === "精选" ||
        works.some(
          (item) =>
            item.image === w.image && item.categories.includes(category),
        )) &&
      w.title.includes(query.trim()),
  );
  return (
    <section className="inspiration" aria-labelledby="gallery-title">
      <div className="workspace-section-heading">
        <h2 id="gallery-title">创作精选</h2>
        <span className="text-xs text-muted-foreground">AI 生成示例</span>
      </div>
      <Tabs value={category} onValueChange={setCategory} className="gap-0">
        <div className="gallery-toolbar">
          <div className="gallery-categories">
            <TabsList variant="line" aria-label="创作灵感分类">
              {homeCategories.map((c) => (
                <TabsTrigger key={c} value={c}>
                  {c}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {searchQuery === undefined && (
            <InputGroup className="gallery-search">
              <InputGroupAddon>
                <Search />
              </InputGroupAddon>
              <InputGroupInput
                aria-label="搜索灵感"
                placeholder="搜索灵感"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </InputGroup>
          )}
        </div>
        <TabsContent value={category}>
          <ReferenceGrid items={matches} />
          {!matches.length && (
            <ContentState
              title="没有匹配的灵感"
              description="试试其他分类或关键词。"
            />
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}

function ReferenceGrid({ items }: { items: Preview[] }) {
  return (
    <div className="inspiration-grid">
      {items.map((w) => (
        <InspirationPreview key={w.title} item={w}>
          <Button
            variant="ghost"
            className="work-entry h-auto p-0 whitespace-normal"
          >
            <Card variant="media" className="w-full">
              <CardContent>
                <div className="work-cover">
                  <ReferenceCover image={w.image} />
                </div>
              </CardContent>
              <CardHeader>
                <CardTitle>{w.title}</CardTitle>
              </CardHeader>
            </Card>
          </Button>
        </InspirationPreview>
      ))}
    </div>
  );
}

const examplesByScene: Record<string, Preview[]> = {
  "film.visual": [homeWorks[3]],
  "animation.visual": [homeWorks[2]],
  "advertising.brand": works.filter((item) => item.scene === "品牌广告"),
  "advertising.social": works.filter((item) => item.scene === "社媒营销"),
  "graphic.brand": [homeWorks[0], homeWorks[1]],
  "commerce.hero": [homeWorks[1]],
  "commerce.product": [homeWorks[0], homeWorks[1]],
  "other.inspiration": homeWorks,
};

export function getExploreReferenceExamples(scene?: string) {
  return scene ? (examplesByScene[scene] ?? []) : homeWorks;
}

export function ExploreReferenceExamples({ items }: { items: Preview[] }) {
  return (
    <section className="inspiration explore-gallery" aria-label="AI 生成示例">
      <ReferenceGrid items={items} />
      <p className="source-caption">AI 生成示例</p>
    </section>
  );
}
