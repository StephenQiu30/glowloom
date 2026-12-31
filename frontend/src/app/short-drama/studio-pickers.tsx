import { Typeset } from "@/components/ui/typeset";
import { FileText, Info, Plus, X } from "lucide-react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import styles from "./studio.module.css";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogFooter,
  DialogClose,
} from "@/components/ui/dialog";
import {
  Field,
  FieldLabel,
  FieldDescription,
  FieldError,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

export function ScriptUpload({
  value,
  disabled,
  file,
  error,
  formats,
  limit,
  onFile,
  onError,
  onChange,
}: {
  value: string;
  disabled: boolean;
  file?: File;
  error: string;
  formats: string;
  limit: number;
  onFile: (file: File) => void;
  onError: (message: string) => void;
  onChange: (text: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const length = Array.from(draft).length;
  const selected = !!file || !!value;
  const bytes = file?.size ?? new Blob([value]).size;
  return (
    <Field data-invalid={!!error}>
      <div
        className="flex min-h-[185px] min-w-0 flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-3 data-[dragging=true]:border-ring data-[dragging=true]:bg-muted"
        data-dragging={dragging}
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled && !selected) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          if (disabled || selected) return;
          const files = event.dataTransfer.files;
          if (files.length !== 1) return onError("请选择一个剧本文件。");
          onFile(files[0]);
        }}
      >
        {!selected && (
          <span aria-hidden="true" className={styles.scriptPages}>
            <Plus />
          </span>
        )}
        <div className="flex max-w-full items-center gap-2.5">
          {!selected && (
            <>
              <Input
                ref={input}
                type="file"
                hidden
                disabled={disabled}
                accept=".txt,.docx,.md"
                aria-label="选择剧本文件"
                onChange={(event) => {
                  const next = event.target.files?.[0];
                  if (next) onFile(next);
                  event.target.value = "";
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                className="h-7 px-3 text-xs"
                disabled={disabled}
                onClick={() => input.current?.click()}
              >
                上传剧本
              </Button>
            </>
          )}
          {file ? (
            <span className="flex min-w-0 items-center gap-2 text-sm">
              <FileText className="size-4 shrink-0" />
              <Typeset as="span" className="truncate" title={file.name}>
                {file.name}
              </Typeset>
            </span>
          ) : (
            <Dialog
              open={open}
              onOpenChange={(next) => {
                if (next) setDraft(value);
                setOpen(next);
              }}
            >
              <DialogTrigger asChild>
                <Button
                  variant="secondary"
                  size="sm"
                  className="h-7 px-3 text-xs"
                  disabled={disabled}
                >
                  {value && <FileText data-icon="inline-start" />}
                  {value ? "已粘贴文本" : "粘贴文本"}
                </Button>
              </DialogTrigger>
              <DialogContent className="h-[min(520px,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)_auto] rounded-2xl p-6 sm:max-w-[480px]">
                <DialogHeader>
                  <DialogTitle>粘贴文本</DialogTitle>
                  <DialogDescription className="sr-only">
                    请确认你拥有剧本版权或已获得授权。
                  </DialogDescription>
                </DialogHeader>
                <Field className="min-h-0 gap-1" data-invalid={length > 100000}>
                  <FieldLabel htmlFor="paste-script" className="sr-only">
                    剧本文本
                  </FieldLabel>
                  <Textarea
                    id="paste-script"
                    className="field-sizing-fixed min-h-0 flex-1 resize-none p-3"
                    placeholder="请在此处粘贴剧本内容…"
                    aria-invalid={length > 100000}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <FieldDescription className="text-right text-xs tabular-nums">
                    {length}/100000
                  </FieldDescription>
                </Field>
                <DialogFooter className="m-0 flex-row justify-end border-0 bg-transparent p-0">
                  <DialogClose asChild>
                    <Button variant="outline">取消</Button>
                  </DialogClose>
                  <Button
                    disabled={disabled || !draft.trim() || length > 100000}
                    onClick={() => {
                      onChange(draft);
                      setOpen(false);
                    }}
                  >
                    确认
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
          {selected && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="移除 · 参考内容"
              disabled={disabled}
              onClick={() => onChange("")}
            >
              <X />
            </Button>
          )}
        </div>
        {selected ? (
          <Typeset as="span" variant="caption">
            {bytes < 1024
              ? bytes + " Bytes"
              : bytes < 1048576
                ? (bytes / 1024).toFixed(2) + " KB"
                : (bytes / 1048576).toFixed(2) + " MB"}
          </Typeset>
        ) : (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="link"
                size="sm"
                className="h-auto max-w-full px-0 text-xs font-normal whitespace-normal text-muted-foreground"
              >
                请确认剧本拥有合法版权，格式要求
                <Info data-icon="inline-end" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-fit text-xs">
              支持 {formats}，单个文件不超过 {limit} MB。
              <br />
              粘贴文本最多 100000 字。
            </PopoverContent>
          </Popover>
        )}
        {error && <FieldError role="alert">{error}</FieldError>}
      </div>
    </Field>
  );
}

export type StudioChoice = {
  label: string;
  description: string;
  category?: string;
};
export function StudioPicker({
  title,
  items,
  onChoose,
  children,
  custom,
}: {
  title: string;
  items: readonly StudioChoice[];
  onChoose: (item: StudioChoice) => void;
  children: React.ReactElement;
  custom?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("全部");
  const groups = Array.from(
    new Set(items.flatMap((item) => (item.category ? [item.category] : []))),
  );
  const filtered = items.filter(
    (item) =>
      (category === "全部" || item.category === category) &&
      (item.label + item.description).includes(query.trim()),
  );
  function choose(item: StudioChoice) {
    setOpen(false);
    onChoose(item);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery("");
          setCategory("全部");
        }
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[86dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">
            搜索并选择{title}
          </DialogDescription>
        </DialogHeader>
        <Input
          type="search"
          aria-label={"搜索" + title}
          placeholder={"搜索" + title}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {groups.length > 0 && (
          <ToggleGroup
            type="single"
            size="sm"
            className="flex-wrap"
            aria-label={title + "分类"}
            value={category}
            onValueChange={(v) => {
              if (v) setCategory(v);
            }}
          >
            {["全部", ...groups].map((group) => (
              <ToggleGroupItem key={group} value={group}>
                {group}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        {custom !== undefined && <CustomHook initial={custom} onUse={choose} />}
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          {filtered.map((item) => (
            <Button
              key={item.label}
              variant="outline"
              className="h-auto min-w-0 flex-col items-start gap-1 p-3 text-left whitespace-normal"
              onClick={() => choose(item)}
              aria-label={item.label}
            >
              <Typeset as="span">{item.label}</Typeset>
              <Typeset as="span" variant="caption" className="line-clamp-3">
                {item.description}
              </Typeset>
            </Button>
          ))}
        </div>
        {!filtered.length && (
          <Empty>
            <EmptyHeader>
              <EmptyTitle>没有匹配的内容</EmptyTitle>
            </EmptyHeader>
          </Empty>
        )}
      </DialogContent>
    </Dialog>
  );
}
function CustomHook({
  initial,
  onUse,
}: {
  initial: string;
  onUse: (item: StudioChoice) => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <Field orientation="horizontal">
      <Input
        aria-label="开场钩子"
        placeholder="自定义开场钩子"
        value={text}
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
      />
      <Button
        disabled={!text.trim()}
        onClick={() => onUse({ label: text.trim(), description: text.trim() })}
      >
        使用
      </Button>
    </Field>
  );
}
