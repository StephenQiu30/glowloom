import { Typeset } from "@/components/ui/typeset";
import { useId, useState } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  episodeLabels,
  type DramaEpisode,
} from "@/components/canvas-editor/lib/drama-document";
import type { CanvasNodeData } from "@/components/canvas-editor/types/canvas";
import { assetOwners, type AssetDetails } from "./drama-nodes";
import { canvasDisplayNames } from "@/components/canvas-editor/search/canvas-node-search-state";

function EpisodePicker({
  id,
  options,
  selected,
  onChange,
}: {
  id: string;
  options: readonly DramaEpisode[];
  selected: DramaEpisode[];
  onChange: (next: DramaEpisode[]) => void;
}) {
  const [number, setNumber] = useState("");
  const available = new Map(
    options.map((episode) => [episode.number, episode]),
  );
  for (const entry of selected)
    if (!available.has(entry.number)) available.set(entry.number, entry);
  const valid =
    /^\d+$/.test(number) &&
    Number.isSafeInteger(Number(number)) &&
    Number(number) > 0 &&
    !available.has(Number(number));
  function toggle(episode: DramaEpisode, checked: boolean) {
    const remaining = selected.filter((row) => row.number !== episode.number);
    if (checked) remaining.push(episode);
    onChange(remaining.sort((a, b) => a.number - b.number));
  }
  function add() {
    if (!valid) return;
    toggle({ number: Number(number) }, true);
    setNumber("");
  }
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) setNumber("");
      }}
    >
      <PopoverTrigger asChild>
        <Button id={id} variant="outline" className="w-full justify-between">
          <Typeset as="span" className="truncate">
            {selected.length ? episodeLabels(selected) : "输入出现集数"}
          </Typeset>
          <ChevronDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="max-h-(--radix-popover-content-available-height) w-(--radix-popover-trigger-width) gap-2 overflow-y-auto p-2 data-closed:pointer-events-none data-closed:animate-none"
        aria-label="出现集数选项"
        data-canvas-shortcuts-ignore
      >
        {available.size > 0 && (
          <div className="max-h-48 overflow-y-auto overscroll-contain">
            {[...available.values()]
              .sort((a, b) => a.number - b.number)
              .map((episode) => {
                const entry = selected.find(
                  (row) => row.number === episode.number,
                );
                return (
                  <Label
                    key={episode.number}
                    className="flex cursor-pointer items-center justify-between rounded-md px-2 py-2 hover:bg-muted"
                  >
                    第 {episode.number} 集
                    {entry?.id && entry.id !== episode.id && (
                      <Typeset as="span" variant="caption">
                        原分集
                      </Typeset>
                    )}
                    <Checkbox
                      checked={!!entry}
                      onCheckedChange={(next) => toggle(episode, next === true)}
                    />
                  </Label>
                );
              })}
          </div>
        )}
        {!options.length && (
          <div className="flex flex-col gap-2">
            <InputGroup>
              <InputGroupInput
                inputMode="numeric"
                aria-label="手动标记集数"
                placeholder="输入集数"
                value={number}
                onChange={(e) => setNumber(e.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    add();
                  }
                }}
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton
                  disabled={!valid}
                  aria-label="添加集数"
                  onClick={add}
                >
                  <Plus />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <Typeset variant="caption">手动标记仅保存在画布中。</Typeset>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function DramaAssetDetailsDialog({
  initial,
  nodeID,
  nodes,
  episodes,
  disabled,
  onClose,
  onSave,
}: {
  initial: AssetDetails;
  nodeID: string;
  nodes: readonly CanvasNodeData[];
  episodes: readonly DramaEpisode[];
  disabled: boolean;
  onClose: () => void;
  onSave: (value: AssetDetails) => void;
}) {
  const [state, setState] = useState(initial);
  const id = useId();
  const role = state.kind === "character";
  const kind = role ? "角色" : "场景";
  const variant = role ? "形象名称" : "场景视角名称";
  const choices = assetOwners(nodes, state.kind);
  const labels = canvasDisplayNames(choices);
  const changed =
    state.name.trim() !== initial.name ||
    state.ownerID !== initial.ownerID ||
    state.variant.trim() !== initial.variant ||
    JSON.stringify(state.episodes) !== JSON.stringify(initial.episodes);
  const valid =
    changed && !!state.name.trim() && !!state.variant.trim() && !disabled;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-canvas-shortcuts-ignore
        data-canvas-no-zoom
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{kind}描述信息</DialogTitle>
          <DialogDescription className="sr-only">
            编辑{kind}名称、{variant}和出现集数。
          </DialogDescription>
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="absolute top-2 right-2"
            >
              <X />
            </Button>
          </DialogClose>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) onSave(state);
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor={id + "-name"}>{kind}名称</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id={id + "-name"}
                  maxLength={128}
                  value={state.name}
                  placeholder={"输入新" + kind + "名称"}
                  onChange={(e) =>
                    setState({
                      ...state,
                      name: e.target.value,
                      ownerID: undefined,
                    })
                  }
                />
                <InputGroupAddon align="inline-end">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <InputGroupButton aria-label={kind + "名称下拉框"}>
                        已有{kind}
                        <ChevronDown data-icon="inline-end" />
                      </InputGroupButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      aria-label={kind + "名称选项"}
                      data-canvas-shortcuts-ignore
                    >
                      <DropdownMenuRadioGroup
                        value={state.ownerID ?? nodeID}
                        onValueChange={(value) => {
                          const target = choices.find((n) => n.id === value);
                          if (target)
                            setState({
                              ...state,
                              name: target.title,
                              ownerID:
                                target.id === nodeID ? undefined : target.id,
                            });
                        }}
                      >
                        {choices.map((n) => (
                          <DropdownMenuRadioItem key={n.id} value={n.id}>
                            {labels.get(n.id)}
                          </DropdownMenuRadioItem>
                        ))}
                      </DropdownMenuRadioGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </InputGroupAddon>
              </InputGroup>
            </Field>
            <Field>
              <FieldLabel htmlFor={id + "-variant"}>{variant}</FieldLabel>
              <Input
                id={id + "-variant"}
                maxLength={128}
                placeholder={"输入" + variant}
                value={state.variant}
                onChange={(e) =>
                  setState({ ...state, variant: e.target.value })
                }
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={id + "-episodes"}>出现集数</FieldLabel>
              <EpisodePicker
                id={id + "-episodes"}
                options={episodes}
                selected={state.episodes}
                onChange={(next) => setState({ ...state, episodes: next })}
              />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                取消
              </Button>
            </DialogClose>
            <Button type="submit" disabled={!valid}>
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
