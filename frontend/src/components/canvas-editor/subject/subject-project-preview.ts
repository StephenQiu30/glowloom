import { readProjectMediaPreview } from "@/components/media/project-preview";
import type { RequestContext } from "@/lib/request";
import type { CanvasSubjectMedia } from "./subject-node-state.ts";

export type SubjectPreviewGrant = Awaited<
  ReturnType<typeof readProjectMediaPreview>
>;
const contexts = new WeakMap<
  RequestContext,
  Map<string, ReturnType<typeof createEntry>>
>();

function createEntry(
  context: RequestContext,
  projectID: string,
  { asset_id, asset_revision, kind }: CanvasSubjectMedia,
  remove: () => void,
) {
  const controller = new AbortController();
  const { signal } = context.withSignal(controller.signal);
  let grant: SubjectPreviewGrant | undefined;
  let flight: Promise<SubjectPreviewGrant> | undefined;
  function dispose() {
    if (controller.signal.aborted) return;
    grant = undefined;
    remove();
    context.signal.removeEventListener("abort", dispose);
    controller.abort();
  }
  context.signal.addEventListener("abort", dispose, { once: true });
  return {
    consumers: 0,
    dispose,
    async read(failed?: SubjectPreviewGrant) {
      signal.throwIfAborted();
      if (flight) return flight;
      if (grant && grant !== failed && grant.expiresAt > Date.now())
        return grant;
      grant = undefined;
      flight = readProjectMediaPreview(projectID, asset_id, signal, {
        revision: asset_revision,
        kind,
      })
        .then((value) => {
          signal.throwIfAborted();
          grant = value;
          return value;
        })
        .finally(() => {
          flight = undefined;
        });
      return flight;
    },
  };
}

/** A receipt belongs to its authorization and stays reusable only while a view owns it. */
export function retainSubjectProjectPreview(
  context: RequestContext,
  projectID: string,
  media: CanvasSubjectMedia,
) {
  let entries = contexts.get(context);
  if (!entries) {
    entries = new Map();
    contexts.set(context, entries);
  }
  const key = JSON.stringify([
    projectID,
    media.asset_id,
    media.asset_revision,
    media.kind,
  ]);
  let entry = entries.get(key);
  if (!entry) {
    const bucket = entries;
    entry = createEntry(context, projectID, media, () => bucket.delete(key));
    entries.set(key, entry);
  }
  entry.consumers++;
  const retained = entry;
  return {
    read: retained.read,
    release() {
      if (--retained.consumers === 0) retained.dispose();
    },
  };
}
