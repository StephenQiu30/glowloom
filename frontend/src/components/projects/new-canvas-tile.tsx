"use client";

import { Typeset } from "@/components/ui/typeset";
import type { ReactNode } from "react";
import { Plus, Sparkle } from "lucide-react";
import { NewCanvasButton } from "./new-canvas-button";
import styles from "./new-canvas-tile.module.css";

export function NewCanvasTile({ decoration }: { decoration?: ReactNode }) {
  return (
    <NewCanvasButton type="button" variant="ghost" className={styles.blank}>
      {decoration}
      <span aria-hidden="true" className={styles.icon}>
        <Plus className={styles.plus} />
        <Sparkle className={styles.spark} />
      </span>
      <Typeset as="span" className={styles.label}>
        新建画布
      </Typeset>
    </NewCanvasButton>
  );
}
