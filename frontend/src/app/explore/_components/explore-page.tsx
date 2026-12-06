"use client";

import { useRouter } from "next/navigation";
import { Fragment, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageToolbar } from "@/components/layout/page-toolbar";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import {
  ExploreReferenceExamples,
  getExploreReferenceExamples,
} from "@/components/inspiration/gallery";
import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";

import { Separator } from "@/components/ui/separator";
import { exploreCategories, featuredCategory } from "./explore-categories";
import styles from "./explore.module.css";
import { ExploreSkillCatalog } from "./skill-catalog";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";

export function ExplorePage({
  initialQuery = "",
  initialCategory,
}: {
  initialQuery?: string;
  initialCategory?: string;
}) {
  const [search, setSearch] = useState(initialQuery);
  const router = useRouter();
  const [skillFilter, setSkillFilter] = useState("all");
  const categoryGroup = useRef<HTMLDivElement>(null);
  const featuredTab = useRef<HTMLButtonElement>(null);
  const [selection, setSelection] = useState(() => {
    const initial = exploreCategories.find(
      (item) => item.id === initialCategory,
    );
    return {
      category: initial?.id ?? featuredCategory.id,
      scene: initial?.scenes[0]?.id ?? "",
    };
  });
  function showSelection(next: typeof selection) {
    const main = categoryGroup.current?.closest("main");
    if (main) main.scrollTop = 0;
    setSelection(next);
  }
  const category =
    exploreCategories.find((item) => item.id === selection.category) ??
    featuredCategory;
  const scene = category.scenes.find((item) => item.id === selection.scene);
  const isFeatured = category.id === featuredCategory.id;
  const sceneLabel = "作品场景";
  const examples = isFeatured
    ? getExploreReferenceExamples()
    : scene
      ? getExploreReferenceExamples(scene.id)
      : [];
  const categoryCover = isFeatured
    ? examples[0]
    : category.scenes
        .map(({ id }) => getExploreReferenceExamples(id)[0])
        .find(Boolean);
  const content =
    category.kind === "skill" ? (
      <ExploreSkillCatalog
        filter={skillFilter}
        onFilterChange={setSkillFilter}
      />
    ) : examples.length ? (
      <ExploreReferenceExamples
        items={examples}
        dense={
          scene?.id.endsWith(".visual") ||
          scene?.id === "advertising.social" ||
          category.id === "work.graphic" ||
          category.id === "work.commerce" ||
          scene?.id === "other.inspiration"
        }
      />
    ) : (
      <ContentState
        title={`${category.kind === "activity" ? "活动" : "作品"}尚未开放`}
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              showSelection({ category: featuredCategory.id, scene: "" });
              featuredTab.current?.focus();
            }}
          >
            浏览精选
          </Button>
        }
      />
    );

  return (
    <PageLayout
      screen="explore"
      search={{
        mode: "explore",
        value: search,
        onValueChange: setSearch,
        onSearch: (value) =>
          router.push(
            `/explore/search?result=${encodeURIComponent(value)}&type=${category.searchType ?? "inspiration"}`,
          ),
        label: "搜索",
        placeholder: "搜索",
      }}
    >
      <PageHeader title="探索" hideTitle />
      <Tabs
        ref={categoryGroup}
        value={category.id}
        onValueChange={(id) => {
          const next = exploreCategories.find((item) => item.id === id);
          if (next && next.id !== category.id)
            showSelection({
              category: next.id,
              scene: next.scenes[0]?.id ?? "",
            });
        }}
      >
        <HeaderNavigation
          label="探索导航"
          active={category.id}
          className={styles.categories}
        >
          <OverflowNavigation label="探索分类" overlay>
            <TabsList
              variant="pill"
              aria-label="探索分类"
              className={styles.categoryList}
            >
              {exploreCategories.map((item) => (
                <Fragment key={item.id}>
                  {item.id === "skill" && (
                    <Separator
                      orientation="vertical"
                      className="mx-(--ui-tab-gap) h-3 data-vertical:self-center"
                    />
                  )}
                  <TabsTrigger
                    value={item.id}
                    ref={
                      item.id === featuredCategory.id ? featuredTab : undefined
                    }
                  >
                    {item.label}
                    {item.id === category.id && categoryCover && (
                      <span className={styles.tabArt} aria-hidden="true">
                        <ReferenceCover image={categoryCover.image} />
                      </span>
                    )}
                  </TabsTrigger>
                </Fragment>
              ))}
            </TabsList>
          </OverflowNavigation>
        </HeaderNavigation>
        <TabsContent value={category.id}>
          {category.scenes.length ? (
            <Tabs
              key={category.id}
              value={selection.scene}
              onValueChange={(value) =>
                showSelection({ category: category.id, scene: value })
              }
              className="min-w-0 gap-(--layout-gap)"
            >
              <PageToolbar portal slot="filters">
                <OverflowNavigation label={sceneLabel}>
                  <TabsList
                    className={styles.filters}
                    variant="pill"
                    aria-label={sceneLabel}
                  >
                    {category.scenes.map((item) => (
                      <TabsTrigger key={item.id} value={item.id}>
                        {item.label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </OverflowNavigation>
              </PageToolbar>
              {category.scenes.map((item) => (
                <TabsContent key={item.id} value={item.id}>
                  {item.id === selection.scene ? content : null}
                </TabsContent>
              ))}
            </Tabs>
          ) : (
            content
          )}
        </TabsContent>
      </Tabs>
    </PageLayout>
  );
}
