"use client";

import { useLayoutEffect, useState } from "react";
import CountUp from "@/components/ui/react-bits/CountUp";

/** Single-responsibility animated numeric readout with selectable final text. */
export function MetricValue({ value }: { value: string }) {
  const [enabled, setEnabled] = useState(false);

  useLayoutEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !window.matchMedia)
      return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setEnabled(!query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);

  const number = Number(value.replaceAll(",", ""));
  if (
    !enabled ||
    !Number.isSafeInteger(number) ||
    number <= 0 ||
    number.toLocaleString("zh-CN") !== value
  )
    return value;

  return <AnimatedMetric key={value} value={value} number={number} />;
}

function AnimatedMetric({ value, number }: { value: string; number: number }) {
  const [finished, setFinished] = useState(false);

  return (
    <span className="inline-grid tabular-nums">
      <span
        className="col-start-1 row-start-1"
        style={{ opacity: finished ? 1 : 0 }}
      >
        {value}
      </span>
      {!finished && (
        <span aria-hidden className="col-start-1 row-start-1 select-none">
          <CountUp
            trigger="load"
            to={number}
            separator=","
            duration={0.75}
            onEnd={() => setFinished(true)}
          />
        </span>
      )}
    </span>
  );
}
