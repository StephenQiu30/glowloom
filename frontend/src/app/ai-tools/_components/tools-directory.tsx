"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRef, useState } from "react";
import { useOptionalSession } from "@/components/auth/session";
import { toast } from "@/components/feedback/notification";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { PageLayout } from "@/components/layout/page-layout";
import { TopAtmosphere } from "@/components/layout/top-atmosphere";
import { AssetCreateProject } from "@/components/projects/asset-create-project";
import { useSpace } from "@/components/spaces/space-context";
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

import { categories, featuredToolIds, type Tool } from "./catalog";
import { ToolCover } from "./tool-cover";

const ToolImportDialog = dynamic(() =>
  import("./tool-import-dialog").then((module) => module.ToolImportDialog),
);

const toolsById = new Map(
  categories.flatMap(({ tools }) =>
    tools.map((tool) => [tool.id, tool] as const),
  ),
);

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
  const session = useOptionalSession();
  const login = useLoginDialog();
  const { selected, pending } = useSpace();
  const [active, setActive] = useState("全部");
  const [opened, setOpened] = useState<Tool | null>(null);
  const [locked, setLocked] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const focusOpener = () => opener.current?.focus();

  function launch(tool: Tool, trigger: HTMLButtonElement) {
    if ("template" in tool) {
      if (!session) {
        login();
        return;
      }
      if (pending || !selected?.writable) {
        toast.error("请选择可写的创作空间", { id: "tool-workspace" });
        return;
      }
    }
    opener.current = trigger;
    setOpened(tool);
  }

  return (
    <PageLayout screen="ai-tools" fullBleed>
      <div className="tool-directory">
        <TopAtmosphere scrollFade />
        <div className="tool-directory-content">
          <h1 className="tool-directory-heading">创作所需 一应俱全</h1>
          <Tabs value={active} onValueChange={setActive} className="gap-0">
            <div className="tool-directory-navigation">
              <div className="tool-directory-navigation-viewport">
                <TabsList aria-label="分类" className="tool-directory-tabs">
                  {tabs.map((name) => (
                    <TabsTrigger
                      key={name}
                      value={name}
                      className="tool-directory-tab"
                    >
                      {name}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>
            </div>
            {tabs.map((tab) => (
              <TabsContent
                key={tab}
                value={tab}
                className="tool-directory-panel"
              >
                {(tab === "全部"
                  ? allSections
                  : tab === "精选"
                    ? [featured]
                    : categories.filter(({ name }) => tab === name)
                ).map(({ name, tools }) => (
                  <section
                    key={name}
                    aria-label={name}
                    className="tool-directory-section"
                  >
                    <h2 className="tool-directory-section-title">{name}</h2>
                    <ul className="tool-directory-grid">
                      {tools.map((tool) => {
                        const titleID = `ai-tool-${tool.id}`;
                        const descID = `${titleID}-description`;
                        const card = (
                          <Card className="tool-directory-card ring-0">
                            <CardContent className="tool-directory-cover">
                              <div
                                data-tools-cover="true"
                                className="tool-directory-cover-inner"
                              >
                                <ToolCover toolId={tool.id} />
                              </div>
                              <div
                                className="tool-directory-cover-actions"
                                aria-hidden="true"
                              >
                                <span className="tool-directory-use-pill">
                                  去使用
                                </span>
                              </div>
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
                                  <Badge className="tool-directory-new-badge">
                                    {tool.badge}
                                  </Badge>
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
                            {"href" in tool ? (
                              <Link
                                href={tool.href}
                                aria-labelledby={titleID}
                                aria-describedby={descID}
                                className="tool-directory-card-action"
                              >
                                {card}
                              </Link>
                            ) : (
                              <Button
                                variant="ghost"
                                type="button"
                                aria-haspopup="dialog"
                                aria-labelledby={titleID}
                                aria-describedby={descID}
                                disabled={locked}
                                onClick={(event) =>
                                  launch(tool, event.currentTarget)
                                }
                                className="tool-directory-card-action h-auto w-full justify-start rounded-2xl p-0 text-left font-normal whitespace-normal hover:bg-transparent dark:hover:bg-transparent"
                              >
                                {card}
                              </Button>
                            )}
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
      </div>
      {opened && "media" in opened && (
        <ToolImportDialog
          key={`${opened.id}/${session?.actor.id ?? "guest"}/${selected?.id ?? "none"}`}
          tool={opened}
          onClose={() => setOpened(null)}
          onCloseAutoFocus={focusOpener}
        />
      )}
      {opened && "template" in opened && (
        <AssetCreateProject
          kind="canvas"
          template={{ key: opened.template, name: opened.name }}
          onClose={() => setOpened(null)}
          onLock={setLocked}
        />
      )}
    </PageLayout>
  );
}
