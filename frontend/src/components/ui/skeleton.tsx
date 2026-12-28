import { cn } from "cn";
import { Slot } from "radix-ui";

function Skeleton({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"div"> & { asChild?: boolean }) {
  const Component = asChild ? Slot.Root : "div";
  return (
    <Component
      data-slot="skeleton"
      className={cn(
        "relative overflow-hidden rounded-md bg-foreground/[0.07]",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
