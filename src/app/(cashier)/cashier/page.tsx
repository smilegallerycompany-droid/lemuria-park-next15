import { ManualWorkspace } from "@/components/cashier/ManualWorkspace";
import { manualMode, feedPrice } from "@/server/services/manual-register";
import { CashierWorkspace } from "@/components/cashier/cashier-workspace";

export default function CashierPage() {
  if (manualMode()) return <ManualWorkspace feedPrice={feedPrice()} />;
  return <CashierWorkspace />;
}
