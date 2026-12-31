"use client";
import { Typeset } from "@/components/ui/typeset";
import { Plus, Trash2 } from "lucide-react";
import type { RequestContext } from "@/lib/request";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { Field, FieldLabel } from "@/components/ui/field";
import { Slider } from "@/components/ui/slider";
import { useState } from "react";
import { directorAspectRatio } from "./director-view-layout";
import { DirectorViewport } from "./director-viewport";
import { DIRECTOR_ENVIRONMENTS } from "./director-environment";
import type { Director } from "./director-model";
import {
  type StagePlan,
  isStageActor,
  stageObjects,
  stagePositions,
  groundPositions,
  stageActions,
  orientations,
  stageAngles,
  stageMoves,
  stageLimit,
} from "./director-stage";

function Choice<T extends string>({
  name,
  value,
  values,
  onChange,
}: {
  name: string;
  value: T;
  values: readonly T[];
  onChange: (next: T) => void;
}) {
  return (
    <OptionSelect
      className="w-full"
      label={name}
      value={value}
      size="sm"
      options={values.map((value) => ({ value, label: value }))}
      onValueChange={(v) => {
        const option = values.find((item) => item === v);
        if (option) onChange(option);
      }}
    />
  );
}
function noop() {}
export function StagePreview({
  scene,
  projectID,
  context,
  documentEpoch,
  onError,
}: {
  scene: Director;
  projectID: string;
  context: RequestContext;
  documentEpoch: string | null;
  onError: (message: string) => void;
}) {
  const [fraction, setFraction] = useState(0);
  const shot = scene.shots.find((s) => s.id === scene.active_shot_id)!;
  const time = shot.duration * fraction;
  const aspectRatio = directorAspectRatio(scene.aspect_ratio);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        className="flex w-full min-w-0 self-center overflow-hidden rounded-lg border bg-muted"
        style={{ aspectRatio, maxWidth: `calc(45dvh * ${aspectRatio})` }}
        role="group"
        aria-label="搭景机位预览"
      >
        <DirectorViewport
          scene={scene}
          context={context}
          projectID={projectID}
          documentEpoch={documentEpoch}
          views={{
            main: shot.camera_id,
            preview: "active",
            visible: false,
            previewPercent: 25,
          }}
          time={time}
          selected={null}
          tool="select"
          writable={false}
          compact
          focus={0}
          onSelect={noop}
          onGestureStart={noop}
          onTransform={noop}
          onError={onError}
        />
      </div>
      {scene.mode === "dynamic" && (
        <div className="flex items-center gap-3">
          <Slider
            aria-label="预览走位与运镜"
            min={0}
            max={1}
            step={1 / (shot.fps * shot.duration)}
            value={[fraction]}
            onValueChange={([f]) => setFraction(f)}
          />
          <Typeset
            as="span"
            variant="caption"
            className="shrink-0 tabular-nums"
          >
            {time.toFixed(1)} / {shot.duration}s
          </Typeset>
        </div>
      )}
    </div>
  );
}
type Entry = StagePlan["布景"][number];
export function StageReview({
  plan,
  lighting,
  dynamic,
  onChange,
}: {
  plan: StagePlan;
  lighting: boolean;
  dynamic: boolean;
  onChange: (value: StagePlan) => void;
}) {
  const items = plan.布景;
  const update = (index: number, patch: Partial<Entry>) =>
    onChange({
      ...plan,
      布景: items.map((item, i) =>
        i === index ? { ...item, ...patch } : item,
      ),
    });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        {lighting && (
          <Field className="min-w-24 flex-1">
            <FieldLabel>灯光</FieldLabel>
            <Choice
              name="搭景灯光"
              value={plan.灯光}
              values={DIRECTOR_ENVIRONMENTS.map(([, label]) => label)}
              onChange={(灯光) => onChange({ ...plan, 灯光 })}
            />
          </Field>
        )}
        <Field className="min-w-24 flex-1">
          <FieldLabel>机位</FieldLabel>
          <Choice
            name="搭景机位"
            value={plan.机位}
            values={stageAngles.map(([, label]) => label)}
            onChange={(机位) => onChange({ ...plan, 机位 })}
          />
        </Field>
        {dynamic && (
          <Field className="min-w-24 flex-1">
            <FieldLabel>运镜</FieldLabel>
            <Choice
              name="搭景运镜"
              value={plan.运镜}
              values={stageMoves}
              onChange={(运镜) => onChange({ ...plan, 运镜 })}
            />
          </Field>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">
          角色与道具{" "}
          <Typeset as="span" variant="caption">
            {items.length} / {stageLimit}
          </Typeset>
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={items.length >= stageLimit}
          onClick={() =>
            onChange({
              ...plan,
              布景: [
                ...items,
                { 物件: stageObjects[0], 位置: "正中", 动作: "面向前" },
              ],
            })
          }
        >
          <Plus data-icon="inline-start" />
          添加物件
        </Button>
      </div>
      <div className="flex flex-col gap-2">
        {items.map((item, i) => {
          const actor = isStageActor(item.物件);
          return (
            <div
              className="flex items-center gap-1"
              role="group"
              aria-label={`布景 ${i + 1}`}
              key={i}
            >
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                <Choice
                  name={`物件 ${i + 1}`}
                  value={item.物件}
                  values={stageObjects}
                  onChange={(物件) =>
                    update(i, {
                      物件,
                      ...(isStageActor(物件) && item.位置 === "桌上"
                        ? { 位置: "正中" }
                        : {}),
                      ...(!isStageActor(物件) && item.动作.endsWith("走")
                        ? { 动作: "面向前" }
                        : {}),
                    })
                  }
                />
                <Choice
                  name={`位置 ${i + 1}`}
                  value={item.位置}
                  values={actor ? groundPositions : stagePositions}
                  onChange={(位置) => update(i, { 位置 })}
                />
                <Choice
                  name={`动作 ${i + 1}`}
                  value={item.动作}
                  values={actor && dynamic ? stageActions : orientations}
                  onChange={(动作) => update(i, { 动作 })}
                />
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`移除${item.物件} ${i + 1}`}
                disabled={items.length === 1}
                onClick={() =>
                  onChange({
                    ...plan,
                    布景: items.filter((_, index) => index !== i),
                  })
                }
              >
                <Trash2 />
              </Button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
