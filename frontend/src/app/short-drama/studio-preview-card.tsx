import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import styles from "./studio.module.css";

type Props = Omit<ComponentProps<typeof Button>, "title" | "children"> & {
  title: string;
  description?: string;
  cover: ReactNode;
};

export function StudioPreviewCard({
  title,
  description,
  cover,
  ...trigger
}: Props) {
  return (
    <Card size="sm" className={styles.previewCard}>
      <div className={styles.topicCover}>{cover}</div>
      <CardHeader className="min-w-0 content-center gap-1 px-0">
        <CardTitle>{title}</CardTitle>
        {description && (
          <CardDescription className="line-clamp-3">
            {description}
          </CardDescription>
        )}
      </CardHeader>
      <Button
        aria-label={title}
        {...trigger}
        variant="link"
        className="absolute inset-0 size-full rounded-[inherit] hover:bg-foreground/5"
      />
    </Card>
  );
}
