import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import { subjectConfig, subjectLocalMedia } from "./subject-node-state";
import { subjectSaveMatches } from "./subject-save";

type PlacementClient = Pick<
  CanvasYjsLiveSession,
  "getSnapshot" | "subscribe" | "waitForSavedSnapshot"
>;

export type CharacterPlacement = {
  id: string;
  title: string;
  assets: Pick<API.AssetSummary, "id" | "revision">[];
  matches?: ReturnType<typeof subjectSaveMatches>;
};

// Admission, publication from the canvas effect, and the server acknowledgement
// are separate steps. A retry only watches the original, already admitted graph.
export async function confirmCharacterPlacement(
  client: PlacementClient,
  placement: CharacterPlacement,
  checkOwner: () => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!placement.matches) {
    placement.matches = await new Promise<
      ReturnType<typeof subjectSaveMatches>
    >((resolve, reject) => {
      const stop = () => {
        unsubscribe();
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
      };
      const fail = (reason: unknown) => {
        stop();
        reject(reason);
      };
      const cancel = () => fail(new DOMException("已取消", "AbortError"));
      const inspect = () => {
        try {
          signal.throwIfAborted();
          checkOwner();
          const node = client
            .getSnapshot()
            .document?.nodes.find((n) => n.id === placement.id);
          if (!node) return;
          const config = subjectConfig(node);
          const media = config.local ? subjectLocalMedia(config.local) : [];
          if (
            node.title !== placement.title ||
            media.length !== placement.assets.length ||
            media.some(
              (m, i) =>
                !m.source_node_id ||
                m.asset_id !== placement.assets[i].id ||
                m.asset_revision !== placement.assets[i].revision,
            )
          )
            throw new Error("角色素材已变化，请在画布中核对");
          const matches = subjectSaveMatches(client, placement.id, {
            title: placement.title,
            config,
          });
          stop();
          resolve(matches);
        } catch (e) {
          fail(e);
        }
      };
      const timer = setTimeout(
        () => fail(new Error("画布保存尚未确认，请检查保存状态")),
        15000,
      );
      const unsubscribe = client.subscribe(inspect);
      signal.addEventListener("abort", cancel, { once: true });
      inspect();
    });
  }
  checkOwner();
  await client.waitForSavedSnapshot(checkOwner, signal, placement.matches);
  checkOwner();
}
