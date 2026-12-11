"use client";

import { defaultAssetFilters as defaultFilters } from "@/components/assets/asset-collection";
import { useEffect, useEffectEvent, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageActionToolbar } from "@/components/layout/page-toolbar";
import { ProductInlineSearch } from "@/components/layout/product-inline-search";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ToolbarGroup } from "@/components/ui/toolbar";
import {
  CollectionFilterBar,
  CollectionSortMenu,
} from "@/components/layout/collection-filter-bar";
import { CollectionDateRange } from "@/components/layout/collection-date-range";

import { assetKinds, type AssetKind, type AssetSource } from "./asset-query";
import { AssetFilterMenu } from "./asset-filter-menu";
import { PersonalHistoryList } from "./personal-history-list";
import { AssetCanvasList } from "@/components/assets/asset-canvas-list";
import {
  readAssetLocation,
  writeAssetLocation,
  type AssetLocation,
} from "./asset-location";

const ReferenceAssetsPage = dynamic(
  () => import("./assets-page").then((m) => m.ReferenceAssetsPage),
  {
    loading: () => (
      <ContentState
        state="loading"
        loadingLayout="grid"
        title="正在读取参考素材"
      />
    ),
  },
);
const UnifiedSubjectLibrary = dynamic(
  () =>
    import("@/components/subjects/unified-library").then(
      (m) => m.UnifiedSubjectLibrary,
    ),
  {
    loading: () => (
      <ContentState state="loading" loadingLayout="grid" title="正在读取主体" />
    ),
  },
);
const sources = [
  { id: "history", label: "生成历史" },
  { id: "canvas", label: "画布" },
  { id: "short_drama", label: "短剧工作室" },
  { id: "motion", label: "动效工作室" },
  { id: "marketing", label: "营销工作室" },
  { id: "subjects", label: "主体" },
] as const;

export function AssetWorkspace({
  initialView = "history",
  initialLocation,
}: {
  initialView?: AssetSource | "reference";
  initialLocation?: AssetLocation;
}) {
  const session = useOptionalSession();
  const space = useSpace();
  return (
    <WorkspaceScope
      key={`${session?.actor.id ?? "guest"}:${space.selected?.id ?? "none"}`}
      initialView={initialView}
      initialLocation={initialLocation}
      authenticated={!!session}
    />
  );
}

function WorkspaceScope({
  initialView,
  initialLocation,
  authenticated,
}: {
  initialView: AssetSource | "reference";
  initialLocation?: AssetLocation;
  authenticated: boolean;
}) {
  const session = useOptionalSession();
  const space = useSpace();
  const [view, setView] = useState(initialLocation?.view ?? initialView);
  const [kind, setKind] = useState<AssetKind>(initialLocation?.kind ?? "image");
  const [search, setSearch] = useState(initialLocation?.filters.search ?? "");
  const [filters, setFilters] = useState(
    initialLocation?.filters ?? defaultFilters,
  );
  const [referenceFilter, setReferenceFilter] = useState(
    initialLocation?.reference,
  );
  const login = useLoginDialog();
  const [locked, setLocked] = useState(false);
  const [batch, setBatch] = useState(false);
  const [collection, setCollection] = useState<"current" | "legacy">(
    initialLocation?.collection ?? "current",
  );
  const restoreLocation = useEffectEvent(() => {
    const restored = readAssetLocation(
      new URLSearchParams(window.location.search),
    );
    setBatch(false);
    setView(restored.view);
    setKind(restored.kind);
    setCollection(restored.collection);
    setSearch(restored.filters.search);
    setFilters(restored.filters);
    setReferenceFilter(restored.reference);
  });
  useEffect(() => {
    const restore = () => restoreLocation();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  useEffect(() => {
    if (view === "reference") return;
    const url = new URL(window.location.href);
    url.search = writeAssetLocation(
      { view, kind, collection, filters },
      url.searchParams,
    );
    if (url.href !== window.location.href)
      window.history.replaceState(null, "", url);
  }, [view, kind, collection, filters]);
  function changeView(value: AssetSource | "reference") {
    if (locked) return;
    setBatch(false);
    setView(value);
    setKind(value === "motion" ? "video" : "image");
    setCollection("current");
    setSearch("");
    setFilters(defaultFilters);
    setReferenceFilter(undefined);
    const url = new URL(window.location.href);
    url.search = writeAssetLocation(
      {
        view: value,
        kind: value === "motion" ? "video" : "image",
        collection: "current",
        filters: defaultFilters,
      },
      url.searchParams,
    );
    window.history.pushState(null, "", url);
  }
  const pageSearch = useMemo(
    () => ({
      value: search,
      onValueChange: setSearch,
      onSearch: (value: string) => {
        if (!locked && !batch)
          setFilters((current) => ({ ...current, search: value.trim() }));
      },
      label:
        view === "history"
          ? "搜索本人生成历史"
          : view === "short_drama"
            ? "搜索短剧"
            : view === "subjects"
              ? "搜索主体"
              : "搜索画布",
      disabled: !authenticated || locked || batch,
    }),
    [search, view, authenticated, locked, batch],
  );
  if (view === "reference")
    return (
      <ReferenceAssetsPage
        key={JSON.stringify(referenceFilter)}
        initialFilter={referenceFilter}
        onBack={() => changeView("history")}
      />
    );
  const clear = () => {
    setSearch("");
    setFilters((current) => ({
      ...current,
      search: "",
      from: "",
      through: "",
      favorite: false,
      processTypes: [],
      resolutions: [],
      ratios: [],
      generationModes: [],
    }));
  };
  return (
    <PageLayout screen="assets" hideSearch className="flex flex-col">
      <PageHeader title="资产和主体" hideTitle />
      <Tabs
        value={view}
        onValueChange={(value) => changeView(value as AssetSource)}
        className="flex-1 gap-(--layout-gap)"
      >
        <HeaderNavigation label="资产分类" active={view}>
          <TabsList variant="line" aria-label="资产来源">
            {sources.map((source) => (
              <TabsTrigger key={source.id} value={source.id} disabled={locked}>
                {source.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </HeaderNavigation>
        {authenticated &&
          !batch &&
          view !== "motion" &&
          view !== "marketing" && (
            <PageActionToolbar
              filters={
                <>
                  <ProductInlineSearch search={pageSearch} />
                  {view !== "subjects" && (
                    <CollectionFilterBar aria-label="资产筛选">
                      {view === "history" && (
                        <ToggleGroup
                          data-density="toolbar"
                          spacing={1}
                          type="single"
                          value={kind}
                          onValueChange={(value) => {
                            if (value) {
                              setKind(value as AssetKind);
                              setFilters((current) => ({
                                ...current,
                                processTypes: [],
                                resolutions: [],
                                ratios: [],
                                generationModes: [],
                              }));
                            }
                          }}
                          aria-label="生成内容类型"
                        >
                          {assetKinds.map((item) => (
                            <ToggleGroupItem
                              key={item.id}
                              value={item.id}
                              disabled={locked}
                            >
                              {item.label}
                            </ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                      )}
                      {view === "canvas" && (
                        <ToggleGroup
                          data-density="toolbar"
                          spacing={1}
                          type="single"
                          value={collection}
                          onValueChange={(value) => {
                            if (value)
                              setCollection(value as "current" | "legacy");
                          }}
                          aria-label="画布类型"
                        >
                          <ToggleGroupItem value="current" disabled={locked}>
                            画布
                          </ToggleGroupItem>
                          <ToggleGroupItem value="legacy" disabled={locked}>
                            历史画布
                          </ToggleGroupItem>
                        </ToggleGroup>
                      )}
                      {view !== "short_drama" && (
                        <Separator
                          orientation="vertical"
                          className="max-md:hidden"
                        />
                      )}
                      <ToolbarGroup
                        appearance="plain"
                        separated
                        aria-label="筛选与排序"
                      >
                        <AssetFilterMenu
                          kind={view === "history" ? kind : undefined}
                          value={filters}
                          disabled={!authenticated || locked}
                          onChange={setFilters}
                        />
                        <CollectionDateRange
                          from={filters.from}
                          through={filters.through}
                          disabled={!authenticated || locked}
                          panelLabel="资产时间范围"
                          onChange={(from, through) =>
                            setFilters((current) => ({
                              ...current,
                              from,
                              through,
                            }))
                          }
                        />
                        <CollectionSortMenu
                          order={filters.order}
                          sort={filters.sort}
                          showSortField={view !== "history"}
                          disabled={!authenticated || locked}
                          label="资产排序"
                          onOrderChange={(order) =>
                            setFilters((current) => ({ ...current, order }))
                          }
                          onSortChange={(sort) =>
                            setFilters((current) => ({ ...current, sort }))
                          }
                        />
                      </ToolbarGroup>
                    </CollectionFilterBar>
                  )}
                </>
              }
            />
          )}
        <TabsContent
          value={view}
          className="data-active:flex data-active:flex-col"
        >
          {!authenticated ? (
            <ContentState
              icon={null}
              className="asset-guest-empty min-h-[clamp(20rem,50dvh,28.75rem)] flex-1"
              title="登录查看你的资产"
              actions={<Button onClick={login}>登录 / 注册</Button>}
            />
          ) : view === "subjects" ? (
            session && space.selected ? (
              <UnifiedSubjectLibrary
                actorID={session.actor.id}
                scopeID={space.selected.id}
                query={filters.search}
                embedded
                pageToolbar
                onLockChange={setLocked}
                onBatchMode={setBatch}
              />
            ) : (
              <ContentState title="请选择空间" />
            )
          ) : view === "motion" || view === "marketing" ? (
            <ContentState
              title="暂无相关资产"
              description={`${view === "motion" ? "动效" : "营销"}生成暂未开放`}
              actions={
                view === "motion" ? (
                  <Button asChild variant="outline">
                    <Link href="/motion-studio">进入动效工作室</Link>
                  </Button>
                ) : undefined
              }
            />
          ) : view === "history" ? (
            <PersonalHistoryList
              key={JSON.stringify([kind, filters])}
              kind={kind}
              filters={filters}
              onClear={clear}
              onLock={setLocked}
              onBatchMode={setBatch}
            />
          ) : (
            <AssetCanvasList
              key={JSON.stringify([view, collection, filters])}
              kind={view}
              collection={view === "short_drama" ? "current" : collection}
              filters={filters}
              onClear={clear}
              onLock={setLocked}
              onBatchMode={setBatch}
              pageToolbar
            />
          )}
        </TabsContent>
      </Tabs>
    </PageLayout>
  );
}
