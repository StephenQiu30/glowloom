import type {
  RunInput,
  RunInputTarget,
} from '@/modules/session/run-input.types.js';
import type {
  UserPreferenceView,
  UpsertUserPreferenceInput,
} from '@/modules/context/user-preference.service.js';
export type {UserPreferenceView, UpsertUserPreferenceInput};
import type {RunStatus} from '@/modules/session/run-status.types.js';
import type {BuiltinSkill} from '@/modules/skill/skill-catalog.service.js';

export interface Identity {
  actorId: string;
  orgId?: string;
  scopeId?: string;
  projectId: string;
}

export interface RunEvent {
  id: string;
  seq: number;
  runId: string;
  event: string;
  data: Record<string, unknown>;
}

export interface SessionView {
  id: string;
  request_id?: string;
  actor_id: string;
  org_id: string;
  scope_id: string;
  project_id: string;
  canvas_id?: string;
  title: string;
  execution_revision: number;
  pinned: boolean;
  archived_at?: string;
  created_at: string;
  last_input_at?: string;
  run?: RunView;
}

export interface PublicMessageView {
  message_id: string;
  run_id: string;
  conversation_id: number;
  sequence: string;
  part_index: number;
  kind: string;
  content: string;
}

export interface RunView {
  root_run_id: string;
  session_id: string;
  submission_id: string;
  goal: string;
  input?: Record<string, unknown>;
  retry_of_run_id?: string;
  manifest: Record<string, unknown>;
  execution_available: boolean;
  state: {
    status: RunStatus;
    execution_revision: number;
    workflow_run_id?: string;
    authorization_revision?: number;
    proposal?: Record<string, unknown>;
    error_code?: string;
    failure?: {code: string};
  };
  snapshot_cursor: string;
  messages_page: {
    items: PublicMessageView[];
    next_cursor?: string;
    through: string;
  };
  events: Array<{
    event_type: string;
    payload: Record<string, unknown>;
  }>;
}

export interface CreateSessionInput {
  identity: Identity;
  requestId: string;
  title: string;
  canvasId?: string;
}

export interface AttachOperationInput {
  identity: Identity;
  sessionId?: string;
  operationId: string;
  creationType: 'image' | 'video' | 'music' | 'audio' | 'avatar' | 'motion';
  acceptedAt: string;
  title: string;
}

export interface ConversationPage {
  items: Array<Record<string, unknown>>;
  timeline?: {id: string; kind: string; created_at: string}[];
  next_cursor?: string;
}

export interface UpdateSessionInput {
  identity: Identity;
  sessionId: string;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  verifiedOperationCount?: number;
}

export interface StartRunInput {
  identity: Identity;
  sessionId: string;
  requestId: string;
  goal: string;
  contentHash?: string;
  manifest: Record<string, unknown>;
  input?: Record<string, unknown>;
  retryOfRunId?: string;
  expectedExecutionRevision: number;
  budgetMicros?: number;
  traceparent?: string;
}

export interface ApplyDecisionInput {
  identity: Identity;
  runId: string;
  decisionId: string;
  authorizationRevision: number;
  action: string;
  payload: Record<string, unknown>;
}

import type {
  InteractionScope,
  InteractionResponse,
  InteractionView,
} from '@/modules/hitl/hitl-interaction.helper.js';
export interface AgentApplication {
  submitRunInput?(
    scope: InteractionScope,
    input: RunInput,
    replayOnly: boolean,
  ): Promise<number>;
  withdrawRunInput?(
    scope: InteractionScope,
    input: RunInputTarget,
    replayOnly: boolean,
  ): Promise<number>;
  runInteraction?(
    scope: InteractionScope,
    response?: InteractionResponse,
  ): Promise<InteractionView>;
  ready(): Promise<boolean>;
  listBuiltinSkills(projectId?: string): Promise<BuiltinSkill[]>;
  createSession(input: CreateSessionInput): Promise<SessionView>;
  listHistory(
    identity: Required<Pick<Identity, 'actorId' | 'orgId' | 'scopeId'>>,
    limit?: number,
    cursor?: string,
  ): Promise<{items: SessionView[]; next_cursor?: string}>;
  listSessions(
    identity: Identity,
    limit?: number,
    cursor?: string,
  ): Promise<{items: SessionView[]; next_cursor?: string}>;
  getSession(identity: Identity, sessionId: string): Promise<SessionView>;
  updateSession(input: UpdateSessionInput): Promise<SessionView>;
  startRun(input: StartRunInput): Promise<Record<string, unknown>>;
  listOperationIds?(
    identity: Identity,
    sessionId: string,
    cursor?: string,
  ): Promise<{items: string[]; next_cursor?: string}>;
  attachOperation?(input: AttachOperationInput): Promise<SessionView>;
  listRuns(
    identity: Identity,
    sessionId: string,
    limit?: number,
    cursor?: string,
    includeOperations?: boolean,
  ): Promise<ConversationPage>;
  getRun(identity: Identity, runId: string): Promise<RunView>;
  getCurrentSubmission(
    identity: Identity,
    sessionId: string,
  ): Promise<Record<string, unknown>>;
  getSubmission(
    identity: Identity,
    sessionId: string,
    requestId: string,
  ): Promise<Record<string, unknown>>;
  listMessages(
    identity: Identity,
    runId: string,
    limit?: number,
    before?: string,
    through?: string,
  ): Promise<{
    items: PublicMessageView[];
    next_cursor?: string;
    through: string;
  }>;
  getMessage(
    identity: Identity,
    runId: string,
    messageId: string,
  ): Promise<PublicMessageView>;
  applyDecision(input: ApplyDecisionInput): Promise<Record<string, unknown>>;
  listRunEventsAfter(
    identity: Identity,
    runId: string,
    lastEventId?: string,
  ): Promise<{events: RunEvent[]; terminal: boolean}>;
  subscribeRunEvents(
    runId: string,
    handler: (event: RunEvent) => void,
  ): () => void;
  listUserPreferences(identity: Identity): Promise<{
    actor_preferences: UserPreferenceView[];
    project_preferences: UserPreferenceView[];
  }>;
  upsertUserPreference(
    identity: Identity,
    input: UpsertUserPreferenceInput,
  ): Promise<{preference: UserPreferenceView}>;
  deleteUserPreference(
    identity: Identity,
    preferenceId: string,
    expectedUpdatedAt?: string,
  ): Promise<{deleted: boolean; id: string}>;
  startRecovery(): void;
  stopRecovery(): Promise<void>;
}
