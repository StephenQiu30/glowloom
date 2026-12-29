/** Isolated UI/API fixture; no provider or production service connection. */
import { lazy, Suspense, useState } from "react";
import { SpaceContext } from "../../src/components/spaces/space-context";
import { ConversationProvider } from "../../src/components/conversations/conversation-context";
import { ConversationSurface } from "./conversation-surfaces";
import { createRoot } from "react-dom/client";
import { ConversationWorkspace } from "../../src/components/conversations/conversation-workspace";
import { emptyPromptDraft } from "../../src/components/generation/prompt-document";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { Toaster } from "../../src/components/feedback/toaster";
import { setCSRFToken, setCreationScope } from "../../src/lib/request";
import "../../src/app/globals.css";
setCSRFToken("fixture-only");
setCreationScope("11111111-1111-4111-8111-111111111113");
const params = new URLSearchParams(location.search);
const journey = params.has("journey");
const welcome = params.has("welcome");
const mixed = params.has("mixed");
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const draft = emptyPromptDraft();
draft.document.content[0]!.content = [
  { type: "text", text: "请根据参考写一个分镜故事" },
];
for (let i = 1; i <= 2; i++) {
  const id = `reference-${i}`;
  draft.references.push({
    id,
    source: {
      kind: "media",
      sourceId: `11111111-1111-4111-8111-11111111112${i}`,
      sourceVersion: "1",
    },
    bindingGeneration: 1,
    mediaKind: "image",
    role: "reference_image",
    order: i - 1,
  });
  draft.labelState.allocations[id] = { labelKind: "image", ordinal: i };
}
draft.labelState.highWater.image = 2;
async function seedMixedHistory() {
  const seed = emptyPromptDraft();
  seed.document.content[0]!.content = [
    { type: "text", text: "为海边日落的香水广告想一个开场，先只给文字方案。" },
  ];
  const response = await fetch("/api/fixture/mixed", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ draft: seed, charges: params.has("charges") }),
  });
  if (!response.ok) throw new Error("无法准备隔离历史");
}
const Workbench = lazy(async () => {
  if (mixed) await seedMixedHistory();
  const { ConversationPage } =
    await import("../../src/components/conversations/conversation-page");
  const space = {
    id: "11111111-1111-4111-8111-111111111113",
    name: "隔离个人空间",
    kind: "personal",
    role: "owner",
    team_id: "",
    writable: true,
  };
  return {
    default: () => (
      <SpaceContext.Provider
        value={{
          selected: space,
          spaces: [space],
          pending: false,
          error: "",
          select: async () => {},
          refresh: async () => {},
        }}
      >
        <ConversationProvider>
          <main className="mx-auto flex h-dvh max-w-6xl flex-col px-3 pt-2 md:px-6">
            {journey && <JourneyControls />}
            <div className="min-h-0 flex-1">
              <ConversationPage
                sessionID={
                  mixed || params.has("history")
                    ? "11111111-1111-4111-8111-111111111115"
                    : undefined
                }
              />
            </div>
          </main>
        </ConversationProvider>
      </SpaceContext.Provider>
    ),
  };
});
function JourneyControls() {
  const [error, setError] = useState(false);
  return (
    <div
      aria-label="隔离事件"
      className="mb-3 flex shrink-0 flex-wrap items-center gap-2 text-xs text-muted-foreground"
    >
      <span>离线样例</span>
      {Object.entries({
        think: "思考",
        tools: "工具",
        question: "澄清",
        review: "计划",
        stream: "输出",
        complete: "完成",
        partial: "工具失败",
        failed: "失败",
      }).map(([phase, label]) => (
        <button
          key={phase}
          className="rounded-md border px-2 py-1"
          onClick={async () => {
            const result = await fetch("/api/fixture/conversation-phase", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ phase }),
            });
            setError(!result.ok);
          }}
        >
          {label}
        </button>
      ))}
      {error && <span role="alert">请先发送新消息或处理当前请求</span>}
    </div>
  );
}
function AuditControls() {
  return (
    <div className="mb-4 flex flex-wrap gap-2" aria-label="隔离测试状态控制">
      {["completed", "failed", "submitted"].map((outcome) => (
        <button
          key={outcome}
          className="rounded border px-3 py-2 text-xs"
          onClick={async () => {
            const response = await fetch("/api/fixture/conversation-outcome", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ outcome }),
            });
            if (!response.ok) return;
            const url = new URL(location.href);
            url.searchParams.set("history", "1");
            location.assign(url);
          }}
        >
          隔离切换：{outcome}
        </button>
      ))}
    </div>
  );
}
createRoot(document.getElementById("root")!, {
  onUncaughtError: (error) =>
    console.error(String(error), error instanceof Error ? error.stack : ""),
}).render(
  <TooltipProvider>
    <Toaster />
    {mixed || journey ? (
      <Suspense fallback="载入隔离对话…">
        <Workbench />
      </Suspense>
    ) : params.has("surface") ? (
      <ConversationSurface />
    ) : (
      <main className="mx-auto flex h-dvh max-w-6xl flex-col px-4 pt-4 pb-5">
        {!welcome && (
          <>
            <p className="mb-4 text-xs text-muted-foreground">
              隔离 fixture · 不调用真实生成服务
            </p>
            <AuditControls />
          </>
        )}
        <ConversationWorkspace
          ownerKey="fixture/space"
          projectID="11111111-1111-4111-8111-111111111114"
          sessionID={
            params.get("history")
              ? "11111111-1111-4111-8111-111111111115"
              : undefined
          }
          enabled
          initialDraft={welcome ? emptyPromptDraft() : draft}
          onChooseProject={() => {}}
        />
      </main>
    )}
  </TooltipProvider>,
);
