import type { ComponentProps } from "react";
import { ChevronsRight } from "lucide-react";
import { Slider } from "@/components/ui/slider";

export function VerificationSlider(
  props: Omit<ComponentProps<typeof Slider>, "thumbContent">,
) {
  return (
    <Slider
      data-variant="verification"
      thumbContent={<ChevronsRight aria-hidden="true" />}
      {...props}
    />
  );
}
