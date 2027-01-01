import type { Transaction } from "@tiptap/pm/state";
import type { Project } from "@/components/projects/project";
import type { Subject } from "@/components/subjects/contracts";
import type {
  ComposerCollaboration,
  ComposerSession,
} from "./composer-session";
import type { Task } from "./contracts";
import type { PromptDraft } from "./prompt-document";
import type {
  CanvasLinkedReferenceSource,
  CanvasReferenceSource,
  CanvasSubjectReferenceSource,
} from "./reference-source";

export type GenerationSeed = {
  creationType?: "image" | "video" | "audio" | "music" | "avatar" | "motion";
  composer?: PromptDraft;
  draftID?: string;
  canvasOwner?: CanvasComposerOwner;
  prompt: string;
  capability: "image" | "video" | "audio" | "text";
  source?: API.CanvasSource;
  project?: Project;
  reuse?: Task;
  draft?: {
    aspect_ratio: string;
    candidate_count: number;
    negative_prompt: string;
  };
  pickSubject?: boolean;
  subject?: Subject;
  reference?: { assetID: string; kind: "image" | "video" | "audio" };
};

export type CanvasComposerOwner = {
  preferredRatio?: string;
  compositionRatio?: (ratio: string) => void;
  styleControl?: import("react").ReactNode;
  readOnly?: boolean;
  taskIdentity?: string;
  contextKey: string;
  draft: PromptDraft;
  onChange: (draft: PromptDraft, transaction?: Transaction) => void;
  collaboration?: ComposerCollaboration;
  onSession?: (
    session: ComposerSession,
    initialDraft: PromptDraft,
  ) => (() => void) | void;
  // Opening the editor must not materialize an empty generation input.
  waitForNode?: () => Promise<void>;
  flush: (draft: PromptDraft) => Promise<API.InputSource>;
  onStartReferenceSelection?: () => void;
  referenceSources?: CanvasReferenceSource[];
  subjectSources?: CanvasSubjectReferenceSource[];
  onDisconnect?: (edgeID: string) => boolean;
  incomingSources?: CanvasLinkedReferenceSource[];
  onMotion?: () => void;
};
