import Link from "next/link";
import { useOptionalSession } from "@/components/auth/session";
import { useSpace } from "@/components/spaces/space-context";
import {
  selectedSubjectMedia,
  subjectTypes,
  type UnifiedSubject,
} from "@/components/subjects/unified-contracts";
import { UnifiedSubjectMedia } from "@/components/subjects/unified-media";
import { defaultSubjectFilter } from "@/components/subjects/unified-toolbar";
import { useSubjectList } from "@/components/subjects/use-subject-list";
import { ContentState } from "@/components/layout/content-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import styles from "./studio.module.css";

function SubjectCards({ actor, space }: { actor: string; space: string }) {
  const list = useSubjectList(actor, space, "", defaultSubjectFilter, 6);
  if (list.error)
    return (
      <ContentState
        state="error"
        title={list.error}
        actions={<Button onClick={list.retry}>重试</Button>}
      />
    );
  if (list.loading || !list.available)
    return <ContentState state="loading" title="正在读取主体" />;
  if (!list.page?.items.length)
    return <p className="text-sm text-muted-foreground">当前空间暂无主体</p>;
  return (
    <div className={styles.topicGrid}>
      {list.page.items.map((item) => (
        <SubjectCard key={item.id} item={item} space={space} />
      ))}
    </div>
  );
}

function SubjectCard({ item, space }: { item: UnifiedSubject; space: string }) {
  const media = selectedSubjectMedia(item, item.primary);
  const type = subjectTypes.find((type) => type.value === item.type)?.label;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          className={styles.topic}
          aria-label={`查看主体 · ${item.name}`}
        >
          <span className={styles.topicCover}>
            <UnifiedSubjectMedia
              label={item.name}
              scopeID={space}
              media={media}
            />
          </span>
          <span className={styles.topicText}>
            <strong>{item.name}</strong>
            <span>{type}</span>
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>{item.name}</DialogTitle>
        <DialogDescription>
          {item.description || type || "主体预览"}
        </DialogDescription>
        <div className="relative aspect-video overflow-hidden rounded-xl">
          <UnifiedSubjectMedia
            label={item.name}
            scopeID={space}
            media={media}
            interactive
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function StudioSubjects() {
  const session = useOptionalSession();
  const { selected } = useSpace();
  return (
    <section aria-label="主体">
      <div className={styles.sectionHeading}>
        <h3>主体</h3>
        <Button variant="ghost" size="sm" asChild>
          <Link href="/assets?view=subjects">查看主体库</Link>
        </Button>
      </div>
      {session && selected ? (
        <SubjectCards
          key={selected.id}
          actor={session.actor.id}
          space={selected.id}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          登录并选择创作空间后可查看你的主体。
        </p>
      )}
    </section>
  );
}
