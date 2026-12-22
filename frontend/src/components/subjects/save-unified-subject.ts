import { createSubject, getSubject, updateSubject } from "@/api/subjects";
import { RequestError } from "@/lib/request";
import {
  requireUnifiedSubject,
  type UnifiedSubject,
} from "./unified-contracts";

export type SubjectSaveOperation = {
  key: string;
  context: AbortSignal;
  body: API.SaveInput;
  id?: string;
  saved?: UnifiedSubject;
};

const versionFacts = (subject: UnifiedSubject) =>
  JSON.stringify([
    subject.name,
    subject.description,
    subject.type ?? null,
    [
      subject.primary,
      ...subject.references,
      ...(subject.voice ? [subject.voice.media] : []),
    ].map((media) => [
      media.binding_id,
      media.asset_id,
      media.asset_revision,
      media.kind,
      media.mime_type,
      media.file_name,
      media.duration_ms ?? null,
      media.width ?? null,
      media.height ?? null,
    ]),
    subject.references.length,
    subject.voice?.name ?? null,
  ]);

// Retry the same command after an uncertain receipt. When the write was
// confirmed, retry only the read that verifies the immutable version.
export async function saveUnifiedSubject(
  op: SubjectSaveOperation,
  scopeID: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
) {
  if (!isCurrent() || op.context.aborted) return;
  if (!op.saved) {
    const options = {
      headers: { "Idempotency-Key": op.key },
      signal,
    };
    const receipt = op.id
      ? await updateSubject({ id: op.id }, op.body, options)
      : await createSubject(op.body, options);
    if (!isCurrent()) return;
    const saved = requireUnifiedSubject(receipt, scopeID, op.id);
    const expectedReferences = op.body.references ?? [];
    if (
      saved.revision !== (op.body.expected_revision ?? 0) + 1 ||
      saved.name !== op.body.name ||
      saved.description !== op.body.description ||
      (saved.type ?? "") !== (op.body.type ?? "") ||
      saved.primary.asset_id !== op.body.primary?.asset_id ||
      saved.references.length !== expectedReferences.length ||
      saved.references.some(
        (m, index) => m.asset_id !== expectedReferences[index].asset_id,
      ) ||
      (saved.voice?.media.asset_id ?? null) !==
        (op.body.voice?.asset_id ?? null) ||
      (saved.voice?.name ?? null) !== (op.body.voice?.name ?? null)
    )
      throw new RequestError("invalid_receipt");
    op.saved = saved;
  }
  const saved = op.saved;
  const result = requireUnifiedSubject(
    await getSubject({ id: saved.id }, { signal }),
    scopeID,
    saved.id,
  );
  if (
    result.revision < saved.revision ||
    (result.revision === saved.revision &&
      (result.version_id !== saved.version_id ||
        versionFacts(result) !== versionFacts(saved)))
  )
    throw new RequestError("invalid_receipt");
  if (isCurrent()) return result;
}
