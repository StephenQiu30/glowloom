"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageLayout } from "@/components/layout/page-layout";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import { TabsTrigger, TabsContent, Tabs, TabsList } from "@/components/ui/tabs";

import { ExploreSearch } from "@/components/layout/explore-search";
import { ExploreSkillCatalog } from "../_components/skill-catalog";
const types = [
  { id: "inspiration", label: "灵感" },
  { id: "skill", label: "技能" },
  { id: "shortFilm", label: "短片" },
];
export function ExploreSearchResults({
  query,
  type,
}: {
  query: string;
  type: string;
}) {
  const [value, setValue] = useState(query);
  const router = useRouter();
  function navigate(keyword: string, nextType = type) {
    router.push(
      `/explore/search?result=${encodeURIComponent(keyword)}&type=${nextType}`,
    );
  }
  const search = {
    value,
    onValueChange: setValue,
    onSearch: navigate,
    label: "搜索",
    placeholder: "搜索",
    alwaysExpanded: true,
  };
  return (
    <PageLayout screen="explore" search={{ ...search, mode: "hidden" }}>
      <Typeset as="h1" className="sr-only">
        搜索结果
      </Typeset>
      <div className="mb-6 flex items-center gap-3 max-md:gap-2 max-md:[&_form]:w-0 max-md:[&_form]:flex-1">
        <Button asChild variant="ghost" size="icon-lg">
          <Link href="/explore" aria-label="返回探索">
            <ArrowLeft />
          </Link>
        </Button>
        <ExploreSearch search={search} />
      </div>
      <Tabs value={type} onValueChange={(next) => navigate(query, next)}>
        <TabsList variant="line" aria-label="搜索类型">
          {types.map((item) => (
            <TabsTrigger key={item.id} value={item.id}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {types.map((item) => (
          <TabsContent key={item.id} value={item.id}>
            {item.id === "skill" && type === "skill" ? (
              <ExploreSkillCatalog query={query} />
            ) : item.id !== "skill" ? (
              <ContentState
                title={
                  query.trim()
                    ? `${item.label}搜索尚未开放`
                    : "输入关键词开始搜索"
                }
              />
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
    </PageLayout>
  );
}
