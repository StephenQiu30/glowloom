"use client";
import { Typeset } from "@/components/ui/typeset";
import { useState } from "react";
import useSWR, { SWRConfig } from "swr";
import { listAgentSessions } from "@/api/agent";
import { ProjectPicker } from "@/components/projects/project-picker";
import { isProjectID, type Project } from "@/components/projects/project";
import { ConversationWorkspace } from "@/components/conversations/conversation-workspace";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { readErrorMessage } from "@/lib/read-error";
import { ProductBriefs } from "./product-briefs";
import { useBriefs } from "./product";

export function ProductAd({
  actor,
  scope,
  close,
}: {
  actor: string;
  scope: string;
  close: () => void;
}) {
  const [project, setProject] = useState<Project | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [locked, setLocked] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !locked) close();
      }}
    >
      <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col gap-3 overflow-y-auto sm:max-w-4xl">
        <DialogTitle>商品短片</DialogTitle>
        <DialogDescription className="sr-only">
          选择项目和核准的商品版本，制作三镜分镜或核对广告卖点。
        </DialogDescription>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ProjectPicker
            compact
            disabled={locked}
            value={project}
            open={choosing}
            onOpenChange={setChoosing}
            onChange={setProject}
          />
          {!project && (
            <Typeset as="span" variant="muted">
              请选择创作项目
            </Typeset>
          )}
        </div>
        {project && (
          <SWRConfig
            key={actor + "/" + scope + "/" + project.id}
            value={{ provider: () => new Map() }}
          >
            <ProductWorkspace
              project={project}
              actor={actor}
              scope={scope}
              chooseProject={() => setChoosing(true)}
              locked={locked}
              onLock={setLocked}
            />
          </SWRConfig>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProductWorkspace({
  project,
  actor,
  scope,
  chooseProject,
  locked,
  onLock,
}: {
  project: Project;
  actor: string;
  scope: string;
  chooseProject: () => void;
  locked: boolean;
  onLock: (v: boolean) => void;
}) {
  const owner = actor + "/" + scope;
  const pid = project.id;
  const [id, choose] = useState("");
  const [skill, setSkill] = useState("product-storyboard");
  const [session, setSession] = useState("");
  const [cursor, setCursor] = useState<string>();
  const items = useBriefs(owner, pid);
  const current = items.data?.find((b) => b.id === id && !b.unavailable);
  const history = useSWR(
    current ? [owner, pid, "product-history", cursor] : null,
    () => listAgentSessions({ pid, limit: 20, cursor }),
  );
  const choices =
    history.data?.items?.filter(
      (s) =>
        s.actor_id === actor &&
        s.scope_id === scope &&
        s.project_id === pid &&
        s.canvas_id === project.canvas_id &&
        isProjectID(s.id),
    ) ?? [];
  const ready = current && !items.error && isProjectID(project.canvas_id);
  return (
    <div className="grid min-h-0 min-w-0 gap-4 md:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
      <div className="grid min-w-0 content-start gap-4 md:max-h-[65dvh] md:overflow-y-auto md:pr-2">
        <ProductBriefs
          owner={owner}
          pid={pid}
          chosen={id}
          choose={(v) => {
            choose(v);
            setSession("");
          }}
          disabled={locked}
        />
        {ready && (
          <>
            <OptionSelect
              label="商品任务"
              value={skill}
              options={[
                { value: "product-storyboard", label: "制作三镜分镜" },
                { value: "product-claims", label: "核对商品卖点" },
              ]}
              disabled={locked}
              onValueChange={(v) => {
                setSkill(v);
                setSession("");
              }}
            />
            <div className="flex min-w-0 flex-wrap gap-1">
              <OptionSelect
                label="画布对话"
                disabled={locked}
                value={session}
                options={[
                  { value: "", label: "新建对话" },
                  ...(session && !choices.some((s) => s.id === session)
                    ? [{ value: session, label: "当前对话" }]
                    : []),
                  ...choices.map((s) => ({
                    value: s.id,
                    label: s.title || "未命名对话",
                  })),
                ]}
                onValueChange={setSession}
              />
              {cursor && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setCursor(undefined)}
                >
                  最新对话
                </Button>
              )}
              {history.data?.next_cursor && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setCursor(history.data?.next_cursor)}
                >
                  更多对话
                </Button>
              )}
              {history.error && (
                <Typeset role="alert">
                  {readErrorMessage(history.error)}
                </Typeset>
              )}
            </div>
          </>
        )}
      </div>
      {ready ? (
        <div className="flex h-[min(64dvh,42rem)] min-w-0 flex-col">
          <ConversationWorkspace
            key={[pid, id, skill, session].join("/")}
            ownerKey={owner}
            projectID={pid}
            canvasID={project.canvas_id!}
            creativeBriefID={id}
            requiredPackage={skill}
            sessionID={session || undefined}
            enabled
            panel
            panelEmptyMessage={
              skill === "product-storyboard"
                ? "描述想展示的使用情境，第二镜将展示所选包装。"
                : "输入需要逐条核对的广告文案。"
            }
            onChooseProject={chooseProject}
            onLock={onLock}
            onAccepted={(sid) => {
              setSession(sid);
              void history.mutate();
            }}
          />
        </div>
      ) : (
        <Typeset variant="muted" className="m-auto">
          {!project.canvas_id
            ? "请选择已有画布的项目。"
            : "选定商品版本后，可以制作三镜分镜或核对卖点。"}
        </Typeset>
      )}
    </div>
  );
}
