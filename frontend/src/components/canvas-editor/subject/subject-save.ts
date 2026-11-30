import { canonical } from "@/components/generation/draft-save";
import type { CanvasYjsLiveSession } from "@/components/canvas/yjs-live-session";
import type { CanvasSubjectConfig } from "./subject-node-state.ts";

export type SubjectSaveFields =
  | { title: string; config?: CanvasSubjectConfig }
  | { title?: string; config: CanvasSubjectConfig };

/** Confirm the authored fields without overlooking a newer local overwrite. */
export function subjectSaveMatches(
  client: Pick<CanvasYjsLiveSession, "getSnapshot">,
  nodeID: string,
  fields: SubjectSaveFields,
) {
  const { title, config } = fields;
  const expectedConfig = config && canonical(config);
  const matches = (name: string | undefined, subject: unknown) =>
    (title === undefined || name === title) &&
    (expectedConfig === undefined || canonical(subject) === expectedConfig);
  return (document: API.DocumentDTO) => {
    const saved = document.nodes?.find((item) => item.id === nodeID);
    const current = client
      .getSnapshot()
      .document?.nodes.find((item) => item.id === nodeID);
    return (
      saved?.node_type === "subject" &&
      matches(saved.title, saved.config?.subject) &&
      current?.type === "subject" &&
      matches(current.title, current.serviceData?.config?.subject)
    );
  };
}
