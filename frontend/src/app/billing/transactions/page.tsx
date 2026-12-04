import { BillingWallet } from "@/components/billing/billing-wallet";
import { billingSections } from "@/components/billing/billing-sections";
export const metadata = { title: billingSections.transactions.title };
export default function Page() {
  return <BillingWallet section="transactions" />;
}
