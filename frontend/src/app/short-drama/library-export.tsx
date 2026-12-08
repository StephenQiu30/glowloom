"use client";
import { zipSync, strToU8 } from "fflate";
import { useState } from "react";
import { ChevronDown, Download } from "lucide-react";
import { toast } from "@/components/feedback/notification";
import { downloadMediaOriginal } from "@/api/media";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

function saveAs(blob: Blob, filename: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function saveOriginal(pid: string, file: API.AssetSummary) {
  if (!file.id) return;
  try {
    saveAs(
      await downloadMediaOriginal({ pid, asset_id: file.id }),
      file.file_name || file.id,
    );
  } catch {
    toast.error("下载失败，请重试");
  }
}

export function LibraryExport({
  pid,
  files,
  texts,
  characters,
  locations,
}: {
  pid: string;
  files: API.AssetSummary[];
  texts: API.NodeDTO[];
  characters: Set<string>;
  locations: Set<string>;
}) {
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const groups = [
    { name: "角色", items: files.filter((f) => f.id && characters.has(f.id)) },
    { name: "场景", items: files.filter((f) => f.id && locations.has(f.id)) },
    { name: "文本", items: [] },
    ...["图片", "视频", "音频"].map((name, i) => ({
      name,
      items: files.filter((f) => f.kind === ["image", "video", "audio"][i]),
    })),
  ].map((g) => ({
    ...g,
    count: g.name === "文本" ? texts.length : g.items.length,
  }));
  const available = groups.filter((g) => g.count).map((g) => g.name);
  const all =
    available.length > 0 && available.every((name) => selected.includes(name));
  const items = [
    ...new Set(
      groups.filter((g) => selected.includes(g.name)).flatMap((g) => g.items),
    ),
  ];
  const documents = selected.includes("文本") ? texts : [];
  const count = items.length + documents.length;
  async function download() {
    setBusy(true);
    try {
      const entries: Record<string, Uint8Array> = {};
      documents.forEach((n, i) => {
        entries["文本/" + (i + 1) + ".txt"] = strToU8(
          n.config?.text ||
            JSON.stringify(n.config?.rich_text ?? n.title ?? ""),
        );
      });
      for (const [i, file] of items.entries()) {
        if (!file.id) continue;
        const blob = await downloadMediaOriginal({ pid, asset_id: file.id });
        const name = (file.file_name || file.id)
          .replaceAll("/", "_")
          .replaceAll("\\", "_");
        entries[i + 1 + "-" + name] = new Uint8Array(await blob.arrayBuffer());
      }
      saveAs(
        new Blob([new Uint8Array(zipSync(entries, { level: 0 }))], {
          type: "application/zip",
        }),
        "资产库.zip",
      );
      setSelected([]);
    } catch {
      toast.error("导出失败，请重试");
    } finally {
      setBusy(false);
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" className="h-8 gap-1 px-2" disabled={busy}>
          <Download data-icon="inline-start" />
          {busy ? "导出中" : "批量导出"}
          <ChevronDown data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 p-2">
        <DropdownMenuLabel>导出全项目素材</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          disabled={!available.length}
          checked={all || (count ? "indeterminate" : false)}
          onSelect={(e) => e.preventDefault()}
          onCheckedChange={() => setSelected(all ? [] : available)}
        >
          全选
        </DropdownMenuCheckboxItem>
        {groups.map((g) => (
          <DropdownMenuCheckboxItem
            key={g.name}
            checked={selected.includes(g.name)}
            disabled={!g.count}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(v) =>
              setSelected((old) =>
                v ? [...old, g.name] : old.filter((n) => n !== g.name),
              )
            }
          >
            {g.name}（{g.count}）
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          asChild
          disabled={!count}
          onSelect={() => void download()}
        >
          <Button disabled={!count} className="w-full">
            导出 {count} 项
          </Button>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
