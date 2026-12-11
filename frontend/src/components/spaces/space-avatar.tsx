import { Avatar, AvatarFallback } from "@/components/ui/avatar";

export function SpaceAvatar({
  name,
  small = false,
}: {
  name: string;
  small?: boolean;
}) {
  return (
    <Avatar size={small ? "sm" : "default"} aria-hidden="true">
      <AvatarFallback>
        {Array.from(name.trim())[0]?.toLocaleUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
