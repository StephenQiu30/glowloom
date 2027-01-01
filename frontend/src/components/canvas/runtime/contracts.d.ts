declare namespace CanvasContract {
  type AccountVO = {
    id?: number | string;
    userAccount?: string;
    userName?: string;
    userAvatar?: string;
    userProfile?: string;
    userEmail?: string;
    userPhone?: string;
    userRole?: string;
    revision?: number | string;
    actions?: string[];
    createdAt?: string;
    updatedAt?: string;
    userCoverFileId?: string;
  };

  type BrowserSessionVO = {
    csrfToken?: string;
    account?: AccountVO;
  };

  type CanvasAgentConfigurationDTO = {
    profile: string;
    goal: string;
    maxRounds: number;
    maxTools: number;
    parallelism: number;
  };

  type CanvasOutputSelectionDTO = {
    mode: string;
    index?: number;
    /** 已注册结构化结果的顶层字段；为空时读取原摘要 */
    field?: string;
  };

  type CanvasBindingDTO = {
    kind: string;
    referenceKey?: string;
    selection?: CanvasOutputSelectionDTO;
  };

  type CanvasDocumentConnectionDTO = {
    id: string;
    fromNodeId: string;
    fromPortId: string;
    toNodeId: string;
    toPortId: string;
    purpose: string;
    order: number;
    binding: CanvasBindingDTO;
  };

  type CanvasFileReferenceDTO = {
    referenceKey: string;
    fileId: string;
    version: string;
    purpose: string;
    publicAssetId?: number | string;
    publicRevision?: number | string;
  };

  type CanvasModelSelectionDTO = {
    connectionId: number | string;
    modelId: string;
  };

  type CanvasNodeParametersDTO = {
    mode?: string;
    agent?: CanvasAgentConfigurationDTO;
    modelSelection?: CanvasModelSelectionDTO;
    modelParameters?: Record<string, unknown>;
    modelParameterSchemaId?: string;
    values?: Record<string, unknown>;
  };

  type CanvasDocumentNodeDTO = {
    id: string;
    type: string;
    nodeTypeVersion: number;
    title: string;
    position: { x: number; y: number };
    width: number;
    height: number;
    parentId?: string;
    collapsed?: boolean;
    textDocument?: Record<string, unknown>;
    parameters?: CanvasNodeParametersDTO;
    fileReferences?: CanvasFileReferenceDTO[];
    zIndex: number;
  };

  type CanvasDocumentGraphDTO = {
    schemaVersion: number;
    nodes: CanvasDocumentNodeDTO[];
    connections: CanvasDocumentConnectionDTO[];
    backgroundMode?: string;
    showImageInfo?: boolean;
    viewport?: { x?: number; y?: number; zoom?: number };
  };

  type ModelNativeCapabilitiesVO = {
    version?: string;
    operations?: string[];
    inputModalities?: string[];
    outputFormats?: string[];
    resolutions?: string[];
    ratios?: string[];
    minDuration?: number;
    maxDuration?: number;
    maxImages?: number;
    maxVideos?: number;
    maxAudios?: number;
    audioOnlyReference?: boolean;
    protocols?: string[];
    documentationUrl?: string;
  };

  type ModelExecutionVO = {
    connectionId?: number | string;
    modelId?: string;
    channelName?: string;
    modelName?: string;
    modality?: string;
    imageSizes?: string[];
    providerModelId?: string;
    nativeCapabilities?: ModelNativeCapabilitiesVO;
  };

  type Parameter = {
    key?: string;
    label?: string;
    values?: string[];
    defaultValue?: string;
    numeric?: boolean;
  };
}
