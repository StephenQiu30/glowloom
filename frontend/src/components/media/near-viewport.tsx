"use client";

import { inView } from "motion";
import { useCallback, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";

/** Keep the reserved space while deferring private reads and player mounts. */
export function NearViewport({
  children,
  className,
  inline = false,
  releaseOnExit = false,
  placeholder = inline ? (
    <Skeleton asChild className="block size-full rounded-[inherit]" aria-hidden>
      <span />
    </Skeleton>
  ) : (
    <Skeleton className="size-full rounded-[inherit]" aria-hidden />
  ),
}: {
  children: ReactNode;
  placeholder?: ReactNode;
  className?: string;
  inline?: boolean;
  releaseOnExit?: boolean;
}) {
  const [ready, setReady] = useState(false);
  const observe = useCallback(
    (element: HTMLElement | null) => {
      if (!element) return;
      if (!window.IntersectionObserver) {
        setReady(true);
        return;
      }
      return inView(
        element,
        () => {
          setReady(true);
          if (releaseOnExit) return () => setReady(false);
        },
        { margin: "160px" },
      );
    },
    [releaseOnExit],
  );
  const Container = inline ? "span" : "div";
  return (
    <Container ref={observe} className={className}>
      {ready ? children : placeholder}
    </Container>
  );
}
