import { ProviderLogo } from "@/components/providers/provider-logo";
import { ItemTitle } from "@/components/ui/item";

export function ModelTitle({
  name,
  adapter,
  title,
}: {
  name: string;
  adapter?: string;
  title?: string;
}) {
  return (
    <ItemTitle title={title}>
      <ProviderLogo adapterKey={adapter} iconOnly />
      <span className="truncate">{name}</span>
    </ItemTitle>
  );
}
