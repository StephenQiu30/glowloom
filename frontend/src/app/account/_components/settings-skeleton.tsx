import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
export function SettingsSkeleton({
  label = "正在读取账号设置",
}: {
  label?: string;
}) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-5">
      <span className="sr-only">{label}</span>
      <Item variant="muted">
        <ItemMedia>
          <Skeleton className="size-12 rounded-full" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <Skeleton className="h-4 w-24 max-w-full" />
          <Skeleton className="h-3 w-36 max-w-full" />
        </ItemContent>
        <ItemActions>
          <Skeleton className="h-7 w-16" />
        </ItemActions>
      </Item>
      <ItemGroup>
        {[0, 1, 2].map((index) => (
          <Item key={index}>
            <ItemContent>
              <Skeleton className="h-5 w-20" />
            </ItemContent>
            <ItemActions>
              <Skeleton className="h-4 w-12" />
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
      <Separator />
      <div className="flex justify-between">
        <Skeleton className="h-9 w-20" />
        <Skeleton className="h-9 w-20" />
      </div>
    </div>
  );
}
