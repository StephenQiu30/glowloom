"use client";
import { ChoiceFilter } from "@/components/governance/query-controls";

export const DEFAULT_CREDIT_DAYS = 30;
const periods = [7, DEFAULT_CREDIT_DAYS, 90].map(
  (days) => [String(days), `近 ${days} 天`] as const,
);

export function CreditPeriod({
  label,
  days,
  onChange,
}: {
  label: string;
  days: number;
  onChange: (days: number) => void;
}) {
  return (
    <ChoiceFilter
      label={label}
      calendar
      value={String(days)}
      defaultValue={String(DEFAULT_CREDIT_DAYS)}
      options={periods}
      onChange={(value) => onChange(Number(value))}
    />
  );
}
