import { Typeset } from "@/components/ui/typeset";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { studioReceipts } from "./studio-receipts";
export function StudioSceneProgress({
  receipt: r,
}: {
  receipt: ReturnType<typeof studioReceipts>;
}) {
  if (!r) return null;
  return (
    <section
      aria-label="本集分镜回执"
      className="w-full min-w-0 space-y-2 rounded-xl border bg-muted/30 p-3 text-sm"
    >
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <Typeset as="strong" className="font-medium">
          {r.complete ? "整集分镜已齐备" : "本轮分镜写入"}
        </Typeset>
        <Typeset as="span" variant="caption" className="tabular-nums">
          {r.complete
            ? `全集 ${r.total} 场 · 新增 ${r.written} 场`
            : `${r.scenes.length} 场 · ${r.shots} 镜`}
        </Typeset>
      </div>
      {!r.complete && (
        <Progress
          aria-label="本轮已写入的场次占全集比例"
          value={(100 * r.scenes.length) / r.total}
        />
      )}
      {r.scenes.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="cursor-pointer text-xs text-muted-foreground">
            查看写入记录 · 全集 {r.total} 场
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className="mt-2 max-h-44 space-y-1 overflow-y-auto overscroll-contain">
              {r.scenes.map((s) => (
                <li key={s.scene} className="flex items-center gap-2">
                  <Typeset as="span" className="shrink-0">
                    第 {s.scene} 场
                  </Typeset>
                  <Typeset
                    as="span"
                    className="flex-1 truncate"
                    title={s.title}
                  >
                    {s.title}
                  </Typeset>
                  <Typeset as="span" variant="caption">
                    {s.shots} 镜
                  </Typeset>
                </li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}
