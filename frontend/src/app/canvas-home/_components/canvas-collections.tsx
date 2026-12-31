"use client";

import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { useState } from "react";
import { toolsById } from "@/app/ai-tools/_components/catalog";
import { ToolCover } from "@/app/ai-tools/_components/tool-cover";
import { useToolLauncher } from "@/app/ai-tools/_components/use-tool-launcher";
import { AssetCanvasList } from "@/components/assets/asset-canvas-list";
import { useOptionalSession } from "@/components/auth/session";
import {
  ExploreReferenceExamples,
  getExploreReferenceExamples,
} from "@/components/inspiration/gallery";
import { useLoginDialog } from "@/components/layout/basic-layout";
import { ContentState } from "@/components/layout/content-state";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { useSpace } from "@/components/spaces/space-context";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import { Button } from "@/components/ui/button";
import recentStyles from "@/components/assets/recent-projects.module.css";
import styles from "./canvas-collections.module.css";

const highlights = [
  "prompt-reverse",
  "3d-director",
  "image-view-control",
  "motion-depth-capture",
  "image-relight",
  "image-panorama",
  "background-removal",
].flatMap((id) => {
  const tool = toolsById.get(id);
  return tool && !("href" in tool) ? [tool] : [];
});

function CanvasHighlights() {
  const { launch, locked, dialog } = useToolLauncher();
  return (
    <section aria-labelledby="canvas-highlights">
      <div className={styles.heading}>
        <Typeset as="h2" id="canvas-highlights">
          亮点功能
        </Typeset>
      </div>
      <OverflowNavigation label="亮点功能" overlay>
        <ul className={styles.highlights}>
          {highlights.map((tool, index) => (
            <li key={tool.id}>
              <SpotlightCard className="h-full rounded-2xl p-0">
                <Button
                  type="button"
                  variant="ghost"
                  className={styles.tool}
                  aria-label={tool.name}
                  aria-describedby={`highlight-${tool.id}`}
                  aria-haspopup="dialog"
                  disabled={locked}
                  onClick={(event) => launch(tool, event.currentTarget)}
                >
                  <span className={styles.cover}>
                    <ToolCover tool={tool} eager={index === 0} />
                  </span>
                  <span className={styles.caption}>
                    <Typeset as="span" className={styles.title}>
                      {tool.name}
                    </Typeset>
                    <span
                      className={styles.summary}
                      id={`highlight-${tool.id}`}
                    >
                      {tool.summary}
                    </span>
                  </span>
                </Button>
              </SpotlightCard>
            </li>
          ))}
        </ul>
      </OverflowNavigation>
      {dialog}
    </section>
  );
}

function RecentCanvasSection() {
  const session = useOptionalSession();
  const { selected, pending, error, refresh } = useSpace();
  const login = useLoginDialog();
  const [locked, setLocked] = useState(false);
  return (
    <section className={recentStyles.recent} aria-labelledby="canvas-recent">
      <div className={styles.heading}>
        <Typeset as="h2" id="canvas-recent">
          最近画布
        </Typeset>
        <Button variant="ghost" size="sm" asChild={!locked} disabled={locked}>
          {locked ? (
            "全部"
          ) : (
            <Link href="/assets?view=canvas" aria-label="查看全部画布">
              全部
            </Link>
          )}
        </Button>
      </div>
      {!session ? (
        <ContentState
          icon={null}
          title="登录后查看最近画布"
          actions={
            <Button variant="secondary" onClick={login}>
              登录
            </Button>
          }
        />
      ) : pending ? (
        <ContentState state="loading" title="正在读取创作空间" />
      ) : !selected ? (
        <ContentState
          state={error ? "error" : "empty"}
          title={error || "请选择创作空间"}
          actions={
            <Button variant="ghost" onClick={() => void refresh()}>
              重新读取空间
            </Button>
          }
        />
      ) : (
        <AssetCanvasList
          key={`${session.actor.id}/${selected.id}`}
          kind="canvas"
          recent
          onLock={setLocked}
        />
      )}
    </section>
  );
}

export function CanvasCollections() {
  return (
    <div className={styles.collections}>
      <CanvasHighlights />
      <RecentCanvasSection />
      <section aria-labelledby="canvas-works">
        <div className={styles.heading}>
          <Typeset as="h2" id="canvas-works">
            画布作品
          </Typeset>
          <Button variant="ghost" size="sm" asChild>
            <Link
              href="/assets?view=history&kind=video"
              title="从视频历史中选择要发布的结果"
            >
              发布短片
            </Link>
          </Button>
        </div>
        <ExploreReferenceExamples
          items={getExploreReferenceExamples("drama.short")}
        />
      </section>
    </div>
  );
}
