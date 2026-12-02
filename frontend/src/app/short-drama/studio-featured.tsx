import Link from "next/link";
import { useRef, useState } from "react";
import { ArrowUpRight, BookOpen } from "lucide-react";
import {
  ExploreReferenceExamples,
  getExploreReferenceExamples,
} from "@/components/inspiration/gallery";
import { ReferenceCover } from "@/components/inspiration/reference-cover";
import { OverflowNavigation } from "@/components/layout/overflow-navigation";
import {
  StickyCategoryBar,
  scrollToCategoryStart,
} from "@/components/layout/sticky-category-bar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  studioCategories,
  studioExercises,
  studioTopics,
  topicPrompt,
  type StudioCategory,
  type StudioTopic,
} from "./studio-catalog";
import { StudioSubjects } from "./studio-subjects";
import styles from "./studio.module.css";

const scenes: Record<StudioCategory, string> = {
  仿真人剧: "drama.short",
  漫剧: "animation.visual",
  出海短剧: "film.visual",
  电商短剧: "commerce.product",
  科普宣传短剧: "drama.short",
  创作课堂: "film.visual",
};

export function StudioFeatured({
  onUse,
  disabled,
}: {
  onUse: (mode: "create" | "commerce", prompt: string) => void;
  disabled: boolean;
}) {
  const [category, setCategory] = useState<StudioCategory>("仿真人剧");
  const [topic, setTopic] = useState<StudioTopic>();
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const adopting = useRef(false);
  const topics = studioTopics.filter((item) => item.category === category);
  return (
    <section aria-labelledby="short-drama-featured" className="min-w-0">
      <div className={styles.sectionHeading}>
        <h2 id="short-drama-featured">精选作品</h2>
        <Button asChild variant="ghost" size="sm">
          <Link href="/explore?category=work.drama">
            前往探索 <ArrowUpRight />
          </Link>
        </Button>
      </div>
      <Tabs
        ref={group}
        value={category}
        onValueChange={(value) => {
          setCategory(value as StudioCategory);
          scrollToCategoryStart(group.current);
        }}
      >
        <StickyCategoryBar className={styles.filters}>
          <OverflowNavigation label="精选作品分类">
            <TabsList aria-label="精选作品分类">
              {studioCategories.map((label) => (
                <TabsTrigger key={label} value={label}>
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </OverflowNavigation>
        </StickyCategoryBar>
        <TabsContent value={category} className="grid min-w-0 gap-6">
          {topics.length > 0 && (
            <section aria-label="剧本选题">
              <h3 className={styles.subheading}>剧本选题</h3>
              <div className={styles.topicGrid}>
                {topics.map((item) => (
                  <Button
                    key={item.title}
                    variant="ghost"
                    className={styles.topic}
                    aria-label={`查看选题 · ${item.title}`}
                    aria-haspopup="dialog"
                    onClick={(e) => {
                      trigger.current = e.currentTarget;
                      setTopic(item);
                    }}
                  >
                    <span className={styles.topicCover}>
                      <ReferenceCover image={item.cover} loading="lazy" />
                    </span>
                    <span className={styles.topicText}>
                      <strong>{item.title}</strong>
                      <span>{item.premise}</span>
                    </span>
                  </Button>
                ))}
              </div>
            </section>
          )}
          {category === "创作课堂" && (
            <section aria-label="创作练习">
              <h3 className={styles.subheading}>创作练习</h3>
              <div className={styles.topicGrid}>
                {studioExercises.map((item) => (
                  <div
                    className="grid content-start gap-2 rounded-xl bg-card p-4"
                    key={item.title}
                  >
                    <h4 className="font-medium">{item.title}</h4>
                    <p className="text-sm text-muted-foreground">
                      {item.guide}
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="justify-self-start"
                      disabled={disabled}
                      onClick={() => onUse("create", item.guide)}
                    >
                      <BookOpen />
                      开始练习
                    </Button>
                  </div>
                ))}
              </div>
            </section>
          )}
          <section aria-label="作品参考">
            <h3 className={styles.subheading}>作品参考</h3>
            <ExploreReferenceExamples
              items={getExploreReferenceExamples(scenes[category]).filter(
                (item) =>
                  category !== "科普宣传短剧" || item.image === "mountain-kite",
              )}
            />
          </section>
          {category !== "创作课堂" && <StudioSubjects />}
        </TabsContent>
      </Tabs>
      {topic && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setTopic(undefined);
          }}
        >
          <DialogContent
            className="sm:max-w-lg"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!adopting.current) trigger.current?.focus();
              adopting.current = false;
            }}
          >
            <DialogTitle>{topic.title}</DialogTitle>
            <DialogDescription>{topic.premise}</DialogDescription>
            <div className="relative aspect-video overflow-hidden rounded-xl">
              <ReferenceCover image={topic.cover} />
            </div>
            <p className="text-sm">{topic.opening}</p>
            <DialogFooter>
              <Button
                disabled={disabled}
                onClick={() => {
                  adopting.current = true;
                  setTopic(undefined);
                  onUse(
                    topic.category === "电商短剧" ? "commerce" : "create",
                    topicPrompt(topic),
                  );
                }}
              >
                使用这个选题
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
