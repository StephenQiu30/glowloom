"use client";

import { useState } from "react";
import { getPersonalCreditActivity } from "@/api/billing";
import { CreditActivityCalendar } from "@/components/insights/credit-activity-calendar";
import { useInsightIdentity } from "@/components/insights/shared";
import { useInsightRead } from "@/components/insights/use-insight-read";
import { CircleAlert } from "lucide-react";
import { Alert, AlertAction, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function CreditActivity() {
  const [year, setYear] = useState<number>();
  const identity = useInsightIdentity();
  const read = useInsightRead(identity + ":" + (year ?? "current"), (signal) =>
    getPersonalCreditActivity({ year }, { signal }),
  );
  return (
    <section className="min-w-0" aria-label="个人积分活动">
      {read.error ? (
        <Alert className="min-h-11 items-center">
          <CircleAlert aria-hidden="true" />
          <AlertTitle>
            {read.error === "forbidden"
              ? "无权查看个人积分消耗"
              : "个人积分消耗读取失败"}
          </AlertTitle>
          <AlertAction>
            <Button size="sm" variant="secondary" onClick={read.refresh}>
              重试
            </Button>
          </AlertAction>
        </Alert>
      ) : (
        <CreditActivityCalendar
          title="个人积分消耗"
          activity={read.data ?? undefined}
          ariaLabel="个人每日积分消耗"
          yearLabel="个人积分消耗年份"
          onYearChange={setYear}
        />
      )}
    </section>
  );
}
