"use client";

import { Typeset } from "@/components/ui/typeset";
import { ShineText } from "@/components/motion";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { PageLayout } from "@/components/layout/page-layout";
import {
  StickyCategoryBar,
  scrollToCategoryStart,
} from "@/components/layout/sticky-category-bar";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { useToolLauncher } from "./use-tool-launcher";
import { categories, featuredToolIds, toolsById } from "./catalog";
import { ToolCover } from "./tool-cover";
import "./tools-directory.css";

const featured = {
  name: "精选",
  tools: featuredToolIds.flatMap((id) => {
    const tool = toolsById.get(id);
    return tool ? [tool] : [];
  }),
};

const allSections = [
  featured,
  ...categories
    .map(({ name, tools }) => ({
      name,
      tools: tools.filter(({ id }) => !featuredToolIds.includes(id)),
    }))
    .filter(({ tools }) => tools.length),
];

const tabs = ["全部", ...categories.map(({ name }) => name)];

export function ToolsDirectory() {
  const category = useSearchParams().get("category");
  const active = category && tabs.includes(category) ? category : "全部";
  const categoryGroup = useRef<HTMLDivElement>(null);
  const { launch, locked, dialog } = useToolLauncher();

  useEffect(() => {
    const target = document.getElementById(window.location.hash.slice(1));
    if (
      target &&
      categoryGroup.current?.contains(target) &&
      target.matches(".tool-directory-card-action")
    ) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
  }, [active]);

  function selectCategory(name: string) {
    const url = new URL(window.location.href);
    if (name === "全部") url.searchParams.delete("category");
    else url.searchParams.set("category", name);
    url.hash = "";
    window.history.replaceState(null, "", url);
    scrollToCategoryStart(categoryGroup.current);
  }

  return (
    <PageLayout screen="ai-tools">
      <div className="tool-directory">
        <Typeset as="h1" className="tool-directory-heading">
          <ShineText variant="keyword">创作</ShineText>所需 一应俱全
        </Typeset>
        <Tabs
          ref={categoryGroup}
          value={active}
          onValueChange={selectCategory}
          className="gap-0"
        >
          <StickyCategoryBar className="tool-directory-navigation">
            <OverflowNavigation label="工具分类">
              <TabsList variant="line" aria-label="分类">
                {tabs.map((name) => (
                  <TabsTrigger key={name} value={name}>
                    {name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </OverflowNavigation>
          </StickyCategoryBar>
          {tabs.map((tab) => (
            <TabsContent key={tab} value={tab}>
              {(tab === "全部"
                ? allSections
                : tab === "精选"
                  ? [featured]
                  : categories.filter(({ name }) => tab === name)
              ).map(({ name, tools }, sectionIndex) => (
                <section
                  key={name}
                  aria-label={name}
                  className="tool-directory-section"
                >
                  {tab === "全部" && (
                    <Typeset as="h2" className="tool-directory-section-title">
                      {name}
                    </Typeset>
                  )}
                  <ul className="tool-directory-grid">
                    {tools.map((tool, index) => {
                      const cardID = `ai-tool-${tool.id}`;
                      const titleID = `${cardID}-title`;
                      const descID = `${titleID}-description`;
                      const card = (
                        <Card className="tool-directory-card bg-transparent ring-0">
                          <CardContent className="tool-directory-cover">
                            <div className="tool-directory-cover-inner">
                              <ToolCover
                                tool={tool}
                                eager={sectionIndex === 0 && index === 0}
                              />
                            </div>
                            <span
                              className="tool-directory-use"
                              aria-hidden="true"
                            >
                              去使用
                            </span>
                          </CardContent>
                          <CardHeader className="tool-directory-card-body">
                            <div className="tool-directory-title-row">
                              <CardTitle
                                id={titleID}
                                className="tool-directory-card-title"
                              >
                                {tool.name}
                              </CardTitle>
                              {tool.badge ? (
                                <Badge variant="outline">{tool.badge}</Badge>
                              ) : null}
                            </div>
                            <CardDescription
                              id={descID}
                              className="tool-directory-card-description"
                            >
                              {tool.summary}
                            </CardDescription>
                          </CardHeader>
                        </Card>
                      );

                      return (
                        <li key={tool.id} className="min-w-0">
                          <SpotlightCard className="h-full rounded-2xl p-0">
                            {"href" in tool ? (
                              <Link
                                id={cardID}
                                onNavigate={() => {
                                  const url = new URL(window.location.href);
                                  url.hash = cardID;
                                  window.history.replaceState(null, "", url);
                                }}
                                href={
                                  tool.id === "3d-render-plugin" &&
                                  active !== "全部"
                                    ? {
                                        pathname: tool.href,
                                        query: { category: active },
                                      }
                                    : tool.href
                                }
                                aria-labelledby={titleID}
                                aria-describedby={descID}
                                className="tool-directory-card-action"
                              >
                                {card}
                              </Link>
                            ) : (
                              <Button
                                id={cardID}
                                variant="ghost"
                                type="button"
                                aria-haspopup="dialog"
                                aria-labelledby={titleID}
                                aria-describedby={descID}
                                disabled={locked}
                                onClick={(event) =>
                                  launch(tool, event.currentTarget)
                                }
                                className="tool-directory-card-action"
                              >
                                {card}
                              </Button>
                            )}
                          </SpotlightCard>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </TabsContent>
          ))}
        </Tabs>
      </div>
      <TopAtmosphere scrollFade />
      {dialog}
    </PageLayout>
  );
}
