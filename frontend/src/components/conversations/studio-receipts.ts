type SceneReceipt = { scene: number; shots: number; title: string };
type RunEvent = { event_type?: string; payload?: unknown };
function valid(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
// Only persisted writes are counted. Scene ordinals may skip previous deliveries.
export function studioReceipts(
  events: readonly RunEvent[] | undefined,
  episode?: string,
) {
  if (!episode) return;
  const rows = new Map<number, SceneReceipt>();
  let total = 0,
    written: number | undefined;
  for (const { event_type, payload } of events ?? []) {
    if (!record(payload)) continue;
    if (event_type === "run.completed") {
      const end = payload.episode_storyboard;
      if (
        record(end) &&
        end.episode_id === episode &&
        valid(end.scenes) &&
        (end.written === 0 || valid(end.written)) &&
        end.written <= end.scenes &&
        (!total || end.scenes === total)
      ) {
        total = end.scenes;
        written = end.written;
      }
      continue;
    }
    if (
      event_type !== "episode.scene.completed" ||
      payload.episode_id !== episode
    )
      continue;
    const { scene, shots, title } = payload;
    if (
      !valid(scene) ||
      !valid(payload.total) ||
      scene > payload.total ||
      !valid(shots) ||
      (total && payload.total !== total)
    )
      continue;
    total = payload.total;
    rows.set(scene, {
      scene,
      shots,
      title: typeof title === "string" ? title : "",
    });
  }
  if (!total) return;
  const scenes = [...rows.values()].sort((a, b) => a.scene - b.scene);
  return {
    episode,
    total,
    written,
    complete: written !== undefined,
    scenes,
    shots: scenes.reduce((n, s) => n + s.shots, 0),
  };
}

export const specialistLabels: Record<string, string> = {
  "studio-development": "选题策划",
  "studio-writing": "改编编剧",
  "studio-script": "剧本解析",
  "studio-art": "美术资产",
  "studio-board": "导演分镜",
  "studio-continuity": "连戏审校",
  "studio-generation": "生成调度",
  "studio-audio": "声音字幕",
  "studio-edit": "选片剪辑",
  "studio-delivery": "质检交付",
};
