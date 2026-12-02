"use client";
import Image from "next/image";
import { ReferenceCover } from "./reference-cover";
import { BrandMark } from "@/components/brand/brand";
import styles from "./explore-gallery.module.css";
import { useId, useRef, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardHeader, CardTitle, CardContent, Card } from "@/components/ui/card";

import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/components/ui/input-group";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import {
  StickyCategoryBar,
  scrollToCategoryStart,
} from "@/components/layout/sticky-category-bar";
import { ContentState } from "@/components/layout/content-state";
import {
  Dialog,
  DialogTitle,
  DialogTrigger,
  DialogContent,
} from "@/components/ui/dialog";

import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";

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

type Preview = {
  image: string;
  title: string;
  previewSrc?: string;
  scene?: string;
};
const dramaPosters: Preview[] = [
  ["fog-harbor", "雾港来信"],
  ["mountain-kite", "纸鸢归山"],
  ["last-bus", "末班来客"],
  ["snow-line", "雪线以南"],
  ["seaside-cinema", "海风放映室"],
  ["moonlit-opera", "月下百戏"],
].map(([image, title]) => ({
  image,
  title,
  previewSrc: `/design/reference/covers/${image}.webp`,
  scene: "短剧海报示例",
}));
const featuredExamples = [...dramaPosters, ...homeWorks];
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
            src={item.previewSrc ?? `/design/reference/${item.image}.png`}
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
  const categoryGroup = useRef<HTMLDivElement>(null);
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
      </div>
      <Tabs
        ref={categoryGroup}
        value={category}
        onValueChange={(next) => {
          scrollToCategoryStart(categoryGroup.current);
          setCategory(next);
        }}
        className="gap-0"
      >
        <StickyCategoryBar>
          <div className="gallery-toolbar">
            <OverflowNavigation label="创作灵感分类">
              <TabsList
                className="gap-1 bg-transparent"
                aria-label="创作灵感分类"
              >
                {homeCategories.map((c) => (
                  <TabsTrigger
                    key={c}
                    value={c}
                    className="rounded-full px-3 data-active:bg-surface-3 data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-surface-3"
                  >
                    {c}
                  </TabsTrigger>
                ))}
              </TabsList>
            </OverflowNavigation>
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
        </StickyCategoryBar>
        <TabsContent value={category}>
          <ReferenceGrid items={matches} />
          {!matches.length && <ContentState title="没有匹配的灵感" />}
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
            <Card data-variant="media" className="w-full">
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
  "drama.short": dramaPosters,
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
  return scene ? (examplesByScene[scene] ?? []) : featuredExamples;
}

export function ExploreReferenceExamples({ items }: { items: Preview[] }) {
  const galleryId = useId();
  return (
    <section aria-label="作品列表">
      <div className={styles.grid}>
        {items.map((item, index) => (
          <InspirationPreview key={item.image} item={item}>
            <Button
              variant="ghost"
              className={styles.entry}
              aria-label={item.title}
              aria-describedby={`${galleryId}-${item.image}`}
            >
              <span className={styles.cover}>
                <ReferenceCover
                  image={item.image}
                  loading={index < 3 ? "eager" : "lazy"}
                />
              </span>
              <span className={styles.details}>
                <span className={styles.title}>{item.title}</span>
                <span
                  className={styles.source}
                  id={`${galleryId}-${item.image}`}
                >
                  <BrandMark />
                  织光 · {item.scene ?? "创作示例"}
                </span>
              </span>
            </Button>
          </InspirationPreview>
        ))}
      </div>
    </section>
  );
}
