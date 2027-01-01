import { openLibraryAsset } from "@/api/bible";
import { isProjectID } from "@/components/projects/project";
import { RequestError } from "@/lib/request";

export type DefinitionNode = {
  kind: API.Kind;
  entry_id: string;
  version_id: string;
  revision: number;
};

// The server looks across canvases by entry ID and never overwrites a draft.
export async function openDefinitionNode(
  pid: string,
  canvas: string,
  entry: DefinitionNode,
  signal: AbortSignal,
  write = openLibraryAsset,
) {
  signal.throwIfAborted();
  const { kind, entry_id: id, revision, version_id } = entry;
  const receipt = await write(
    { pid, kind, id },
    { canvas_id: canvas, expected_revision: revision },
    { signal, headers: { "Idempotency-Key": crypto.randomUUID() } },
  );
  const [target] = receipt.canvas_ids ?? [];
  if (
    receipt.entry_id !== id ||
    receipt.kind !== kind ||
    receipt.revision !== revision ||
    receipt.version_id !== version_id ||
    !isProjectID(target)
  )
    throw new RequestError("invalid_receipt");
  return target;
}
