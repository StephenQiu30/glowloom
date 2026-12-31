"use client";

import { Typeset } from "@/components/ui/typeset";
import Image from "next/image";
import useSWR from "swr";
import { listExploreSkills } from "@/api/agent";
import { ContentState } from "@/components/layout/content-state";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { PageToolbar } from "@/components/layout/page-toolbar";
import { Skeleton } from "@/components/ui/skeleton";
import styles from "./explore.module.css";
import { Button } from "@/components/ui/button";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const outputLabels = {
  image: "图片",
  video: "视频",
  text: "文本",
} as const;

function outputKind(
  skill: API.SkillVersion,
): keyof typeof outputLabels | undefined {
  if (skill.generation_kind === "image" || skill.generation_kind === "video") {
    return skill.generation_kind;
  }
  if (
    skill.delivery_kind === "text" ||
    skill.delivery_kind === "json-string-list"
  ) {
    return "text";
  }
}

function SkillGrid({ skills }: { skills: API.SkillVersion[] }) {
  return (
    <ul className={styles.skills}>
      {skills.map((skill) => {
        const kind = outputKind(skill);
        const preview = skill.preview_image?.startsWith(
          "data:image/webp;base64,",
        )
          ? skill.preview_image
          : undefined;
        return (
          <li key={skill.skill_id}>
            <SpotlightCard className="h-full rounded-2xl p-0">
              <Card className="h-full gap-0 rounded-2xl bg-transparent py-0 ring-0 transition-colors hover:bg-(--surface-2)/60">
                <div
                  className={
                    preview
                      ? "relative flex aspect-3/2 items-end overflow-hidden text-white"
                      : undefined
                  }
                >
                  {preview && (
                    <>
                      <Image
                        src={preview}
                        alt=""
                        fill
                        unoptimized
                        className="object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover/card:scale-110"
                      />
                      <div className="absolute inset-0 bg-linear-to-t from-black/75 via-transparent to-transparent" />
                    </>
                  )}
                  <CardTitle
                    className={
                      preview
                        ? "relative px-4 pb-3 text-sm"
                        : "px-4 pt-4 text-sm"
                    }
                  >
                    <Typeset as="h2" className="wrap-anywhere">
                      {skill.name}
                    </Typeset>
                  </CardTitle>
                </div>
                <CardHeader className="gap-1 pt-2 pb-4">
                  {kind && (
                    <Typeset as="span" variant="caption">
                      {outputLabels[kind]}
                    </Typeset>
                  )}
                  <CardDescription className="text-xs leading-5 wrap-anywhere">
                    {skill.description}
                  </CardDescription>
                </CardHeader>
              </Card>
            </SpotlightCard>
          </li>
        );
      })}
    </ul>
  );
}

export function ExploreSkillCatalog({
  query,
  filter = "all",
  onFilterChange,
}: {
  query?: string;
  filter?: string;
  onFilterChange?: (value: string) => void;
}) {
  const { data, error, mutate } = useSWR("explore-skill-catalog", () =>
    listExploreSkills(),
  );

  if (error && !data) {
    return (
      <ContentState
        state="error"
        title="无法读取技能目录"
        actions={
          <Button variant="secondary" onClick={() => void mutate()}>
            重试
          </Button>
        }
      />
    );
  }
  if (!data)
    return (
      <div role="status" aria-label="正在加载技能">
        {query === undefined && (
          <PageToolbar portal slot="filters">
            <div className="flex h-9 items-center gap-6" aria-hidden="true">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-4 w-10" />
              <Skeleton className="h-4 w-10" />
            </div>
          </PageToolbar>
        )}
        <ul aria-hidden="true" className={styles.skills}>
          {Array.from({ length: 12 }, (_, index) => (
            <li
              key={index}
              className="flex flex-col gap-2 rounded-2xl bg-card p-4"
            >
              <Skeleton className="h-5 w-1/2" />
              <Skeleton className="h-3 w-10" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </li>
          ))}
        </ul>
      </div>
    );
  if (!data.length) return <ContentState title="暂无已发布技能" />;

  if (query !== undefined) {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return <ContentState title="输入关键词开始搜索" />;
    const matches = data.filter((skill) =>
      [skill.name, skill.description, skill.builtin_name].some((value) =>
        value?.toLowerCase().includes(keyword),
      ),
    );
    return matches.length ? (
      <SkillGrid skills={matches} />
    ) : (
      <ContentState title="没有匹配的技能" />
    );
  }

  const kinds = (Object.keys(outputLabels) as (keyof typeof outputLabels)[])
    .map((kind) => ({
      kind,
      skills: data.filter((skill) => outputKind(skill) === kind),
    }))
    .filter(({ skills }) => skills.length > 0);
  return (
    <Tabs
      value={kinds.some(({ kind }) => kind === filter) ? filter : "all"}
      onValueChange={onFilterChange}
      className="min-w-0 gap-(--layout-gap)"
    >
      <PageToolbar portal slot="filters">
        <OverflowNavigation label="技能分类">
          <TabsList variant="line" aria-label="技能分类">
            <TabsTrigger value="all">全部技能</TabsTrigger>
            {kinds.map(({ kind }) => (
              <TabsTrigger key={kind} value={kind}>
                {outputLabels[kind]}
              </TabsTrigger>
            ))}
          </TabsList>
        </OverflowNavigation>
      </PageToolbar>
      <TabsContent value="all">
        <SkillGrid skills={data} />
      </TabsContent>
      {kinds.map(({ kind, skills }) => (
        <TabsContent key={kind} value={kind}>
          <SkillGrid skills={skills} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
