"use client";

import { useId, type ComponentProps } from "react";
import { Save, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";

export type RunMutation = (
  action: () => Promise<unknown>,
  success: string,
  reload?: boolean,
) => Promise<boolean>;

export const uuidPattern =
  "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

export function InputField({
  label,
  description,
  value,
  required = true,
  ...props
}: Omit<ComponentProps<"input">, "value" | "id"> & {
  label: string;
  description?: string;
  value?: string | number;
}) {
  const id = useId();
  return (
    <Field data-disabled={props.disabled || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        defaultValue={value}
        required={required}
        aria-describedby={description ? `${id}-hint` : undefined}
        autoComplete={props.type === "password" ? "new-password" : "off"}
        className="max-md:min-h-11 max-md:text-base"
        {...props}
      />
      {description && (
        <FieldDescription id={`${id}-hint`}>{description}</FieldDescription>
      )}
    </Field>
  );
}

export function SelectField({
  label,
  options,
  description,
  ...props
}: Omit<ComponentProps<typeof NativeSelect>, "children" | "id"> & {
  label: string;
  options: readonly (readonly [string, string])[];
  description?: string;
}) {
  const id = useId();
  return (
    <Field data-disabled={props.disabled || undefined} className="min-w-0">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <NativeSelect
        id={id}
        className="w-full min-w-0 max-md:min-h-11 max-md:[&>select]:text-base"
        aria-describedby={description ? `${id}-hint` : undefined}
        {...props}
      >
        {options.map(([key, labelText]) => (
          <NativeSelectOption key={key} value={key}>
            {labelText}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {description && (
        <FieldDescription id={`${id}-hint`}>{description}</FieldDescription>
      )}
    </Field>
  );
}

export function SubmitButton({
  busy,
  label,
  icon = Save,
  disabled,
}: {
  busy: boolean;
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
}) {
  const Icon = icon;
  return (
    <Button
      type="submit"
      className="max-sm:min-h-11 max-sm:w-full"
      disabled={busy || disabled}
      aria-busy={busy}
    >
      {busy ? (
        <Spinner aria-hidden="true" data-icon="inline-start" />
      ) : (
        <Icon data-icon="inline-start" />
      )}
      {label}
    </Button>
  );
}

export function text(form: FormData, key: string) {
  return String(form.get(key) ?? "").trim();
}

export function num(form: FormData, key: string) {
  return Number(text(form, key));
}
