import { Typeset } from "@/components/ui/typeset";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Store } from "lucide-react";
import { ToolbarGroup } from "@/components/ui/toolbar";

export function ProductUtilityNavigation() {
  return (
    <nav aria-label="快捷导航" className="product-utility-navigation">
      <ToolbarGroup separated>
        <Button asChild size="sm" data-size="toolbar" variant="ghost">
          <Link href="/billing/recharge" title="积分超市">
            <Store aria-hidden="true" />
            <Typeset as="span">积分超市</Typeset>
          </Link>
        </Button>
      </ToolbarGroup>
    </nav>
  );
}
