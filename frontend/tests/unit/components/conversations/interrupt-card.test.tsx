import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { InterruptCard } from "@/components/conversations/interrupt-card";

describe("InterruptCard (Design 58 Unified HITL)", () => {
  it("renders plan_review steps and submits edited steps via edit action", () => {
    const onRespond = jest.fn<(response: unknown) => void>();
    render(
      <InterruptCard
        interrupt={{
          id: "int-1",
          kind: "plan_review",
          status: "pending",
          title: "审阅多步创作计划",
          summary: "请确认要执行的步骤",
          allowedActions: ["approve", "edit", "reject_with_feedback", "cancel"],
          payload: {
            steps: [
              { stepId: "s1", title: "检索第1集设定", goal: "读取主角服装" },
              { stepId: "s2", title: "生成视频报价", goal: "5 秒竖屏视频" },
            ],
          },
        }}
        onRespond={onRespond}
      />,
    );

    expect(screen.getByText("执行计划审阅")).toBeTruthy();
    expect(screen.getByText("审阅多步创作计划")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "按修改续跑" }));
    expect(onRespond).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "edit",
        data: expect.objectContaining({
          steps: [
            { stepId: "s1", enabled: true, goal: "读取主角服装" },
            { stepId: "s2", enabled: true, goal: "5 秒竖屏视频" },
          ],
        }),
      }),
    );
  });

  it("supports reject_with_feedback flow without terminating the conversation", () => {
    const onRespond = jest.fn<(response: unknown) => void>();
    render(
      <InterruptCard
        interrupt={{
          id: "int-2",
          kind: "action_approval",
          status: "pending",
          title: "视频报价确认",
          allowedActions: ["approve", "reject_with_feedback", "cancel"],
          payload: { quoteSummary: "预估消耗 400 积分 · 5s 视频" },
        }}
        onRespond={onRespond}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "提意见重做" }));
    const textarea = screen.getByPlaceholderText(
      "例如：换成更快的模型，或只先生成前 2 个镜头",
    );
    fireEvent.change(textarea, { target: { value: "换成 fast 模型" } });
    fireEvent.click(screen.getByRole("button", { name: "提交建议重规划" }));

    expect(onRespond).toHaveBeenCalledWith({
      action: "reject_with_feedback",
      feedback: "换成 fast 模型",
    });
  });

  it("renders read-only terminal badge when interrupt is resolved", () => {
    render(
      <InterruptCard
        interrupt={{
          id: "int-3",
          kind: "clarification",
          status: "resolved",
          title: "补充目标集数",
          allowedActions: ["provide_input", "cancel"],
          resolutionAction: "provide_input",
        }}
        onRespond={jest.fn<(response: unknown) => void>()}
      />,
    );

    expect(screen.getByText("已处理 (provide_input)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "提交并继续" })).toBeNull();
  });

  it("submits a custom answer only for a field that permits it", () => {
    const onRespond = jest.fn<(response: unknown) => void>();
    render(
      <InterruptCard
        interrupt={{
          id: "int-4",
          kind: "clarification",
          status: "pending",
          title: "角色设定偏好",
          allowedActions: ["provide_input", "cancel"],
          schema: {
            fields: [
              {
                name: "sheetStyle",
                label: "角色设定使用哪种构图？",
                type: "select",
                required: true,
                allowCustomOption: true,
                options: [
                  {
                    value: "portrait",
                    label: "全身立绘",
                    description: "以单幅图呈现角色全身",
                  },
                  {
                    value: "three_view",
                    label: "角色三视图",
                    description: "呈现正面、侧面和背面",
                  },
                ],
              },
            ],
          },
        }}
        onRespond={onRespond}
      />,
    );

    expect(screen.getByRole("radio", { name: /全身立绘/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /角色三视图/ })).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "提交并继续" })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "添加选项" }));
    const customInput = screen.getByPlaceholderText("输入自定义选项");
    fireEvent.change(customInput, { target: { value: "水墨写意设定图" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    fireEvent.click(screen.getByRole("button", { name: "提交并继续" }));

    expect(onRespond).toHaveBeenCalledWith({
      action: "provide_input",
      data: { sheetStyle: "水墨写意设定图" },
    });
  });
});
