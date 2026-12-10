import type { ComponentProps } from "react";
import { cn } from "cn";
import { InputGroup } from "@/components/ui/input-group";
import styles from "./composer.module.css";

export function ComposerInputGroup({
  className,
  ...props
}: ComponentProps<typeof InputGroup>) {
  return (
    <InputGroup
      data-variant="composer"
      className={cn(styles.surface, className)}
      {...props}
    />
  );
}
