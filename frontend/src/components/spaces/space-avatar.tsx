import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import styles from "./space-avatar.module.css";

export function SpaceAvatar({
  name,
  small = false,
}: {
  name: string;
  small?: boolean;
}) {
  return (
    <Avatar className={styles.avatar} data-small={small} aria-hidden="true">
      <AvatarFallback className={styles.initial}>
        {Array.from(name.trim())[0]?.toLocaleUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
