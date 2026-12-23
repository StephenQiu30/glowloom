import { directorFingerprint } from "@/components/canvas-editor/director/director-model.ts";
import { validateDirectorDocument } from "@/components/canvas-editor/director/director-workspaces.ts";

import type { CanvasEditorState } from "@/components/canvas-editor/lib/canvas-document-adapter.ts";

import { withNodeConfig } from "@/components/canvas/lib/canvas-node-projection";
export class DirectorEdits {
  constructor(
    private readonly host: {
      document: () => CanvasEditorState | null;
      editable: (state: CanvasEditorState) => boolean;
      commit: (state: CanvasEditorState) => void;
      epoch: () => string | null;
    },
  ) {}
  private drafts = new Map<string, API.DirectorConfig>();
  read = (nodeID: string) => {
    const draft = this.drafts.get(nodeID);
    return draft ? structuredClone(draft) : null;
  };
  retain = (nodeID: string, draft: API.DirectorConfig) => {
    this.drafts.set(nodeID, validateDirectorDocument(draft));
  };
  discard = (nodeID: string) => {
    this.drafts.delete(nodeID);
  };
  change = (
    nodeID: string,
    input: API.DirectorConfig,
    expected: API.DirectorConfig,
    epoch: string | null,
  ) => {
    const director = validateDirectorDocument(input);
    try {
      const graph = this.host.document(),
        node = graph?.nodes.find((item) => item.id === nodeID);
      if (
        !epoch ||
        this.host.epoch() !== epoch ||
        !graph ||
        node?.type !== "director" ||
        !node.serviceData?.config?.director ||
        !this.host.editable(graph)
      )
        throw new Error("导演场景当前不可编辑或已恢复到其他版本");
      if (
        directorFingerprint(node.serviceData.config.director) !==
        directorFingerprint(expected)
      )
        throw new Error("导演场景已由其他协作者修改，请检查后重试");
      if (directorFingerprint(director) !== directorFingerprint(expected)) {
        this.host.commit(withNodeConfig(graph, nodeID, { director }));
        if (
          directorFingerprint(
            this.host.document()?.nodes.find((item) => item.id === nodeID)
              ?.serviceData?.config?.director,
          ) !== directorFingerprint(director)
        )
          throw new Error("导演场景未能写入，请检查保存状态");
      }
      this.drafts.delete(nodeID);
    } catch (error) {
      this.drafts.set(nodeID, director);
      throw error;
    }
  };
}
