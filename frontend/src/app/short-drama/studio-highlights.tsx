import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import SpotlightCard from "@/components/ui/react-bits/SpotlightCard";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import { Button } from "@/components/ui/button";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import { ToolCover } from "@/app/ai-tools/_components/tool-cover";
import { toolsById } from "@/app/ai-tools/_components/catalog";
import { useToolLauncher } from "@/app/ai-tools/_components/use-tool-launcher";
import type { StudioMode } from "./studio-input";
import styles from "./studio.module.css";

const tools = [
  {
    title: "剧本创作",
    description: "从创意起草故事和分集",
    cover: "fog-harbor",
    mode: "create",
  },
  {
    title: "上传剧本",
    description: "导入已有剧本或粘贴文本",
    cover: "seaside-cinema",
    mode: "upload",
  },
  {
    title: "一键出海/复刻",
    description: "翻译原片或转绘视频",
    cover: "mountain-kite",
    mode: "redraw",
  },
] as const;

export function StudioHighlights({
  onMode,
  onCanvas,
  canvasDisabled,
}: {
  onMode: (mode: StudioMode) => void;
  onCanvas: () => void;
  canvasDisabled: boolean;
}) {
  const { launch, locked, dialog } = useToolLauncher();
  const featuredTools = [
    "3d-director",
    "video-partial-reshoot",
    "super-resolution",
  ].flatMap((id) => {
    const tool = toolsById.get(id);
    return tool && !("href" in tool) ? [tool] : [];
  });
  return (
    <section
      aria-labelledby="short-drama-highlights"
      className={styles.highlights}
    >
      <Typeset as="h2" id="short-drama-highlights" className="sr-only">
        亮点功能
      </Typeset>
      <SpotlightCard className="rounded-xl p-0 [--spotlight-card-surface:transparent]">
        <Button asChild variant="ghost" className={styles.spotlight}>
          <Link href="#short-drama-featured">
            <ReferenceCover image="moonlit-opera" loading="eager" />
            <span className={styles.spotlightCaption}>
              <Typeset as="strong">短剧作品与选题</Typeset>
              <span>
                浏览剧本和创作参考 <ArrowUpRight className="inline size-4" />
              </span>
            </span>
          </Link>
        </Button>
      </SpotlightCard>
      <OverflowNavigation label="亮点功能" overlay>
        <div className={styles.highlightGrid}>
          {featuredTools.map((tool) => (
            <SpotlightCard
              key={tool.id}
              className="rounded-xl p-0 [--spotlight-card-surface:color-mix(in_oklab,var(--muted)_50%,transparent)]"
            >
              <Button
                disabled={locked || canvasDisabled}
                variant="ghost"
                aria-haspopup="dialog"
                className={styles.highlight}
                onClick={(event) => launch(tool, event.currentTarget)}
              >
                <span className={styles.highlightCover}>
                  <ToolCover tool={tool} />
                </span>
                <span className={styles.highlightText}>
                  <Typeset as="span">{tool.name}</Typeset>
                  <Typeset as="span" variant="caption">
                    {tool.summary}
                  </Typeset>
                </span>
              </Button>
            </SpotlightCard>
          ))}
          {tools.map(({ title, description, cover, mode }) => (
            <SpotlightCard
              key={mode}
              className="rounded-xl p-0 [--spotlight-card-surface:color-mix(in_oklab,var(--muted)_50%,transparent)]"
            >
              <Button
                type="button"
                variant="ghost"
                className={styles.highlight}
                onClick={() => onMode(mode)}
              >
                <HighlightContent {...{ title, description, cover }} />
              </Button>
            </SpotlightCard>
          ))}
          <SpotlightCard className="rounded-xl p-0 [--spotlight-card-surface:color-mix(in_oklab,var(--muted)_50%,transparent)]">
            <Button
              type="button"
              variant="ghost"
              className={styles.highlight}
              disabled={canvasDisabled}
              onClick={onCanvas}
            >
              <HighlightContent
                title="打开短剧画布"
                description="在画布中组织镜头和素材"
                cover="alpine-road"
              />
            </Button>
          </SpotlightCard>
          <SpotlightCard className="rounded-xl p-0 [--spotlight-card-surface:color-mix(in_oklab,var(--muted)_50%,transparent)]">
            <Button
              variant="ghost"
              className={styles.highlight}
              onClick={() => onMode("commerce")}
            >
              <HighlightContent
                title="电商短剧"
                description="整理商品、角色和营销创意"
                cover="amber-perfume"
              />
            </Button>
          </SpotlightCard>
          <SpotlightCard className="rounded-xl p-0 [--spotlight-card-surface:color-mix(in_oklab,var(--muted)_50%,transparent)]">
            <Button asChild variant="ghost" className={styles.highlight}>
              <Link href="/explore?category=work.drama">
                <HighlightContent
                  title="探索短剧"
                  description="前往短剧作品分类"
                  cover="citrus-still-life"
                />
              </Link>
            </Button>
          </SpotlightCard>
        </div>
      </OverflowNavigation>
      {dialog}
    </section>
  );
}

function HighlightContent({
  title,
  description,
  cover,
}: {
  title: string;
  description: string;
  cover: string;
}) {
  return (
    <>
      <span className={styles.highlightCover}>
        <ReferenceCover image={cover} />
      </span>
      <span className={styles.highlightText}>
        <span>
          {title}{" "}
          <ArrowUpRight
            aria-hidden="true"
            className="inline size-3 text-muted-foreground"
          />
        </span>
        <Typeset as="span" variant="caption" className="line-clamp-2">
          {description}
        </Typeset>
      </span>
    </>
  );
}
