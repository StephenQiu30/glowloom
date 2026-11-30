"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { Suspense, useRef, useState } from "react";
import { useSession } from "@/components/auth/session";
import { getMyAvatar } from "@/api/media";
import { BoundAvatar } from "@/components/account/avatar-editor";
import { PageLayout } from "@/components/layout/page-layout";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { TabsContent, TabsTrigger } from "@/components/ui/tabs";
import {
  AppTabs as Tabs,
  AppTabsList as TabsList,
} from "@/components/shared-ui/tabs";
import { Dialog, DialogTitle } from "@/components/ui/dialog";
import { AppDialogContent as DialogContent } from "@/components/shared-ui/dialog";
import { SettingsSkeleton } from "./settings-skeleton";
import { ContentState } from "@/components/layout/content-state";

const Settings = dynamic(() =>
  import("./account-page").then((m) => m.Settings),
);
const FavoriteAssets = dynamic(() =>
  import("@/components/account/favorite-assets").then((m) => m.FavoriteAssets),
);
const ProjectList = dynamic(() =>
  import("@/components/projects/project-list").then((m) => m.ProjectList),
);

export function PersonalSpace() {
  const { actor } = useSession();
  const [settings, setSettings] = useState(false);
  const [settingsView, setSettingsView] = useState("home");
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const profileTrigger = useRef<HTMLButtonElement>(null);
  const [filter, setFilter] = useState<"active" | "archived" | "deleted">(
    "active",
  );
  const [sort, setSort] = useState<"recent_content" | "metadata">(
    "recent_content",
  );
  return (
    <PageLayout screen="account">
      <PageHeader title="个人空间" className="mb-(--layout-gap)">
        <Button
          ref={settingsTrigger}
          variant="ghost"
          onClick={() => {
            setSettingsView("home");
            setSettings(true);
          }}
        >
          账号设置
        </Button>
      </PageHeader>
      <div className="personal-space-layout">
        <aside className="personal-profile" aria-label="个人资料">
          <div className="personal-profile-identity">
            <BoundAvatar
              assetID={actor.avatar_asset_id}
              load={(signal) => getMyAvatar({ signal })}
              label={actor.display_name}
            />
            <div className="personal-profile-copy">
              <h2>{actor.display_name}</h2>
              <p>{actor.email}</p>
              {actor.bio && <p className="whitespace-pre-wrap">{actor.bio}</p>}
            </div>
          </div>
          <Button
            ref={profileTrigger}
            variant="secondary"
            onClick={() => {
              setSettingsView("profile");
              setSettings(true);
            }}
          >
            编辑资料
          </Button>
        </aside>
        <Tabs defaultValue="works" className="personal-content">
          <TabsList variant="line" aria-label="个人内容">
            <TabsTrigger value="works">作品</TabsTrigger>
            <TabsTrigger value="favorites">收藏</TabsTrigger>
            <TabsTrigger value="canvases">画布</TabsTrigger>
          </TabsList>
          <TabsContent value="works">
            <ContentState
              icon={null}
              className="personal-works-empty"
              title="作品发布暂未开放"
              actions={
                <Button asChild>
                  <Link href="/">开始创作</Link>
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
        </Tabs>
      </div>
      <Dialog open={settings} onOpenChange={setSettings}>
        <DialogContent
          aria-describedby={undefined}
          className="account-settings-dialog sm:max-w-[480px]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (settingsView === "profile"
              ? profileTrigger
              : settingsTrigger
            ).current?.focus();
          }}
        >
          <Suspense
            fallback={
              <div className="flex flex-col gap-5">
                <DialogTitle className="flex h-8 items-center">
                  账号设置
                </DialogTitle>
                <SettingsSkeleton />
              </div>
            }
          >
            <Settings
              embedded
              key={actor.id}
              initialView={settingsView}
              onClose={() => setSettings(false)}
            />
          </Suspense>
        </DialogContent>
      </Dialog>
    </PageLayout>
  );
}
