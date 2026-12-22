import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

export function SpaceAvatar({
  name,
  avatarUrl,
  small = false,
}: {
  name: string;
  avatarUrl?: string;
  small?: boolean;
}) {
  return (
    <Avatar size={small ? "sm" : "default"} aria-hidden="true">
      <AvatarImage src={avatarUrl || undefined} alt="" />
      <AvatarFallback>
        {Array.from(name.trim())[0]?.toLocaleUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
