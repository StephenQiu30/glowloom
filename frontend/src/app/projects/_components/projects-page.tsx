"use client";
import { Suspense, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { ProductSearch } from "@/components/layout/product-search";
import { NewCanvasButton } from "@/components/projects/new-canvas-button";
import { useRouter, useSearchParams } from "next/navigation";
import { PageLayout } from "@/components/layout/page-layout";
import { ProjectList } from "@/components/projects/project-list";
export function ProjectsPage() {
  return (
    <Suspense>
      <ProjectsRoute />
    </Suspense>
  );
}
function ProjectsRoute() {
  const params = useSearchParams();
  const state = params.get("state");
  const query = (params.get("q") ?? "").trim();
  const sort =
    params.get("sort") === "metadata" ? "metadata" : "recent_content";
  const filter = state === "archived" || state === "deleted" ? state : "active";
  return (
    <ProjectsContent
      key={`${filter}:${query}`}
      filter={filter}
      query={query}
      sort={sort}
    />
  );
}
function ProjectsContent({
  filter,
  query,
  sort,
}: {
  filter: "active" | "archived" | "deleted";
  query: string;
  sort: "recent_content" | "metadata";
}) {
  const [search, setSearch] = useState(query);
  const router = useRouter();
  function navigate(value: typeof filter, nextQuery = query, nextSort = sort) {
    const params = new URLSearchParams({ state: value });
    if (nextQuery.trim()) params.set("q", nextQuery.trim());
    if (nextSort === "metadata") params.set("sort", nextSort);
    router.push(`/projects?${params}`);
  }
  return (
    <PageLayout screen="projects">
      <PageHeader title="我的画布" className="mb-(--layout-gap)">
        <ProductSearch
          search={{
            value: search,
            onValueChange: setSearch,
            onSearch: (value) => navigate(filter, value),
            label: "搜索画布",
          }}
        />
        <NewCanvasButton>新建画布</NewCanvasButton>
      </PageHeader>
      <ProjectList
        key={`${query}:${filter}:${sort}`}
        query={query}
        view="grid"
        filter={filter}
        onFilterChange={(value) => navigate(value)}
        sort={sort}
        onSortChange={(value) => navigate(filter, query, value)}
      />
    </PageLayout>
  );
}
