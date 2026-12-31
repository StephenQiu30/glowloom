"use client";

import { Typeset } from "@/components/ui/typeset";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { Frame } from "lucide-react";
import { SidebarEmpty, SidebarHistoryLoading } from "./sidebar-empty";
import { SidebarNavLink } from "./sidebar-nav-link";
import { listProjects } from "@/api/projects";
import {
  canvasHref,
  requireProjectList,
  type Project,
} from "@/components/projects/project";
import { subscribeProjectInvalidation } from "@/components/projects/project-presentation-store";
import { ContentState } from "./content-state";
import {
  CanvasListEmptyState,
  canvasEmptyTitles,
} from "@/components/projects/canvas-list-empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { SidebarMenu } from "@/components/ui/sidebar";

/** Mounted with an actor/space key. Never retain another scope's private list. */
export function RecentCanvases({
  onNavigate,
  presentation = "sidebar",
  children,
}: {
  onNavigate?: () => void;
  presentation?: "sidebar" | "cards";
  children?: ReactNode;
}) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((n) => n + 1);
    const unsubscribe = subscribeProjectInvalidation(refresh);
    window.addEventListener("focus", refresh);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void listProjects(
      {
        include_independent_canvases: true,
        limit: 20,
        status: "active",
        order: "recent_content",
      },
      { signal: controller.signal },
    )
      .then(requireProjectList)
      .then((page) => {
        if (controller.signal.aborted) return;
        setProjects(
          page.items.filter(
            (p) => p.canvas_id && !p.is_delete && p.status !== "copying",
          ),
        );
        setError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => {
      controller.abort();
    };
  }, [revision]);
  if (presentation === "cards")
    return (
      <div className="home-canvas-list" aria-label="最近画布">
        {children}
        {projects?.slice(0, 3).map((project) => (
          <Button
            key={project.id}
            variant="secondary"
            data-variant="tile"
            className="home-canvas-card flex-col"
            asChild
          >
            <Link
              href={canvasHref(project)}
              onClick={onNavigate}
              title={project.name}
            >
              <Frame aria-hidden="true" data-icon="inline-start" />
              <Typeset as="span" className="home-canvas-card-title">
                {project.name}
              </Typeset>
            </Link>
          </Button>
        ))}
        {error ? (
          <ContentState
            className="home-canvas-state"
            state="error"
            title="暂时无法读取画布"
            actions={
              <Button variant="ghost" onClick={() => setRevision((n) => n + 1)}>
                重试读取画布
              </Button>
            }
          />
        ) : projects === null ? (
          <>
            <span role="status" className="sr-only">
              正在读取画布…
            </span>
            {[0, 1, 2].map((key) => (
              <Skeleton
                key={key}
                className="home-canvas-skeleton"
                aria-hidden="true"
              />
            ))}
          </>
        ) : projects.length === 0 ? (
          <CanvasListEmptyState className="home-canvas-state" kind="active" />
        ) : null}
      </div>
    );
  return (
    <SidebarMenu aria-label="最近画布" className="gap-0.5">
      {projects?.slice(0, 5).map((project) => (
        <SidebarNavLink
          key={project.id}
          href={canvasHref(project)}
          label={project.name}
          icon={Frame}
          variant="history"
          size="history"
          onNavigate={onNavigate}
        />
      ))}
      {error ? (
        <li>
          <Button
            variant="ghost"
            aria-label="重试读取画布"
            onClick={() => setRevision((n) => n + 1)}
          >
            读取失败 · 重试
          </Button>
        </li>
      ) : projects === null ? (
        <SidebarHistoryLoading message="正在读取画布…" />
      ) : projects.length === 0 ? (
        <li>
          <SidebarEmpty>{canvasEmptyTitles.active}</SidebarEmpty>
        </li>
      ) : null}
    </SidebarMenu>
  );
}
