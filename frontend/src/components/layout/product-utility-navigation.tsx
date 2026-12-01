import Link from "next/link";
import { ArrowUpRight, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";

export function ProductUtilityNavigation({
  showCanvasHistory,
}: {
  showCanvasHistory: boolean;
}) {
  return (
    <nav aria-label="快捷导航" className="product-utility-navigation">
      <ButtonGroup>
        {showCanvasHistory && (
          <Button asChild size="lg" variant="outline">
            <Link href="/assets?view=canvas&collection=legacy">
              历史画布
              <ArrowUpRight aria-hidden="true" data-icon="inline-end" />
            </Link>
          </Button>
        )}
        <Button asChild size="lg" variant="outline">
          <Link href="/billing/recharge">
            <Store aria-hidden="true" data-icon="inline-start" />
            积分超市
          </Link>
        </Button>
      </ButtonGroup>
    </nav>
  );
}
