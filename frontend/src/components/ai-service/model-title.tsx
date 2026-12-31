import { Typeset } from "@/components/ui/typeset";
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
      <Typeset as="span" className="truncate">
        {name}
      </Typeset>
    </ItemTitle>
  );
}
