import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";

export function ReportDateRange({ from, to }: { from?: string; to?: string }) {
  return (
    <ButtonGroup aria-label="统计日期" className="max-w-full">
      <Input
        name="from"
        type="date"
        aria-label="起始日期"
        defaultValue={from}
        className="w-auto min-w-0"
      />
      <Input
        name="to"
        type="date"
        aria-label="截止日期"
        defaultValue={to}
        className="w-auto min-w-0"
      />
    </ButtonGroup>
  );
}
