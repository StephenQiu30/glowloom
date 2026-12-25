"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

function Options({ label, items }: { label: string; items: string[] }) {
  const [choice, setChoice] = useState(items[0]);
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <ToggleGroup
        type="single"
        aria-label={label}
        variant="outline"
        value={choice}
        onValueChange={(v) => {
          if (v) setChoice(v);
        }}
        className="w-full"
      >
        {items.map((item) => (
          <ToggleGroupItem className="flex-1" key={item} value={item}>
            {item}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </Field>
  );
}

export function ThreeDPreview({ onClose }: { onClose: () => void }) {
  const [texture, setTexture] = useState(true);
  const [mode, setMode] = useState("图生 3D");
  const paint = mode === "白模生纹理";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>3D 生成</DialogTitle>
        <DialogDescription>
          暂未接入 3D 模型。仅预览参数，文件不会上传，关闭后清空。
        </DialogDescription>
        <Tabs value={mode} onValueChange={setMode}>
          <TabsList className="w-full">
            {["图生 3D", "文生 3D", "白模生纹理"].map((v) => (
              <TabsTrigger key={v} value={v}>
                {v}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent
            value="图生 3D"
            forceMount
            className="grid gap-3 data-[state=inactive]:hidden sm:grid-cols-2"
          >
            {["正视图", "后视图", "左视图", "右视图", "俯视图", "仰视图"].map(
              (v, i) => (
                <Field key={v}>
                  <FieldLabel htmlFor={v}>
                    {v}
                    {i > 0 ? "（选填）" : ""}
                  </FieldLabel>
                  <Input id={v} type="file" accept="image/*" />
                </Field>
              ),
            )}
          </TabsContent>
          <TabsContent
            value="文生 3D"
            forceMount
            className="data-[state=inactive]:hidden"
          >
            <Textarea
              aria-label="模型描述"
              placeholder="描述模型的外形和材质"
            />
          </TabsContent>
          <TabsContent
            value="白模生纹理"
            forceMount
            className="flex flex-col gap-3 data-[state=inactive]:hidden"
          >
            <Input aria-label="白模文件" type="file" accept=".glb,.obj,.fbx" />
            <Textarea aria-label="纹理描述" placeholder="描述纹理和材质" />
          </TabsContent>
        </Tabs>
        <FieldGroup className="gap-4">
          {!paint && (
            <>
              <Options label="模型精度" items={["低", "中", "超高"]} />
              <Field orientation="horizontal">
                <FieldLabel htmlFor="texture">生成纹理</FieldLabel>
                <Switch
                  id="texture"
                  checked={texture}
                  onCheckedChange={setTexture}
                />
              </Field>
            </>
          )}
          {(paint || texture) && (
            <Options key="texture" label="纹理精度" items={["标准", "精细"]} />
          )}
          <Options
            key="format"
            label="输出格式"
            items={["GLB", "OBJ", "FBX"]}
          />
        </FieldGroup>
        <DialogFooter>
          <Button disabled>生成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
