"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useSession } from "@/components/auth/session";
import { getMyAvatar } from "@/api/media";
import { BoundAvatar } from "@/components/account/avatar-editor";
import { PageLayout } from "@/components/layout/page-layout";
import { HeaderNavigation } from "@/components/layout/header-navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { ContentState } from "@/components/layout/content-state";
import { CreditActivity } from "./credit-activity";
import { ProfileActions } from "./profile-actions";
import { SettingsSkeleton } from "./settings-skeleton";
import "./personal-space.css";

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
      <div className="personal-space-layout">
        <aside className="personal-profile" aria-label="个人资料">
          <section aria-label="账号资料" className="grid min-w-0 gap-3">
            <div className="personal-profile-identity">
              <BoundAvatar
                size="profile"
                assetID={actor.avatar_asset_id}
                cacheKey={`me:${actor.id}`}
                load={(signal) => getMyAvatar({ signal })}
                label={actor.display_name}
              />
              <div className="personal-profile-copy">
                <h2>{actor.display_name}</h2>
                <p className="personal-profile-details">{actor.email}</p>
              </div>
            </div>
            {actor.bio && (
              <p className="personal-profile-details whitespace-pre-wrap">
                {actor.bio}
              </p>
            )}
          </section>
          <ProfileActions key={actor.id} actorId={actor.id} />
        </aside>
        <div className="profile-main">
          {content !== "settings" && <CreditActivity key={actor.id} />}
          <Tabs
            value={content}
            onValueChange={setContent}
            className="personal-content"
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
              <ContentState
                icon={null}
                className="personal-works-empty"
                title="从生成历史查看和发布作品"
                actions={
                  <Button asChild>
                    <Link href="/assets?view=history">查看生成历史</Link>
                  </Button>
                }
              />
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
              <div className="max-w-2xl">
                <Settings />
              </div>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </PageLayout>
  );
}
