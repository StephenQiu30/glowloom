/** Production views with local receipts only. Use conversations.html?surface=image|video|audio|canvas|approval. */
import { useState, type CSSProperties } from "react";
import { ConversationDirectComposer } from "@/components/conversations/conversation-direct-composer";
import { ConversationActivity } from "@/components/conversations/conversation-activity";
import { RunInteractionCard } from "@/components/conversations/run-interaction-card";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { TaskDetail } from "@/components/generation/task-detail";
import type { CreationType } from "@/components/generation/creation-types";
import { CreationTypeSelect } from "@/components/generation/creation-type-select";
import { type PromptDraft } from "@/components/generation/prompt-document";
import { CanvasConversationPanel } from "@/components/canvas/assistant/canvas-conversation-panel";
import {
  CANVAS_MIN_STAGE_WIDTH,
  CONVERSATION_INSET,
} from "@/components/canvas-editor/lib/canvas-work-area";
import { installDevelopmentTransport } from "@/lib/development-transport";
import "@/components/canvas/assistant/canvas-conversation.css";

const surface = new URLSearchParams(location.search).get("surface");
const pid = "11111111-1111-4111-8111-111111111114";
const operation = "55555555-5555-4555-8555-555555555555";
const assets = [
  "44444444-4444-4444-8444-444444444444",
  "77777777-7777-4777-8777-777777777777",
];
const kind = surface === "video" || surface === "audio" ? surface : "image";
const outputs = assets.slice(0, kind === "image" ? 2 : 1);
const steps = [
  { step_id: "1", title: "整理镜头参考", can_omit: false },
  { step_id: "2", title: "生成镜头备选", can_omit: true },
];

if (surface && surface !== "canvas") {
  installDevelopmentTransport({
    matches: (path) => path === "/tests/browser/conversations.html",
    async request(url, options) {
      if (url.includes("/operations/"))
        return {
          id: operation,
          project_id: pid,
          status: "completed",
          capability: kind + ".generate",
          output_count: outputs.length,
          inputs: [
            { role: "prompt", text: "雨后城市的蓝调时刻，街灯倒映在水面上。" },
          ],
          params: kind === "video" ? { aspect_ratio: "16:9" } : {},
          outputs: outputs
            .map((id, sequence) => ({
              id,
              kind,
              sequence,
              moderation_status: "passed",
              media_asset_id: id,
              media_asset_revision: 1,
            }))
            .reverse(),
        };
      if (url.endsWith("/preview")) {
        const id = outputs.find((asset) => url.includes(asset));
        const path =
          kind === "image"
            ? "/design/reference/" +
              (id === assets[0] ? "moonlight-whale" : "amber-perfume") +
              ".png"
            : "/tests/browser/fixtures/generation-result." +
              (kind === "video" ? "mp4" : "wav");
        return {
          asset: { id, project_id: pid, revision: 1, kind },
          url: new URL(path, location.origin).href,
          expires_at: new Date(Date.now() + 60000).toISOString(),
        };
      }
      if (url.endsWith("/interaction")) {
        const answer = options.data as API.InteractionAnswer | undefined;
        return {
          id: "ask",
          run_id: "run",
          title: "是否继续下一步？",
          kind: "plan_review",
          steps,
          expires_at: new Date(Date.now() + 60000).toISOString(),
          ...(answer
            ? {
                status: "resolved",
                decision_id: answer.decision_id,
                resolution_action: answer.action,
                allowed_actions: [],
              }
            : {
                status: "pending",
                allowed_actions: [
                  "approve",
                  "cancel",
                  "reject_with_feedback",
                  "edit",
                ],
              }),
        };
      }
      throw new Error("Unexpected fixture request " + url);
    },
  });
}

export function ConversationSurface() {
  const [mode, setMode] = useState<Exclude<CreationType, "agent">>(kind);
  const [draft, setDraft] = useState<PromptDraft>();
  const [selected, setSelected] = useState("");
  const [width, setWidth] = useState(400);
  const [open, setOpen] = useState(true);
  if (surface === "canvas")
    return (
      <main
        className="canvas-workspace relative h-dvh"
        data-conversation-open={open || undefined}
        style={
          {
            "--canvas-conversation-width": width + "px",
            "--canvas-conversation-inset": CONVERSATION_INSET + "px",
            "--canvas-min-stage-width": CANVAS_MIN_STAGE_WIDTH + "px",
          } as CSSProperties
        }
      >
        <CanvasConversationPanel
          actorID="11111111-1111-4111-8111-111111111111"
          projectID={pid}
          canvasID="11111111-1111-4111-8111-111111111154"
          scopeID="11111111-1111-4111-8111-111111111113"
          contextIDs={[]}
          writable
          open={open}
          width={width}
          onWidthChange={setWidth}
          onClose={() => setOpen(false)}
        />
      </main>
    );
  return (
    <main
      data-generation-workspace={surface !== "approval" || undefined}
      className={
        surface === "approval"
          ? "mx-auto flex min-h-dvh max-w-3xl flex-col gap-4 p-4"
          : "flex h-dvh min-h-0 min-w-0 flex-col"
      }
    >
      {surface === "approval" ? (
        <>
          <ConversationActivity
            state={{ status: "waiting_approval", execution_revision: 1 }}
            status="等待确认"
            waiting
            hasAction
            taskPlan={{
              plan_id: "plan",
              version: 1,
              replan_count: 0,
              steps: steps.map((step, index) => ({
                ...step,
                kind: "text",
                role: "art",
                depends_on: [],
                status: index === 0 ? "completed" : "waiting_approval",
              })),
            }}
            stopping={false}
            hasReply={false}
            episode={false}
          />
          <RunInteractionCard
            projectID={pid}
            sessionID="session"
            runID="run"
            interactionID="ask"
            reload={async () => {}}
            disabled={false}
          />
        </>
      ) : (
        <>
          <MessageScrollerProvider autoScroll defaultScrollPosition="end">
            <MessageScroller className="flex-1">
              <MessageScrollerViewport
                aria-label="生成对话"
                className="px-2 sm:px-4"
              >
                <MessageScrollerContent className="mx-auto w-full max-w-(--conversation-column) gap-7 py-5">
                  <MessageScrollerItem messageId={operation} scrollAnchor>
                    <TaskDetail
                      projectID={pid}
                      id={operation}
                      resultActions
                      presentation="workspace"
                      onReference={async (asset, _, revision) =>
                        setSelected(asset + "/" + revision)
                      }
                    />
                    <output aria-label="采用的参考">{selected}</output>
                  </MessageScrollerItem>
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton className="pointer-coarse:size-11" />
            </MessageScroller>
          </MessageScrollerProvider>
          <div className="mx-auto w-full max-w-[calc(var(--conversation-column)+1rem)] shrink-0 px-2 pt-2 pb-3 sm:max-w-[calc(var(--conversation-column)+2rem)] sm:px-4">
            <ConversationDirectComposer
              key={mode}
              contextKey={pid + "/" + mode}
              type={mode}
              project={null}
              draft={draft}
              onChange={setDraft}
              onDraftReady={() => {}}
              onLock={() => {}}
              onCloseGuard={() => {}}
              onChooseProject={() => setSelected("选择项目")}
              typeControl={
                <CreationTypeSelect
                  value={mode}
                  onChange={(value) => {
                    if (value === "agent") return;
                    setDraft(undefined);
                    setMode(value);
                  }}
                />
              }
            />
          </div>
        </>
      )}
    </main>
  );
}
