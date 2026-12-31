"use client";

import dynamic from "next/dynamic";
import { CreationComposerSkeleton } from "./composer-skeleton";

export const RichGeneration = dynamic(
  () => import("./rich-generation").then((module) => module.RichGeneration),
  { loading: () => <CreationComposerSkeleton label="正在加载创作编辑器" /> },
);
