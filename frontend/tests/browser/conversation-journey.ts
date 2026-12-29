// Manual controls for the isolated Vite server. Exercise real SSE decoding,
// input receipts, interaction reloads and the committed page without a vendor.
import type { ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";

type Run = {
  root_run_id: string;
  events: unknown[];
  snapshot_cursor: string;
  state: { status: string; execution_revision: number };
  messages_page: { items: unknown[]; through: string };
};

const replyText =
  "让观众先听见潮声，再看见香水。\n\n**第一镜 · 0–2 秒**  \n一缕琥珀色的光落在湿沙上，海水退去，留下一圈细密的气泡。\n\n**第二镜 · 2–5 秒**  \n镜头沿着光线缓慢抬起，露出逆光的瓶身。夕阳刚好落在瓶盖边缘。";
const intro = "我先看看参考里的光线和构图。";

export function conversationJourney(run: Run) {
  const attempt = randomUUID(),
    toolMessage = randomUUID(),
    answer = randomUUID();
  const budget = { context_id: attempt, available_input_tokens: 1038336 };
  const viewers = new Set<ServerResponse>();
  const inputs = new Set<string>();
  let question: API.RunInteraction | undefined;
  let serial = 0,
    thinking = false,
    tools = false,
    writing = false,
    written = 0;
  function push(
    event: string,
    payload: Record<string, unknown>,
    durable = false,
  ) {
    const data = { root_run_id: run.root_run_id, ...payload };
    const id = durable
      ? run.state.execution_revision + ":" + (++serial + 1)
      : "ephemeral:" + attempt + ":" + ++serial;
    if (durable) {
      run.snapshot_cursor = id;
      run.messages_page.through = id;
      run.events.push({ event_type: event, payload: data, sequence: id });
    }
    for (const target of viewers)
      target.write(
        "id: " +
          id +
          "\nevent: " +
          event +
          "\ndata: " +
          JSON.stringify(data) +
          "\n\n",
      );
  }
  function text(message_id: string, delta: string, offset = 0) {
    push("assistant.text.delta", {
      attempt,
      message_id,
      delta,
      content_index: 0,
      offset,
    });
  }
  function tool(event: string, failed = false) {
    for (const [i, name] of [
      "media_reference_inspect",
      "catalog_models",
    ].entries()) {
      push(event, {
        attempt,
        message_id: toolMessage,
        tool_call_id: String(i),
        tool_name: "glowloom_" + name,
        is_error: failed && i === 1,
      });
    }
  }
  function step(phase: string) {
    if (run.state.status !== "running" || question?.status === "pending")
      return false;
    if (phase === "partial" && (!tools || writing)) return false;
    if (!run.events.length) push("run.input.opened", { attempt }, true);
    if (thinking) {
      push("assistant.reasoning.end", { attempt, message_id: toolMessage });
      thinking = false;
    }
    if (phase === "think" && !tools && !writing) {
      thinking = true;
      push(
        "context.usage",
        {
          ...budget,
          phase: "assembled",
          source: "estimate",
          estimated_input_tokens: 4211,
        },
        true,
      );
      push("assistant.reasoning.start", { attempt, message_id: toolMessage });
    } else if (phase === "tools" && !tools && !writing) {
      tools = true;
      text(toolMessage, intro);
      tool("tool.started");
    } else if ((phase === "question" || phase === "review") && !writing) {
      question = {
        id: randomUUID(),
        run_id: run.root_run_id,
        status: "pending",
        ...(phase === "question"
          ? {
              kind: "clarification",
              title: "第二镜想用固定机位，还是缓慢推近？",
              steps: [],
              allowed_actions: ["provide_input", "cancel"],
            }
          : {
              kind: "plan_review",
              title: "海边日落 · 两镜分镜",
              steps: [
                { step_id: "shot", title: "拆分两个镜头", can_omit: false },
                {
                  step_id: "audio",
                  title: "为每个镜头补充环境音建议",
                  can_omit: true,
                },
              ],
              allowed_actions: [
                "approve",
                "edit",
                "reject_with_feedback",
                "cancel",
              ],
            }),
        expires_at: new Date(Date.now() + 3600000).toISOString(),
      };
      push("interaction.requested", { interaction_id: question.id }, true);
    } else if (phase === "failed") {
      run.state.status = "failed";
      push("run.failed", {}, true);
    } else if (["stream", "complete", "partial"].includes(phase)) {
      if (!writing) {
        writing = true;
        if (tools) tool("tool.completed", phase === "partial");
        if (inputs.size)
          push(
            "run.input.included",
            { attempt, message_id: answer, request_ids: [...inputs] },
            true,
          );
      }
      if (phase === "stream") {
        // Each click releases just one section. Hold the final sentence and
        // durable message until the browser has inspected the real DOM.
        const until = [
          replyText.indexOf("\n"),
          replyText.indexOf("**第二镜"),
          replyText.indexOf("夕阳"),
        ].find((end) => end > written);
        if (until) {
          for (const delta of replyText.slice(written, until)) {
            text(answer, delta, written);
            written += delta.length;
          }
        }
        return true;
      }
      push("run.input.closed", { attempt }, true);
      const items = tools
        ? [
            {
              messageId: toolMessage,
              stop: "toolUse",
              text: intro,
              tools: [
                { name: "glowloom_media_reference_inspect", isError: false },
                {
                  name: "glowloom_catalog_models",
                  isError: phase === "partial",
                },
              ],
            },
            { messageId: answer, stop: "stop" },
          ]
        : [{ messageId: answer, stop: "stop" }];
      push(
        "context.usage",
        {
          ...budget,
          phase: "answer",
          source: "provider_usage",
          input_tokens: 3939,
          output_tokens: 1010,
          cache_read_tokens: 800,
          history_turns: run.state.execution_revision > 1 ? 1 : 0,
        },
        true,
      );
      run.state.status = "completed";
      run.messages_page.items = [
        {
          message_id: answer,
          run_id: run.root_run_id,
          conversation_id: 1,
          sequence: run.state.execution_revision + ":" + (serial + 2),
          part_index: 0,
          kind: "assistant",
          content: replyText,
        },
      ];
      push("run.completed", { pi_turns: { version: 1, items } }, true);
    } else return false;
    return true;
  }

  return {
    watch(target: ServerResponse) {
      viewers.add(target);
      target.on("close", () => viewers.delete(target));
    },
    step,
    stopWriting() {
      if (!written || run.state.status !== "running") return false;
      run.state.status = "cancelled";
      push("run.cancelled", { action: "stop" }, true);
      text(answer, "停止后迟到的文字", written);
      return true;
    },
    input(body: Record<string, unknown>) {
      if (
        body.attempt !== attempt ||
        run.state.status !== "running" ||
        typeof body.request_id !== "string"
      )
        return;
      if (!inputs.has(body.request_id)) {
        inputs.add(body.request_id);
        push("run.input.queued", body, true);
      }
      return {
        run_id: run.root_run_id,
        request_id: body.request_id,
        attempt,
        sequence: serial,
      };
    },
    interaction(body?: Record<string, unknown>) {
      if (!body) return question;
      if (
        !question ||
        body.interaction_id !== question.id ||
        question.status !== "pending" ||
        !question.allowed_actions.includes(String(body.action))
      )
        return;
      question = {
        ...question,
        status: "resolved",
        decision_id: String(body.decision_id),
        resolution_action: String(body.action),
        allowed_actions: [],
      };
      push(
        "interaction.resolved",
        { interaction_id: question.id, action: body.action },
        true,
      );
      if (body.action === "cancel") {
        run.state.status = "cancelled";
        push("run.cancelled", {}, true);
      }
      return question;
    },
  };
}
