"use client";

import { useCallback, useState } from "react";
import type { ConversationCanvasSceneSync } from "@/components/conversations/conversation-state";

type Target = {
  base?: string;
  nodeID: string;
  focusRequest?: string;
  createdNodeIDs?: string[];
  automatic?: boolean;
};

type Follow = { paused: boolean; target?: Target; latest?: Target };

// The room owns one camera. A delivery is still available for an explicit jump
// while the user is navigating, even if the conversation dock is closed.
export function useCanvasSceneFocus(
  canvasID: string,
  initialNodeID?: string,
  projectFocus?: { nodeID: string; request: string; automatic: boolean },
  active = true,
) {
  const [follow, setFollow] = useState<Follow>({ paused: false });
  // The room remains mounted in the asset list. Consume the old navigation
  // request on exit so mounting the editor again only restores its viewport.
  // Keep the last delivery for an explicit "resume" action.
  if (!active && follow.target)
    setFollow({ paused: follow.paused, latest: follow.latest });
  const pause = useCallback(() => {
    setFollow((current) =>
      current.paused ? current : { ...current, paused: true },
    );
  }, []);
  const locate = useCallback((target: Target) => {
    setFollow((current) => ({ ...current, target }));
  }, []);
  const onScene = useCallback(
    (scene: ConversationCanvasSceneSync) => {
      if (scene.canvasId !== canvasID || !scene.focusNodeId) return;
      const latest: Target = {
        base: initialNodeID,
        nodeID: scene.focusNodeId,
        focusRequest: scene.focusRequest,
        automatic: !scene.focusRequest,
        createdNodeIDs:
          scene.focusRequest && !scene.frameAll
            ? undefined
            : scene.createdNodeIds,
      };
      // Read the pause and receipt in one update. They can arrive before React
      // commits the first pointer frame, in either order.
      setFollow((current) => ({
        ...current,
        latest,
        target: current.paused && latest.automatic ? current.target : latest,
      }));
    },
    [canvasID, initialNodeID],
  );
  const resume = useCallback(() => {
    const focusRequest = crypto.randomUUID();
    setFollow((current) => {
      if (!current.latest || current.latest.base !== initialNodeID)
        return current;
      return {
        ...current,
        paused: false,
        target: { ...current.latest, focusRequest },
      };
    });
  }, [initialNodeID]);
  const local =
    follow.target?.base === initialNodeID ? follow.target : undefined;
  const nodeID = local?.nodeID ?? initialNodeID;
  const project =
    !local && projectFocus?.nodeID === nodeID ? projectFocus : undefined;
  const skip = follow.paused && (local?.automatic || project?.automatic);
  return {
    pause,
    resume,
    locate,
    onScene,
    paused: follow.paused,
    hasLatest: !!follow.latest && follow.latest.base === initialNodeID,
    nodeID: skip ? undefined : nodeID,
    focusRequest: skip ? undefined : (local?.focusRequest ?? project?.request),
    createdNodeIDs: skip ? undefined : local?.createdNodeIDs,
    project: skip ? undefined : project,
  };
}
