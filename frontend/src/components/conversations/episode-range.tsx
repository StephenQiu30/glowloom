"use client";

import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Typeset } from "@/components/ui/typeset";

export function EpisodeRange({
  label,
  numbers,
  start,
  end,
  single = false,
  update,
}: {
  label: string;
  numbers: readonly number[];
  start: number;
  end: number;
  single?: boolean;
  update: (start: number, end: number) => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <NativeSelect
        size="sm"
        aria-label={label + "起始集"}
        value={start}
        onChange={(event) => {
          const seq = Number(event.currentTarget.value);
          const minimum = single ? seq : numbers.find((n) => n > seq);
          if (minimum !== undefined) update(seq, Math.max(minimum, end));
        }}
      >
        {(single ? numbers : numbers.slice(0, -1)).map((n) => (
          <NativeSelectOption key={n} value={n}>
            第 {n} 集
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <Typeset as="span" variant="caption">
        至
      </Typeset>
      <NativeSelect
        size="sm"
        aria-label={label + "结束集"}
        value={end}
        onChange={(event) => update(start, Number(event.currentTarget.value))}
      >
        {numbers
          .filter((n) => (single ? n >= start : n > start))
          .map((n) => (
            <NativeSelectOption key={n} value={n}>
              第 {n} 集
            </NativeSelectOption>
          ))}
      </NativeSelect>
    </div>
  );
}
