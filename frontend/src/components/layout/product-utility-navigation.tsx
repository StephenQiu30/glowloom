import Link from "next/link";
import { Button } from "@/components/ui/button";
import { History, Store } from "lucide-react";
import { ToolbarGroup } from "@/components/ui/toolbar";

export function ProductUtilityNavigation({
  showCanvasHistory,
}: {
  showCanvasHistory: boolean;
}) {
  return (
    <nav aria-label="快捷导航" className="product-utility-navigation">
      <ToolbarGroup separated>
        {showCanvasHistory && (
          <Button asChild size="sm" data-size="toolbar" variant="ghost">
            <Link href="/assets?view=canvas&collection=legacy">
              <History aria-hidden="true" />
              历史画布
            </Link>
          </Button>
        )}
        <Button asChild size="sm" data-size="toolbar" variant="ghost">
          <Link href="/billing/recharge">
            <Store aria-hidden="true" />
            积分超市
          </Link>
        </Button>
      </ToolbarGroup>
    </nav>
  );
}
