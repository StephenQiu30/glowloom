"use client";

import { Typeset } from "@/components/ui/typeset";
import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import {
  type LucideIcon,
  CalendarCheck2,
  CalendarDays,
  ChevronDown,
  FunnelX,
  Search,
  SearchCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type SearchField = {
  label: string;
  placeholder?: string;
  value?: string;
  maxLength?: number;
  onApply: (value: string) => void;
};

function QueryIcon({
  label,
  description,
  ...props
}: ComponentProps<typeof Button> & { label: string; description?: string }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={label}
            aria-description={description}
            {...props}
          />
        </TooltipTrigger>
        <TooltipContent side="bottom" className="wrap-anywhere">
          {description ? `${label} · ${description}` : label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/** Only the editor owns a draft. Every other control sees the last applied values. */
export function QueryBar({
  label,
  search,
  calendar,
  children,
  onReset,
  disabled,
  triggerRef,
}: {
  label: string;
  search?: SearchField;
  calendar?: ReactNode;
  children?: ReactNode;
  onReset?: () => void;
  disabled?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const hasSearch = Boolean(search);
  useImperativeHandle<HTMLButtonElement | null, HTMLButtonElement | null>(
    triggerRef,
    () => (hasSearch ? searchButton.current : null),
    [hasSearch],
  );
  const [editor, setEditor] = useState<"inline" | "floating" | null>(null);
  const [draft, setDraft] = useState("");
  const inputID = useId();
  function submit() {
    if (disabled || !search) return;
    setEditor(null);
    searchButton.current?.focus();
    search.onApply(draft.trim());
  }
  const input = editor && search && (
    <Input
      id={inputID}
      autoFocus
      type="search"
      autoComplete="off"
      enterKeyHint="search"
      className={editor === "inline" ? "w-60 min-w-0" : "max-md:min-h-11"}
      aria-label={search.label}
      placeholder={search.placeholder ?? search.label}
      maxLength={search.maxLength}
      value={draft}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "Enter") {
          e.preventDefault();
          submit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setEditor(null);
          searchButton.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (editor === "inline" && e.relatedTarget !== searchButton.current)
          setEditor(null);
      }}
    />
  );
  return (
    <div
      ref={bar}
      data-query-bar=""
      onFocus={({ currentTarget, target }) => {
        // Portaled field editors are outside the scrolling row.
        if (
          currentTarget.contains(target) &&
          currentTarget.scrollWidth > currentTarget.clientWidth &&
          target.matches(":focus-visible")
        ) {
          target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }}
      role="group"
      aria-label={label}
      className="@container/query flex w-full min-w-0 flex-wrap items-center gap-2 max-md:gap-1 pointer-coarse:gap-1"
    >
      {(search || calendar || onReset) && (
        <ButtonGroup aria-label={label + "快捷操作"}>
          {search && (
            <Popover
              open={editor === "floating"}
              onOpenChange={(open) => {
                if (!open) {
                  setEditor(null);
                  return;
                }
                // Only expand into unused space. A narrow card may be inside a wide page.
                const row = bar.current;
                const last = row?.lastElementChild;
                const room =
                  row &&
                  last &&
                  row.firstElementChild &&
                  Math.abs(
                    last.getBoundingClientRect().top -
                      row.firstElementChild.getBoundingClientRect().top,
                  ) < 2 &&
                  Math.max(
                    row.firstElementChild.getBoundingClientRect().left -
                      row.getBoundingClientRect().left,
                    row.getBoundingClientRect().right -
                      last.getBoundingClientRect().right,
                  );
                setDraft(search.value ?? "");
                const rem = Number.parseFloat(
                  getComputedStyle(document.documentElement).fontSize,
                );
                setEditor(
                  room && room >= 16 * rem && window.innerWidth >= 768
                    ? "inline"
                    : "floating",
                );
              }}
            >
              <PopoverTrigger asChild>
                <QueryIcon
                  ref={searchButton}
                  label={search.label}
                  description={search.value}
                  disabled={disabled}
                  aria-expanded={!!editor}
                  aria-controls={editor ? inputID : undefined}
                  onPointerDown={(e) => {
                    if (editor === "inline") e.preventDefault();
                  }}
                  onClick={(e) => {
                    if (editor) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                >
                  {search.value ? <SearchCheck /> : <Search />}
                </QueryIcon>
              </PopoverTrigger>
              {editor === "floating" && (
                <PopoverContent
                  collisionPadding={8}
                  align="start"
                  aria-label={search.label}
                  className="max-w-[calc(100vw-2rem)]"
                >
                  {input}
                </PopoverContent>
              )}
            </Popover>
          )}
          {calendar}
          {onReset && (
            <IconAction
              variant="outline"
              icon={FunnelX}
              label="重置筛选"
              disabled={disabled}
              onClick={() => {
                setEditor(null);
                searchButton.current?.focus();
                onReset();
              }}
            />
          )}
        </ButtonGroup>
      )}
      {children}
      {editor === "inline" && input}
    </div>
  );
}

type Choice = readonly [value: string, label: string];
export function ChoiceFilter({
  label,
  title = label,
  value = "",
  options,
  onChange,
  disabled,
  compact = false,
  defaultValue = "",
  calendar = false,
}: {
  label: string;
  title?: string;
  value?: string;
  options: readonly Choice[];
  onChange: (value: string) => void;
  disabled?: boolean;
  compact?: boolean;
  defaultValue?: string;
  calendar?: boolean;
}) {
  const selected = options.find(([key]) => key === value)?.[1] ?? value;
  const active = value !== defaultValue;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        {calendar ? (
          <QueryIcon disabled={disabled} label={label} description={selected}>
            {active ? <CalendarCheck2 /> : <CalendarDays />}
          </QueryIcon>
        ) : (
          <Button
            type="button"
            variant={active ? "secondary" : "ghost"}
            disabled={disabled}
            aria-label={label}
            aria-description={selected}
            title={`${label} · ${selected}`}
            className="max-w-full min-w-0 gap-1 px-1.5 max-md:gap-0.5 max-md:px-0"
          >
            <Typeset as="span" className="truncate">
              {active ? (compact ? selected : `${title} · ${selected}`) : title}
            </Typeset>
            <ChevronDown className="max-md:size-3.5 @max-2xl/query:hidden" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={label}
        collisionPadding={8}
        className="w-auto"
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (next !== value) onChange(next);
          }}
        >
          {options.map(([key, name]) => (
            <DropdownMenuRadioItem
              key={key}
              value={key}
              className="max-md:min-h-11 pointer-coarse:min-h-11"
            >
              {name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TextFilter({
  label,
  title = label,
  icon: Icon,
  value = "",
  onApply,
  disabled,
  type = "text",
  placeholder,
  maxLength,
  validate,
}: SearchField & {
  title?: string;
  icon?: LucideIcon;
  disabled?: boolean;
  type?: string;
  validate?: (value: string) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const [error, setError] = useState("");
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant={value ? "secondary" : "ghost"}
          size={Icon ? "icon" : "default"}
          disabled={disabled}
          aria-label={label}
          className="max-w-full gap-1 px-1.5 max-md:px-0"
          aria-description={value}
          title={value || label}
        >
          {Icon ? (
            <Icon aria-hidden="true" />
          ) : (
            <Typeset as="span" className="truncate">
              {title}
            </Typeset>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={8}
        align="start"
        aria-label={label}
        className="max-w-[calc(100vw-2rem)]"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (disabled) return;
            const next = String(
              new FormData(e.currentTarget).get("query") ?? "",
            ).trim();
            const invalid = validate?.(next);
            if (invalid) {
              setError(invalid);
              return;
            }
            onApply(next);
            setOpen(false);
          }}
        >
          <FieldGroup className="gap-2 max-md:[&_button]:min-h-11 max-md:[&_input]:min-h-11">
            <Field className="gap-1" data-invalid={!!error}>
              <FieldLabel htmlFor={id}>{label}</FieldLabel>
              <Input
                id={id}
                type={type}
                name="query"
                maxLength={maxLength}
                autoComplete="off"
                placeholder={placeholder}
                defaultValue={value}
                enterKeyHint="search"
                onChange={() => setError("")}
                aria-invalid={!!error}
              />
              <FieldError>{error}</FieldError>
            </Field>
            <div className="flex items-center justify-between">
              <Button
                type="button"
                variant="ghost"
                disabled={!value || disabled}
                onClick={() => {
                  onApply("");
                  setOpen(false);
                }}
              >
                清除
              </Button>
              <Button type="submit" disabled={disabled}>
                应用
              </Button>
            </div>
          </FieldGroup>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export type DateRange = { from: string; to: string };
export function DateRangeFilter({
  label,
  fromLabel = "开始时间",
  toLabel = "结束时间（不含）",
  from,
  to,
  type = "datetime-local",
  disabled,
  hint,
  onApply,
  active = Boolean(from || to),
  onClear,
  validate,
  required = false,
}: DateRange & {
  label: string;
  fromLabel?: string;
  toLabel?: string;
  type?: "date" | "datetime-local";
  disabled?: boolean;
  hint?: string;
  active?: boolean;
  required?: boolean;
  validate?: (range: DateRange) => string | undefined;
  onApply: (range: DateRange) => void;
  onClear?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const id = useId();
  const description =
    from || to
      ? `${from || "不限"} 至 ${to || "不限"}`.replaceAll("T", " ")
      : undefined;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setError("");
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <QueryIcon disabled={disabled} label={label} description={description}>
          {active ? <CalendarCheck2 /> : <CalendarDays />}
        </QueryIcon>
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={8}
        align="start"
        aria-label={label}
        className="max-h-(--radix-popover-content-available-height) max-w-[calc(100vw-2rem)] overflow-y-auto"
      >
        <form
          onChange={() => setError("")}
          onSubmit={(event) => {
            event.preventDefault();
            if (disabled) return;
            const data = new FormData(event.currentTarget);
            const range = {
              from: String(data.get("from") ?? ""),
              to: String(data.get("to") ?? ""),
            };
            if (
              range.from &&
              range.to &&
              (range.to < range.from ||
                (type !== "date" && range.to === range.from))
            ) {
              setError(
                type === "date"
                  ? "结束日期不能早于开始日期"
                  : "结束时间必须晚于开始时间",
              );
              return;
            }
            const invalid = validate?.(range);
            if (invalid) {
              setError(invalid);
              return;
            }
            onApply(range);
            setOpen(false);
          }}
        >
          <FieldGroup className="gap-3 max-md:[&_button]:min-h-11 max-md:[&_input]:min-h-11">
            <Field className="gap-1">
              <FieldLabel htmlFor={id + "-from"}>{fromLabel}</FieldLabel>
              <Input
                id={id + "-from"}
                type={type}
                name="from"
                defaultValue={from}
                required={required}
              />
            </Field>
            <Field className="gap-1" data-invalid={!!error}>
              <FieldLabel htmlFor={id + "-to"}>{toLabel}</FieldLabel>
              <Input
                id={id + "-to"}
                type={type}
                name="to"
                defaultValue={to}
                required={required}
                aria-invalid={!!error}
                aria-describedby={error ? id + "-error" : undefined}
              />
              <FieldError id={id + "-error"}>{error}</FieldError>
            </Field>
            {hint && <Typeset variant="caption">{hint}</Typeset>}
            <div className="flex items-center justify-between">
              <Button
                type="button"
                variant="ghost"
                disabled={disabled || !active}
                onClick={() => {
                  if (onClear) onClear();
                  else onApply({ from: "", to: "" });
                  setOpen(false);
                }}
              >
                清除
              </Button>
              <Button type="submit" disabled={disabled}>
                应用
              </Button>
            </div>
          </FieldGroup>
        </form>
      </PopoverContent>
    </Popover>
  );
}
