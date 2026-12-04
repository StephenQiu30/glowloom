import type { ComponentProps } from "react";
import { AudioLines, ImagePlus, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { referenceRoleLabel } from "./reference-source";

const icons = {
  character_image: ImagePlus,
  driving_audio: AudioLines,
  driving_video: Video,
  first_frame: ImagePlus,
  last_frame: ImagePlus,
};
export function ReferenceRoleSlot({
  role,
  ...props
}: {
  role: keyof typeof icons;
} & Pick<ComponentProps<typeof Button>, "disabled" | "onClick">) {
  const Icon = icons[role];
  return (
    <Button
      type="button"
      variant="outline"
      data-reference-role={role}
      className="h-16 shrink-0 flex-col gap-1.5 rounded-lg border-dashed bg-muted/50 px-3 text-xs font-normal text-muted-foreground"
      {...props}
    >
      <Icon aria-hidden="true" />
      {referenceRoleLabel(role)}
    </Button>
  );
}
