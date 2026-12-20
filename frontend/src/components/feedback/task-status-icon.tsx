import { Clock3 } from "lucide-react";
import { cn } from "cn";
import { Spinner } from "@/components/ui/spinner";

/** Label standalone indicators only. Adjacent status text is announced once. */
export function TaskStatusIcon({
  waiting,
  label,
  className,
}: {
  waiting?: boolean;
  label?: string;
  className?: string;
}) {
  const Icon = waiting ? Clock3 : Spinner;
  return (
    <Icon
      role={label ? "status" : "presentation"}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      data-icon="inline-start"
      className={cn("motion-reduce:animate-none", className)}
    />
  );
}
