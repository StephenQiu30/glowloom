"use client";
import { Typeset } from "@/components/ui/typeset";
import { DEFAULT_PAGE_SIZE } from "@/lib/pagination";
import { PageSizeSelect } from "@/components/ui/page-size-select";
import { ContentState } from "@/components/layout/content-state";
import { readErrorMessage } from "@/lib/read-error";
import { useEffect, useState, useId } from "react";
import { Folder, Search } from "lucide-react";
import Link from "next/link";
import { listProjects } from "@/api/projects";
import { requireProjectList, type Project } from "./project";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
} from "@/components/ui/input-group";
import {
  Select,
  SelectValue,
  SelectGroup,
  SelectTrigger,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
export function ProjectPicker({
  value,
  onChange,
  disabled = false,
  compact = false,
  open: controlledOpen,
  onOpenChange,
}: {
  value: Project | null;
  onChange: (p: Project) => void;
  disabled?: boolean;
  compact?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const fieldID = useId();
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  function setOpen(value: boolean) {
    if (controlledOpen === undefined) setLocalOpen(value);
    onOpenChange?.(value);
  }
  const [items, setItems] = useState<Project[]>([]),
    [search, setSearch] = useState(""),
    [query, setQuery] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [retry, setRetry] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    listProjects({ q: query, limit: pageSize }, { signal: c.signal })
      .then(requireProjectList)
      .then((p) => {
        if (!c.signal.aborted) {
          setItems(p.items);
          setCursor(p.next_cursor);
          setError("");
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(readErrorMessage(e));
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [query, retry, pageSize]);
  async function more() {
    if (!cursor || loading) return;
    setLoading(true);
    try {
      const p = requireProjectList(
        await listProjects({ q: query, limit: pageSize, cursor }),
      );
      setItems((i) => [
        ...i,
        ...p.items.filter((v) => !i.some((a) => a.id === v.id)),
      ]);
      setCursor(p.next_cursor);
    } catch (e) {
      setError(readErrorMessage(e));
    } finally {
      setLoading(false);
    }
  }
  const controls = (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor={fieldID}>所属项目</FieldLabel>
        <Select
          value={value?.id ?? ""}
          onValueChange={(id) => {
            const project = items.find((item) => item.id === id);
            if (project) {
              onChange(project);
              setOpen(false);
            }
          }}
        >
          <SelectTrigger
            id={fieldID}
            className="w-full min-w-0 [&>[data-slot=select-value]]:min-w-0"
            aria-label="所属项目"
            disabled={disabled || loading}
          >
            <SelectValue placeholder={loading ? "正在读取项目…" : "选择项目"} />
          </SelectTrigger>
          <SelectContent
            position={compact ? "item-aligned" : "popper"}
            align="start"
            collisionPadding={8}
            className="max-w-[var(--radix-select-content-available-width,calc(100vw-32px))] [&_[data-slot=select-item]>span:last-child]:min-w-0 [&_[data-slot=select-item]>span:last-child]:wrap-anywhere"
          >
            <SelectGroup>
              {value && !items.some((p) => p.id === value.id) && (
                <SelectItem value={value.id}>{value.name}</SelectItem>
              )}
              {items.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setError("");
            setLoading(true);
            setQuery(search.trim());
            setRetry((n) => n + 1);
          }}
        >
          <InputGroup>
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="查找项目"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="查找项目"
              disabled={disabled}
              maxLength={100}
            />
            <InputGroupAddon align="inline-end">
              <Button variant="ghost" disabled={disabled || loading}>
                查找
              </Button>
            </InputGroupAddon>
          </InputGroup>
        </form>
      </Field>
      <PageSizeSelect
        value={pageSize}
        label="项目每页数量"
        onChange={(size) => {
          setLoading(true);
          setCursor(null);
          setPageSize(size);
        }}
        disabled={loading}
      />
      {cursor && (
        <Button
          variant="ghost"
          disabled={disabled || loading}
          onClick={() => void more()}
        >
          更多项目
        </Button>
      )}
      {loading ? (
        <ContentState
          className="min-h-40"
          state="loading"
          title="正在读取项目"
        />
      ) : error ? (
        <ContentState
          className="min-h-40"
          state="error"
          title="项目暂时无法读取"
          description={error}
          actions={
            <Button
              onClick={() => {
                setError("");
                setLoading(true);
                setRetry((n) => n + 1);
              }}
            >
              重试
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <ContentState
          className="min-h-40"
          title="没有匹配的项目"
          actions={
            <Button variant="secondary" asChild>
              <Link href="/assets?view=canvas">查看画布</Link>
            </Button>
          }
        />
      ) : null}
    </FieldGroup>
  );
  if (compact)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            className="max-w-64 justify-start"
            aria-label="选择所属项目"
            disabled={disabled}
          >
            <Folder data-icon="inline-start" />
            <Typeset as="span" className="truncate">
              {value?.name ?? "选择项目"}
            </Typeset>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={16}
          className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-32px)] overflow-y-auto"
        >
          {controls}
        </PopoverContent>
      </Popover>
    );
  return <div className="project-picker">{controls}</div>;
}
