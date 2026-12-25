import type {
  Api,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  ImageContent,
  Message,
  Model,
  SimpleStreamOptions,
  TextContent,
  ToolResultMessage,
  TranscriptContext,
} from '@earendil-works/pi-ai';
import {defineDoc, type ToolExecutionMode} from '@earendil-works/pi-durable';

/**
 * Durable session-scoped map linking external Glowloom `sessionId` UUIDs to
 * internal Pi Durable `ConversationId`s so conversations survive restarts.
 */
export const SessionIndexDoc = defineDoc<{
  byKey: Record<string, number>;
}>({
  kind: 'glowloom.session-index',
  version: 1,
  scope: 'session',
  initial: () => ({byKey: {}}),
  checkpointWhen: () => false,
});

export type StreamFn = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

export interface AgentToolResult<TDetails = unknown> {
  content: (TextContent | ImageContent)[];
  details: TDetails;
  isError?: boolean;
}

export type AgentToolUpdateCallback<TDetails = unknown> = (
  partialResult: AgentToolResult<TDetails>,
) => void;

export interface AgentTool<TDetails = unknown> {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  executionMode?: ToolExecutionMode;
  execute: (
    toolCallId: string,
    params: unknown,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>,
  ) => Promise<AgentToolResult<TDetails>>;
}

export type AgentEvent =
  | {type: 'agent_start'}
  | {type: 'agent_end'; messages: Message[]}
  | {type: 'turn_start'}
  | {type: 'turn_end'; message: Message; toolResults: ToolResultMessage[]}
  | {type: 'message_start'; message: Message}
  | {
      type: 'message_update';
      message: Message;
      assistantMessageEvent: AssistantMessageEvent;
    }
  | {type: 'message_end'; message: Message}
  | {
      type: 'tool_execution_start';
      toolCallId: string;
      toolName: string;
      args: unknown;
    }
  | {
      type: 'tool_execution_update';
      toolCallId: string;
      toolName: string;
      args: unknown;
      partialResult: AgentToolResult;
    }
  | {
      type: 'tool_execution_end';
      toolCallId: string;
      toolName: string;
      result: unknown;
      isError: boolean;
      durationMs?: number;
    };
