"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { useRef, useState } from "react";
import {
  ArrowUpRight,
  Clapperboard,
  Upload,
  Sparkles,
  ShoppingCart,
  Copy,
} from "lucide-react";
import { AssetCanvasList } from "@/components/assets/asset-canvas-list";
import { AssetCreateProject } from "@/components/projects/asset-create-project";
import { useOptionalSession } from "@/components/auth/session";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { ReadOnlyTeamState } from "@/components/spaces/read-only-team-state";
import { useSpace } from "@/components/spaces/space-context";
import { StudioEntry } from "@/components/studios/studio-entry";
import { Button } from "@/components/ui/button";
import { TabsContent, TabsTrigger, Tabs, TabsList } from "@/components/ui/tabs";

import { StudioComposer, type StudioPromptHandle } from "./studio-composer";
import { CommerceTemplates } from "./studio-commerce";
import { StudioFeatured } from "./studio-featured";
import recentStyles from "@/components/assets/recent-projects.module.css";
import { ContentState } from "@/components/layout/content-state";
import { StudioHighlights } from "./studio-highlights";
import styles from "./studio.module.css";
import type { StudioInput, StudioMode } from "./studio-input";
import { studioBrief } from "./studio-brief";
import { persistStudioInput } from "./studio-handoff";

const modes = [
  { id: "upload", label: "上传剧本", icon: Upload },
  { id: "create", label: "剧本创作", icon: Sparkles },
  { id: "redraw", label: "一键出海/复刻", icon: Copy },
  { id: "commerce", label: "电商短剧", icon: ShoppingCart },
] as const;

const projectTabs = {
  upload: "script",
  create: "create",
  redraw: "video",
} as const;

const allDramas = "/assets?view=short_drama";

export function ShortDramaStudio() {
  const session = useOptionalSession();
  const { selected } = useSpace();
  return (
    <StudioWorkspace
      key={`${session?.actor.id ?? "guest"}/${selected?.id ?? ""}`}
    />
  );
}

function StudioWorkspace() {
  const session = useOptionalSession();
  const { selected, pending, error, refresh } = useSpace();
  const login = useLoginDialog();
  const [creating, setCreating] = useState<"canvas" | StudioInput | null>(null);
  const [mode, setMode] = useState<string>("create");
  const creativeEditor = useRef<StudioPromptHandle>(null);
  const commerceEditor = useRef<StudioPromptHandle>(null);
  const [locked, setLocked] = useState(false);

  const owner =
    session && selected ? `${session.actor.id}/${selected.id}` : undefined;
  const readOnly = !!session && selected?.kind === "team" && !selected.writable;
  const createDisabled =
    locked || Boolean(session && (pending || !selected?.writable));

  function selectMode(next: StudioMode, prompt?: string) {
    setMode(next);
    requestAnimationFrame(() => {
      document
        .getElementById("short-drama-title")
        ?.scrollIntoView?.({ block: "start" });
      if (prompt)
        (next === "commerce" ? commerceEditor : creativeEditor).current?.append(
          prompt,
        );
    });
  }

  return (
    <div
      className={`${styles.workspace} flex w-full min-w-0 flex-col gap-8 pb-8 md:gap-10`}
    >
      <StudioEntry
        id="short-drama-title"
        title={readOnly ? "团队短剧" : "和短剧 Agent 聊聊创作想法"}
        className={styles.entry}
      >
        {readOnly ? (
          <ReadOnlyTeamState space={selected} view="short_drama" />
        ) : (
          <Tabs
            value={mode}
            onValueChange={setMode}
            className={`@container min-w-0 gap-0 ${styles.creation}`}
          >
            <div
              className={styles.modeBar}
              role="group"
              aria-label="短剧创作操作"
            >
              <TabsList variant="line" aria-label="短剧创作方式">
                {modes.map(({ id, label, icon: Icon }) => (
                  <TabsTrigger key={id} value={id} aria-label={label}>
                    <Icon aria-hidden="true" className="hidden sm:block" />
                    {id === "redraw" ? (
                      <>
                        <Typeset as="span" className="@xl:hidden">
                          出海/复刻
                        </Typeset>
                        <Typeset as="span" className="hidden @xl:inline">
                          {label}
                        </Typeset>
                      </>
                    ) : (
                      label
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={createDisabled}
                onClick={() => (session ? setCreating("canvas") : login())}
              >
                <ArrowUpRight
                  data-icon="inline-start"
                  aria-hidden="true"
                  className="hidden sm:block"
                />
                短剧画布
              </Button>
            </div>
            {modes.map(({ id }) => (
              <TabsContent key={id} value={id} forceMount hidden={mode !== id}>
                <StudioComposer
                  mode={id}
                  promptRef={
                    id === "create"
                      ? creativeEditor
                      : id === "commerce"
                        ? commerceEditor
                        : undefined
                  }
                  disabled={createDisabled}
                  owner={
                    session && selected
                      ? { actorId: session.actor.id, scopeId: selected.id }
                      : undefined
                  }
                  onAuthenticate={login}
                  onStart={(input) => (session ? setCreating(input) : login())}
                />
              </TabsContent>
            ))}
          </Tabs>
        )}
      </StudioEntry>

      {!readOnly && mode !== "commerce" && (
        <StudioHighlights
          onMode={selectMode}
          onCanvas={() => (session ? setCreating("canvas") : login())}
          canvasDisabled={createDisabled}
        />
      )}

      <section
        aria-labelledby="short-drama-projects"
        className={recentStyles.recent}
      >
        <div className={styles.sectionHeading}>
          <Typeset
            as="h2"
            variant="section"
            id="short-drama-projects"
            className="scroll-mt-20"
          >
            {selected?.kind === "team" ? "最近短剧" : "我的短剧"}
          </Typeset>
          <Button asChild variant="ghost" size="sm">
            <Link href={allDramas}>全部</Link>
          </Button>
        </div>
        {session && selected ? (
          <AssetCanvasList
            key={selected.id}
            kind="short_drama"
            recent
            onLock={setLocked}
          />
        ) : session ? (
          <ContentState
            state={pending ? "loading" : error ? "error" : "empty"}
            title={pending ? "正在读取创作空间" : error || "请选择创作空间"}
            actions={
              !pending && (
                <Button onClick={() => void refresh()}>重新读取空间</Button>
              )
            }
          />
        ) : (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted/50 p-3">
            <Clapperboard
              className="size-(--ui-icon-size) text-muted-foreground"
              aria-hidden="true"
            />
            <Typeset variant="muted" className="flex-1">
              登录查看你的短剧
            </Typeset>
            <Button size="sm" variant="outline" onClick={login}>
              登录 / 注册
            </Button>
          </div>
        )}
      </section>
      {mode === "commerce" ? (
        <CommerceTemplates
          disabled={createDisabled}
          onUse={(prompt) => selectMode("commerce", prompt)}
        />
      ) : (
        <StudioFeatured onUse={selectMode} disabled={createDisabled} />
      )}
      {!readOnly && creating && (
        <AssetCreateProject
          kind="short_drama"
          studio={creating === "canvas" ? undefined : studioBrief(creating)}
          onClose={() => setCreating(null)}
          onLock={setLocked}
          destination={
            creating === "canvas" || !owner
              ? undefined
              : async (projectID, _canvasID, draftID) => {
                  await persistStudioInput(owner, projectID, creating);
                  return `/short-drama/${projectID}?tab=${projectTabs[creating.kind]}&brief=${draftID}`;
                }
          }
        />
      )}
    </div>
  );
}
