"use client";

import { useId } from "react";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { RadioGroupItem } from "@/components/ui/radio-group";

export function EpisodeChoice({
  value,
  title,
  description,
}: {
  value: string;
  title: string;
  description: string;
}) {
  const id = useId();
  return (
    <FieldLabel
      htmlFor={id}
      className="min-w-0 cursor-pointer border-border/70 has-[[aria-checked=true]]:border-foreground/40"
    >
      <Field orientation="horizontal" className="min-w-0 gap-2">
        <RadioGroupItem
          id={id}
          value={value}
          aria-labelledby={id + "-name"}
          aria-describedby={id + "-detail"}
        />
        <FieldContent className="min-w-0 gap-1.5">
          <FieldTitle id={id + "-name"} className="font-normal">
            {title}
          </FieldTitle>
          <FieldDescription
            id={id + "-detail"}
            className="text-xs leading-5 wrap-anywhere"
          >
            {description}
          </FieldDescription>
        </FieldContent>
      </Field>
    </FieldLabel>
  );
}
