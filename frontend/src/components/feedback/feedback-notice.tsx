"use client";

import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import type { Action } from "sonner";
import { Button } from "@/components/ui/button";
import { FeedbackToast } from "./feedback-toast";
import { FeedbackAlert } from "./feedback-alert";

export function FeedbackNotice({
  message,
  description,
  tone = "info",
  action,
  inline = false,
}: {
  message: string;
  description?: string;
  tone?: "info" | "error";
  action: Action;
  inline?: boolean;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (inline)
    return (
      <div
        role={tone === "error" ? "alert" : "status"}
        className="flex items-center gap-2 border-t px-2 pt-2 text-xs text-muted-foreground"
      >
        <div className="min-w-0 flex-1 break-words">
          {message}
          {description && <Typeset>{description}</Typeset>}
        </div>
        <Button size="sm" variant="ghost" onClick={action.onClick}>
          {action.label}
        </Button>
      </div>
    );
  return dismissed ? (
    <FeedbackAlert
      title={message}
      description={description}
      tone={tone}
      actions={
        <Button
          variant="outline"
          size="sm"
          data-size="feedback"
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      }
    />
  ) : (
    <FeedbackToast
      message={message}
      tone={tone}
      action={{
        ...action,
        onClick: (event) => {
          setDismissed(true);
          action.onClick(event);
        },
      }}
      onDismiss={() => setDismissed(true)}
    />
  );
}
