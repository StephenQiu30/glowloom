"use client";

import { useState } from "react";
import Image from "next/image";
import styles from "./effect-presets.module.css";
import { Aperture, Camera, Focus, ScanEye } from "lucide-react";
import type { Editor } from "@tiptap/core";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ComposerToolbarButton } from "./composer-toolbar";

const choices = {
  相机: "现代数字 电影胶片 VHS磁带 纪实胶片 黑白纪实 Y2K卡片机",
  镜头: "干净锐利镜头 银幕电影镜头 暖调复古镜头 黑柔滤镜镜头 鱼眼广角镜头 漏光镜头",
  焦距: "24mm 35mm 85mm 135mm",
  光圈: "f1.4浅景深 f4中景深 f11深景深",
  配色: "雾蓝米白色调 日系清新色调 复古糖果色调 暖黄灰褐色调 冷青琥珀色调 南法假日色调 沙漠史诗色调 复古好莱坞色调 幻彩史诗色调 过期暖黄色调 琥珀棕褐色调 法式红绿色调 墨绿暖黄色调 灰绿砖红色调 韩系冷青色调 赛博冷绿色调 灰蓝海岸色调 米黄天蓝色调 青橙色调 港片霓虹色调 孔雀蓝色调 单色蓝色调 暗黑冷色调 单色红色调 绛红紫灰色调 都市暮色蓝调 黑白纪实色调",
  风格: "复古对称美学 3D动画风 治愈日漫风 港夜迷离风 哥特式恐怖 邵氏武侠风 丧尸列车 美式迷幻青春 台湾偶像剧 异常阈限空间",
};
type Key = keyof typeof choices;
const groups: Record<string, Key[]> = {
  相机: ["相机", "镜头", "焦距", "光圈"],
  配色: ["配色"],
  风格: ["风格"],
};
const icons = { 相机: Camera, 镜头: ScanEye, 焦距: Focus, 光圈: Aperture };
const tones = [
  "91a9ba f2ebd9",
  "b8dcc8 fcf4dc",
  "ef9fb5 84cbbc",
  "e5b762 807065",
  "437d85 e1a24d",
  "65a4c7 f3d891",
  "a5673d f2cf92",
  "914139 efce8e",
  "9362b5 68d2cf",
  "dfb26b fbf0bb",
  "914721 e9ae56",
  "aa3733 698659",
  "124639 eac678",
  "73806b b75038",
  "79a2ad d6e3e1",
  "093d36 52fca3",
  "718497 bdcfda",
  "f4db92 78bce2",
  "107e91 fa903e",
  "dc2773 1f9cbe",
  "064f66 1ca6ac",
  "143685 85b7fe",
  "101524 455467",
  "730e18 f05d57",
  "972540 81718a",
  "273763 9aacc6",
  "151515 e3e3e3",
];
function palette(value?: string) {
  const tone = tones[choices.配色.split(" ").indexOf(value ?? "")];
  if (!tone) return;
  const [a, b] = tone.split(" ");
  return `linear-gradient(120deg, #${a}, #${b})`;
}
const prefix = "效果预设：";

function current(editor: Editor) {
  const last = editor.state.doc.lastChild;
  if (
    !last ||
    last.type.name !== "paragraph" ||
    !last.textContent.startsWith(prefix)
  )
    return null;
  const parts = last.textContent.slice(prefix.length).split("、");
  const picked: Partial<Record<Key, string>> = {};
  for (const part of parts) {
    const key = (Object.keys(choices) as Key[]).find((k) =>
      choices[k].split(" ").includes(part),
    );
    if (!key || picked[key]) return null;
    picked[key] = part;
  }
  return { picked, from: editor.state.doc.content.size - last.nodeSize };
}

export function EffectPresets({
  editor,
  disabled,
}: {
  editor?: Editor;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Partial<Record<Key, string>>>({});
  const selection = Object.values(picked).filter(Boolean).join("、");
  function apply() {
    if (!editor?.isEditable || editor.isDestroyed) return;
    const last = current(editor);
    const end = editor.state.doc.content.size;
    const chain = editor.chain();
    if (selection)
      chain.insertContentAt(
        { from: last?.from ?? end, to: end },
        {
          type: "paragraph",
          content: [{ type: "text", text: prefix + selection }],
        },
      );
    else if (last) chain.deleteRange({ from: last.from, to: end });
    chain.run();
    setOpen(false);
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next && editor) setPicked(current(editor)?.picked ?? {});
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <ComposerToolbarButton
          disabled={disabled || !editor}
          aria-label="效果预设"
        >
          <Aperture data-icon="inline-start" />
          效果预设
        </ComposerToolbarButton>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[800px] sm:p-6">
        <DialogTitle className="sr-only">效果预设</DialogTitle>
        <Tabs defaultValue="相机" className="min-w-0 gap-4">
          <TabsList className="h-9">
            {Object.keys(groups).map((name) => (
              <TabsTrigger key={name} value={name}>
                {name}
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="relative mx-auto aspect-video w-full max-w-xs overflow-hidden rounded-xl">
            <Image
              fill
              unoptimized
              src="/design/butterfly-a86a055c.jpeg"
              alt="构图示意"
              className="object-cover transition-transform"
              style={{
                filter:
                  [
                    picked.相机 === "黑白纪实" || picked.配色 === "黑白纪实色调"
                      ? "grayscale(1)"
                      : "",
                    picked.相机 === "电影胶片"
                      ? "contrast(1.22) saturate(.85)"
                      : picked.相机 === "现代数字"
                        ? "saturate(1.2)"
                        : picked.相机 === "纪实胶片"
                          ? "sepia(.28)"
                          : picked.相机 === "VHS磁带"
                            ? "contrast(.83) blur(.7px)"
                            : picked.相机 === "Y2K卡片机"
                              ? "brightness(1.2) contrast(1.1)"
                              : "",
                    picked.镜头 === "暖调复古镜头"
                      ? "sepia(.6)"
                      : picked.镜头 === "黑柔滤镜镜头"
                        ? "blur(1px)"
                        : picked.镜头 === "干净锐利镜头"
                          ? "contrast(1.15)"
                          : "",
                    picked.光圈 === "f11深景深" ? "contrast(1.08)" : "",
                  ]
                    .filter(Boolean)
                    .join(" ") || "none",
                transform:
                  "scale(" +
                  Math.max(1, Math.sqrt(parseInt(picked.焦距 || "24") / 24)) +
                  ")",
                borderRadius:
                  picked.镜头 === "鱼眼广角镜头" ? "50%" : undefined,
              }}
            />
            {picked.配色 && picked.配色 !== "黑白纪实色调" && (
              <span
                className="absolute inset-0 opacity-60 mix-blend-color"
                style={{ background: palette(picked.配色) }}
              />
            )}
            {picked.镜头 === "漏光镜头" && (
              <span className="absolute inset-0 bg-linear-to-r from-orange-300/70 to-transparent" />
            )}
            {picked.镜头 === "银幕电影镜头" && (
              <span className="absolute inset-0 border-y-[20px] border-black" />
            )}
            {picked.光圈?.startsWith("f1.4") ||
            picked.光圈?.startsWith("f4") ? (
              <span
                className="absolute inset-0"
                style={{
                  backdropFilter: picked.光圈.startsWith("f4")
                    ? "blur(2px)"
                    : "blur(5px)",
                  maskImage: "radial-gradient(transparent 25%,black 75%)",
                }}
              />
            ) : null}
          </div>
          {Object.entries(groups).map(([name, keys]) => (
            <TabsContent key={name} value={name}>
              <FieldGroup
                className={
                  name === "相机" ? "grid grid-cols-2 gap-2 sm:grid-cols-4" : ""
                }
              >
                {keys.map((key) => (
                  <Field key={key}>
                    <FieldLabel className="justify-center text-muted-foreground">
                      {key}
                    </FieldLabel>
                    <ToggleGroup
                      spacing={2}
                      type="single"
                      orientation={name === "相机" ? "vertical" : "horizontal"}
                      aria-label={key}
                      value={picked[key] || "默认"}
                      onValueChange={(v) => {
                        if (v)
                          setPicked({
                            ...picked,
                            [key]: v === "默认" ? "" : v,
                          });
                      }}
                      className={
                        name === "相机"
                          ? styles.wheel +
                            " w-full justify-start overflow-y-auto"
                          : styles.options +
                            " grid max-h-60 w-full grid-cols-2 overflow-y-auto sm:grid-cols-4"
                      }
                    >
                      {["默认", ...choices[key].split(" ")].map((v) => {
                        const Icon =
                          key === "配色" || key === "风格" ? null : icons[key];
                        return (
                          <ToggleGroupItem
                            key={v}
                            value={v}
                            className="w-full shrink-0 text-xs"
                            ref={(el) => {
                              if (
                                el &&
                                Icon &&
                                v === (picked[key] || "默认") &&
                                el.parentElement
                              ) {
                                const list = el.parentElement;
                                list.scrollTop +=
                                  el.getBoundingClientRect().top -
                                  list.getBoundingClientRect().top -
                                  (list.clientHeight - el.clientHeight) / 2;
                              }
                            }}
                          >
                            {Icon && (
                              <Icon className="size-6" aria-hidden="true" />
                            )}
                            {key === "配色" && v !== "默认" && (
                              <span
                                className="h-3 w-16 rounded-full"
                                style={{ background: palette(v) }}
                              />
                            )}
                            {v === "默认" ? (Icon ? "自动" : "空") : v}
                          </ToggleGroupItem>
                        );
                      })}
                    </ToggleGroup>
                  </Field>
                ))}
              </FieldGroup>
            </TabsContent>
          ))}
        </Tabs>
        <DialogFooter className="items-center">
          <DialogDescription className="mr-auto min-w-0 break-words">
            {selection ? "写入提示词 · " + selection : "使用默认效果"}
          </DialogDescription>
          <Button className="min-w-20" disabled={disabled} onClick={apply}>
            确认
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
