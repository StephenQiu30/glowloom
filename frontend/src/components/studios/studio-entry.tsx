import { Typeset } from "@/components/ui/typeset";
import { RevealTitle } from "@/components/motion";
import type { ReactNode } from "react";
import { cn } from "cn";
import { Card, CardContent, CardFooter } from "@/components/ui/card";

export function StudioEntry({
  id,
  title,
  className,
  children,
}: {
  id: string;
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn(
        "flex min-w-0 flex-col gap-6 pt-4 md:gap-8 md:pt-10",
        className,
      )}
    >
      <Typeset
        as="h1"
        variant="display"
        id={id}
        className="text-center text-balance"
      >
        <RevealTitle text={title} />
      </Typeset>
      {children}
    </section>
  );
}

export function StudioComposerCard({
  underModes = false,
  className,
  media,
  children,
  footer,
}: {
  underModes?: boolean;
  className?: string;
  media?: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <Card
      className={cn(
        "@container gap-0 overflow-visible rounded-3xl border border-border p-0 ring-0 has-[.prompt-editor:focus-visible]:border-ring has-[.prompt-editor:focus-visible]:ring has-[.prompt-editor:focus-visible]:ring-ring/50",
        underModes && "rounded-t-none border-t-0",
        className,
      )}
    >
      <CardContent
        className={cn(
          "grid grid-cols-1 gap-3 p-3 md:gap-4 md:p-4",
          media != null && "@2xl:grid-cols-[minmax(0,1fr)_minmax(0,3.5fr)]",
        )}
      >
        {media != null && <div className="min-w-0">{media}</div>}
        {children}
      </CardContent>
      <CardFooter className="flex-wrap justify-between gap-2 border-t-0 bg-transparent px-3 pt-0 pb-3 md:px-4 md:pb-4">
        {footer}
      </CardFooter>
    </Card>
  );
}
