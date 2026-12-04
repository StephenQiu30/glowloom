"use client";

import Image from "next/image";
import useSWR from "swr";
import { listExploreSkills } from "@/api/agent";
import { ContentState } from "@/components/layout/content-state";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import styles from "./explore.module.css";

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
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] gap-3">
      {skills.map((skill) => {
        const kind = outputKind(skill);
        const preview = skill.preview_image?.startsWith(
          "data:image/webp;base64,",
        )
          ? skill.preview_image
          : undefined;
        return (
          <li key={skill.skill_id} className="min-w-0">
            <Card className="h-full overflow-hidden">
              {preview && (
                <div className="relative aspect-video">
                  <Image
                    src={preview}
                    alt=""
                    fill
                    unoptimized
                    className="object-cover"
                  />
                </div>
              )}
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="min-w-0 wrap-break-word">
                    <h2>{skill.name}</h2>
                  </CardTitle>
                  {kind && (
                    <Badge variant="secondary">{outputLabels[kind]}</Badge>
                  )}
                </div>
                <CardDescription className="wrap-break-word">
                  {skill.description}
                </CardDescription>
              </CardHeader>
            </Card>
          </li>
        );
      })}
    </ul>
  );
}

export function ExploreSkillCatalog({ query }: { query?: string }) {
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
  if (!data) return <ContentState state="loading" title="正在加载技能" />;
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
    <Tabs defaultValue="all" className="min-w-0 gap-(--layout-gap)">
      <OverflowNavigation label="技能分类">
        <TabsList
          variant="line"
          aria-label="技能分类"
          className={styles.sceneList}
        >
          <TabsTrigger value="all">全部技能</TabsTrigger>
          {kinds.map(({ kind }) => (
            <TabsTrigger key={kind} value={kind}>
              {outputLabels[kind]}
            </TabsTrigger>
          ))}
        </TabsList>
      </OverflowNavigation>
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
