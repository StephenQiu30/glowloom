"use client";

import { Typeset } from "@/components/ui/typeset";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useSession } from "@/components/auth/session";
import { getMyAvatar } from "@/api/media";
import { BoundAvatar } from "@/components/account/avatar-editor";
import { PageLayout } from "@/components/layout/page-layout";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ChevronRight, Images } from "lucide-react";
import {
  Item,
  ItemContent,
  ItemTitle,
  ItemMedia,
  ItemDescription,
  ItemActions,
} from "@/components/ui/item";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { ContentState } from "@/components/layout/content-state";
import { CreditActivity } from "./credit-activity";
import { ProfileActions } from "./profile-actions";
import { SettingsSkeleton } from "./settings-skeleton";

const FavoriteAssets = dynamic(() =>
  import("@/components/account/favorite-assets").then((m) => m.FavoriteAssets),
);
const ProjectList = dynamic(() =>
  import("@/components/projects/project-list").then((m) => m.ProjectList),
);
const Settings = dynamic(
  () => import("./account-page").then((m) => m.Settings),
  { loading: () => <SettingsSkeleton /> },
);

export function PersonalSpace({
  initialContent = "works",
}: {
  initialContent?: "works" | "favorites" | "canvases" | "settings";
} = {}) {
  const { actor } = useSession();
  const [content, setContent] = useState<string>(initialContent);
  const [filter, setFilter] = useState<"active" | "archived" | "deleted">(
    "active",
  );
  const [sort, setSort] = useState<"recent_content" | "metadata">(
    "recent_content",
  );
  return (
    <PageLayout screen="account">
      <PageHeader title="个人空间" hideTitle />
      <div
        className={
          content === "settings"
            ? "mx-auto w-full max-w-3xl"
            : "grid items-start gap-(--layout-gap) @min-[800px]/product-content:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]"
        }
      >
        {content !== "settings" && (
          <aside className="grid min-w-0 gap-3" aria-label="个人资料">
            <section aria-label="账号资料" className="grid min-w-0 gap-3">
              <div className="flex min-w-0 items-center gap-4">
                <BoundAvatar
                  size="profile"
                  assetID={actor.avatar_asset_id}
                  cacheKey={`me:${actor.id}`}
                  load={(signal) => getMyAvatar({ signal })}
                  label={actor.display_name}
                />
                <div className="grid min-w-0 gap-1 wrap-anywhere">
                  <Typeset as="h2" className="text-base font-medium">
                    {actor.display_name}
                  </Typeset>
                  <Typeset variant="muted">{actor.email}</Typeset>
                </div>
              </div>
              {actor.bio && (
                <Typeset
                  variant="muted"
                  className="wrap-anywhere whitespace-pre-wrap"
                >
                  {actor.bio}
                </Typeset>
              )}
            </section>
            <ProfileActions key={actor.id} actorId={actor.id} />
          </aside>
        )}
        <div className="grid min-w-0 gap-(--layout-gap)">
          {content !== "settings" && <CreditActivity key={actor.id} />}
          <Tabs
            value={content}
            onValueChange={setContent}
            className="gap-(--layout-gap)"
          >
            <HeaderNavigation label="个人空间视图" active={content}>
              <TabsList variant="line" aria-label="个人内容">
                <TabsTrigger value="works">作品</TabsTrigger>
                <TabsTrigger value="favorites">收藏</TabsTrigger>
                <TabsTrigger value="canvases">画布</TabsTrigger>
                <TabsTrigger value="settings">账号设置</TabsTrigger>
              </TabsList>
            </HeaderNavigation>
            <TabsContent value="works">
              <Item asChild variant="muted">
                <Link href="/assets?view=history" aria-label="查看生成历史">
                  <ItemMedia variant="icon">
                    <Images aria-hidden="true" />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>查看生成历史</ItemTitle>
                    <ItemDescription>查看和发布已生成的作品</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 text-muted-foreground"
                    />
                  </ItemActions>
                </Link>
              </Item>
            </TabsContent>
            <TabsContent value="favorites">
              <Suspense
                fallback={
                  <ContentState
                    state="loading"
                    loadingLayout="grid"
                    title="正在读取收藏"
                  />
                }
              >
                <FavoriteAssets key={actor.id} />
              </Suspense>
            </TabsContent>
            <TabsContent value="canvases">
              <Suspense
                fallback={
                  <ContentState
                    state="loading"
                    loadingLayout="grid"
                    title="正在读取画布"
                  />
                }
              >
                <ProjectList
                  key={`${filter}/${sort}`}
                  query=""
                  view="grid"
                  filter={filter}
                  onFilterChange={setFilter}
                  sort={sort}
                  onSortChange={setSort}
                />
              </Suspense>
            </TabsContent>
            <TabsContent value="settings">
              <Settings inline />
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </PageLayout>
  );
}
