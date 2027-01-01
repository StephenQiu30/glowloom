declare namespace API {
  type AcceptedRun = {
    execution_revision: number;
    root_run_id: string;
    session_id: string;
    status: string;
    submission_id: string;
  };

  type AcceptedView = {
    operation_id: string;
    retry_after_seconds: number;
  };

  type acceptProposalParams = {
    /** Proposal ID */
    id: string;
  };

  type AccountInvitationRequest = {
    email?: string;
  };

  type accountListInvitationsParams = {
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Invitation status */
    status?: string;
  };

  type addAiGatewayChannelCredentialParams = {
    /** 渠道 ID */
    id: string;
  };

  type addGatewayModelRouteParams = {
    /** id */
    id: string;
  };

  type AddModelRouteInput = {
    channel_id?: string;
    enabled?: boolean;
    priority?: number;
    protocol?: Protocol;
    upstream_model_id?: string;
    weight?: number;
  };

  type adoptAgentAssetDraftParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 交付运行UUID */
    rid: string;
    /** 候选设定节点UUID */
    node: string;
  };

  type adoptAgentEpisodeTakeParams = {
    /** 项目UUID */
    pid: string;
    /** 分集UUID */
    eid: string;
  };

  type adoptBibleResultParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type adoptCharacterTurnaroundParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 批量时指定角色UUID */
    entry_id?: string;
  };

  type adoptProductTakeParams = {
    /** 项目 UUID */
    pid: string;
    /** 会话 UUID */
    sid: string;
    /** 商品分镜运行 UUID */
    rid: string;
  };

  type AdoptReceipt = {
    changed?: boolean;
    duplicate?: boolean;
    episode_mappings?: EpisodeMapping[];
    previous_version_id?: string;
    project_revision?: number;
    script_revision?: number;
    split_set_id?: string;
    version_id?: string;
  };

  type adoptScriptVersionParams = {
    /** 项目UUID */
    pid: string;
    /** 不可变剧本版本UUID */
    vid: string;
  };

  type AdoptVersionRequest = {
    ack_invalidate?: boolean;
    expected_revision?: number;
    expected_split_revision?: number;
  };

  type AgentHistoryItem = {
    canvas_id?: string;
    id: string;
    independent_media: boolean;
    pinned: boolean;
    project_id: string;
    title: string;
    writable: boolean;
  };

  type AgentHistoryPage = {
    actor_id: string;
    items: AgentHistoryItem[];
    next_cursor?: string;
    scope_id: string;
  };

  type AgentMemoryPreference = {
    id?: string;
    pref_key?: string;
    pref_value?: string;
    project_id?: string;
    scope?: string;
    source_run_id?: string;
    updated_at?: string;
  };

  type AgentMemoryPreferencesResponse = {
    actor_preferences?: AgentMemoryPreference[];
    project_preferences?: AgentMemoryPreference[];
  };

  type AgentState = {
    adopted?: Record<string, any>[];
    authorization_revision?: number;
    delegations?: DelegationView[];
    execution_revision: number;
    failure?: Record<string, any>;
    goal?: string;
    model_steps?: number;
    pending_proposal?: string | null;
    plan?: PlanItem[];
    production?: Record<string, any> | null;
    proposal?: ProposalView;
    reconciliation?: Record<string, any>;
    root_run_id?: string;
    segment_id?: string;
    status: string;
    tool_steps?: number;
  };

  type AnalyticsCapability = {
    key: string;
    reason: string;
    status: string;
  };

  type AnalyticsCoverage = {
    capabilities: AnalyticsCapability[];
    max_operations: number;
    source: string;
    status: string;
    truncated: boolean;
  };

  type Announcement = {
    created_at?: string;
    draft?: AnnouncementContent;
    enabled?: boolean;
    id?: string;
    published?: AnnouncementContent;
    published_revision?: string;
    status?: string;
    updated_at?: string;
    version?: string;
  };

  type AnnouncementContent = {
    action_path?: string;
    audience?: string;
    body?: string;
    duration_seconds?: number;
    endless?: boolean;
    ends_at?: string;
    frequency?: "once" | "daily" | "login";
    inbox?: boolean;
    manual_close?: boolean;
    placement?: string;
    priority?: number;
    starts_at?: string;
    team_id?: string;
    title?: string;
  };

  type AnnouncementPage = {
    items?: Announcement[];
    next_cursor?: string;
  };

  type APIFormat =
    | "openai"
    | "anthropic"
    | "gemini"
    | "volcengine_ark"
    | "volcengine_speech"
    | "volcengine_music"
    | "volcengine_avatar"
    | "volcengine_motion";

  type appendCanvasAssistantTurnParams = {
    /** 画布UUID */
    id: string;
    /** 会话UUID */
    sid: string;
  };

  type ApplicationLimits = {
    actor_id?: string;
    application_id?: string;
    rpm_limit?: number;
    traffic_class?: string;
    updated_at?: string;
  };

  type AppliedReceipt = {
    authorization_revision?: number;
    decision_id?: string;
    execution_revision?: number;
    receipt_id?: string;
    status?: string;
  };

  type archiveProjectParams = {
    /** 项目UUID */
    pid: string;
  };

  type archiveTeamParams = {
    /** Team ID */
    id: string;
  };

  type ArkVideoEstimate = {
    amount_cny?: string;
  };

  type ArkVideoEstimateInput = {
    count: number;
    model: string;
    output_seconds: number;
    ratio: string;
    reference_seconds?: number;
    resolution: string;
  };

  type Artifact = {
    attempt?: number;
    byte_size?: number;
    created_at?: string;
    file_name?: string;
    format?: OutputKind;
    format_version?: string;
    id?: string;
    job_id?: string;
    mime_type?: string;
    project_id?: string;
    sha256?: string;
  };

  type assembleAgentEpisodeTimelineParams = {
    /** 项目UUID */
    pid: string;
    /** 分集UUID */
    eid: string;
  };

  type AssetCanvas = {
    can_copy_project?: boolean;
    collection?: string;
    cover_asset_id?: string | null;
    cover_unavailable?: boolean;
    created_at?: string;
    favorite?: boolean;
    favorite_revision?: string;
    id?: string;
    is_main?: boolean;
    kind?: string;
    name?: string;
    project_id?: string;
    project_revision?: number;
    revision?: string;
    updated_at?: string;
  };

  type AssetCommandAction = "favorite" | "rename" | "delete";

  type AssetCommandInput = {
    action?: "favorite" | "rename" | "delete";
    favorite?: boolean;
    items?: AssetCommandItem[];
    name?: string;
  };

  type AssetCommandItem = {
    expected_favorite_revision?: string;
    expected_project_revision?: number;
    expected_revision?: string;
    id?: string;
  };

  type AssetCommandReceipt = {
    failed?: number;
    results?: AssetCommandResult[];
    succeeded?: number;
  };

  type AssetCommandResult = {
    code?: string;
    favorite?: boolean;
    favorite_revision?: string;
    id?: string;
    project_revision?: number;
    revision?: string;
    status?: "succeeded" | "failed";
  };

  type AssetCommandStatus = "succeeded" | "failed";

  type AssetCreationInput = {
    kind?: "canvas" | "short_drama";
    name?: string;
    studio?: StudioBrief;
    template_key?: string;
  };

  type AssetDraft = {
    adopted_digest?: string;
    canvas_id?: string;
    description?: string;
    digest?: string;
    entry_id?: string;
    kind?: string;
    name?: string;
    node_id?: string;
    revision?: number;
    /** ScriptEvidence is an exact excerpt available for automatic adoption. */
    script_evidence?: string;
    script_evidence_digest?: string;
    /** ScriptOwnerConflict leaves a generic prop for review without exposing other episodes. */
    script_owner_conflict?: boolean;
    version_id?: string;
  };

  type AssetDraftDecision = {
    digest?: string;
    expected_revision?: number;
    /** LookSplitSetID opts a new character into looks derived from the verified book. */
    look_split_set_id?: string;
    /** ScriptEvidenceDigest opts a new definition into a server-verified quotation. */
    script_evidence_digest?: string;
    target_id?: string;
  };

  type AssetListResponse = {
    items?: AssetCanvas[];
    next_cursor?: string;
  };

  type AssetPage = {
    items?: AssetSummary[];
    next_cursor?: string;
  };

  type AssetSummary = {
    byte_size?: number;
    duration_ms?: number;
    file_name?: string;
    height?: number;
    id?: string;
    kind?: string;
    mime_type?: string;
    project_id?: string;
    revision?: number;
    width?: number;
  };

  type AssetTemplateCatalog = {
    items?: SystemAssetTemplate[];
  };

  type AssistantAppend = {
    draft_id?: string;
    execution?: string;
    expected_revision?: number;
    previous_operation_id?: string;
    skill?: string;
  };

  type AssistantCreate = {
    id?: string;
    title?: string;
  };

  type AssistantSession = {
    canvas_id?: string;
    id?: string;
    project_id?: string;
    revision?: number;
    title?: string;
    turns?: AssistantTurn[];
    updated_at?: string;
  };

  type AssistantSessions = {
    items?: AssistantSession[];
  };

  type AssistantTurn = {
    draft_id?: string;
    execution?: string;
    operation_id?: string;
    skill?: string;
  };

  type attachAgentOperationParams = {
    /** 项目UUID */
    pid: string;
  };

  type AttachOperationInput = {
    operation_id: string;
    session_id?: string;
  };

  type AttemptRecord = {
    attempt_no?: number;
    channel_id?: string;
    channel_name?: string;
    credential_id?: string;
    failure_code?: string;
    failure_message?: string;
    finished_at?: string;
    id?: string;
    latency_ms?: number;
    protocol?: string;
    purchase_micros?: number;
    request_id?: string;
    resolved_upstream_model?: string;
    route_id?: string;
    started_at?: string;
    state?: string;
    ttft_ms?: number;
    upstream_request_id?: string;
    upstream_task_id?: string;
    usage?: Usage;
  };

  type AudioSentence = {
    end_time?: number;
    start_time?: number;
    text?: string;
    words?: AudioWord[];
  };

  type AudioSubtitle = {
    sentences?: AudioSentence[];
    text?: string;
  };

  type AudioWord = {
    end_time?: number;
    start_time?: number;
    text?: string;
  };

  type AuthorityProposal = {
    created_at?: string;
    expires_at?: string;
    id?: string;
    kind?: string;
    reason?: string;
    revision?: string;
    source_user_id?: string;
    status?: string;
    target_display_name?: string;
    target_user_id?: string;
    team_id?: string;
    team_name?: string;
  };

  type AuthorityProposalRequest = {
    expected_revision?: string;
    reason?: string;
    target_user_id?: string;
  };

  type AuthorizedInput = {
    draft: Record<string, any>;
    input_hash: string;
    media_pins: MediaPin[];
    plain_text: string;
    prompt: string;
    quote?: QuotedMessage;
    references_unavailable?: boolean;
    schema_version: AuthorizedInputSchemaVersion;
    storyboard_targets?: StoryboardTargetDto[];
  };

  type AuthorizedInputSchemaVersion = 1;

  type AuthPolicyView = {
    available_terms_version: string;
    closed_reason: string;
    privacy_url: string;
    registration_enabled: boolean;
    terms_url: string;
    terms_version: string;
  };

  type AvatarPreview = {
    asset?: LibraryAssetSummary;
    expires_at?: string;
    url?: string;
  };

  type BandExample = {
    credits?: number;
    purchase?: TextUnitPrices;
    purchase_micros?: number;
    sale?: TextUnitPrices;
    sale_micros?: number;
  };

  type batchDeleteGatewayModelsParams = {
    /** 页码 */
    page?: number;
    /** 每页条数 */
    page_size?: 10 | 20 | 50;
    /** 模型或渠道 */
    search?: string;
    /** 能力 */
    capability?: string;
  };

  type BatchDetail = {
    cancel_requested_at?: string | null;
    failed_count?: number;
    id?: string;
    items?: TaskSummary[];
    kind?: string;
    paused_reason?: string | null;
    project_id?: string;
    quote_total_micros?: number;
    status?: BatchStatus;
    succeeded_count?: number;
    total_count?: number;
    unknown_count?: number;
  };

  type BatchFreeQuoteItemResult = {
    error_code?: string;
    final_prompt?: string;
    mode?: string;
    model_key?: string;
    operation_id?: string;
    prompt_preparation?: PromptPreparation;
    quote_detail?: number[];
    quote_micros?: number;
    region?: string;
    reused_from_id?: string;
  };

  type BatchInput = {
    action?: string;
    items?: BatchItem[];
  };

  type BatchItem = {
    expected_revision?: number;
    id?: string;
  };

  type BatchReferenceColumn = {
    id?: string;
    label?: string;
  };

  type BatchRequest = {
    action?: string;
    password?: string;
    reason?: string;
    targets?: BatchTarget[];
  };

  type BatchResult = {
    items?: ItemResult[];
  };

  type BatchStatus =
    "quoted" | "confirmed" | "running" | "finished" | "cancelled" | "expired";

  type BatchTableConfig = {
    concurrency?: number;
    global_prompt?: string;
    mode?: string;
    model_profile_id?: string | null;
    operation?: string;
    output_count?: number;
    params?: Record<string, any>;
    reference_columns?: BatchReferenceColumn[];
    rows?: BatchTableRow[];
    version?: number;
  };

  type BatchTableRow = {
    enabled?: boolean;
    id?: string;
    input_node_ids?: string[];
    prompt?: string;
  };

  type BatchTarget = {
    expected_revision?: string;
    id?: string;
    request_id?: string;
  };

  type BibleDetail = {
    current?: Version;
    head?: Head;
    resolved_id?: string;
  };

  type BibleVoiceSelection = {
    expected_model_version?: number;
    model_key?: string;
    params?: VoiceParams;
    voice_key?: string;
  };

  type BillingConfig = {
    default_sale_multiplier?: string;
    micros_per_credit?: number;
    updated_at?: string;
    updated_by?: string;
    usd_to_cny_rate?: string;
  };

  type BillingOutcome = {
    charge_state?: string;
    charged_micros?: number | null;
    delivery_state?: string;
    evidence_present?: boolean;
    provider_settlement_state?: string;
    reason?: string;
    reconcile_deadline?: string | null;
    reconciliation_required?: boolean;
    refunded_micros?: number | null;
    regenerate?: string;
    released_micros?: number | null;
    reserved_micros?: number | null;
  };

  type bindBibleVoiceParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type BindCharacterImage = {
    asset_id?: string;
    asset_revision?: number;
    expected_revision?: number;
    look_id?: string;
    version_id?: string;
  };

  type bindCharacterImageParams = {
    /** 项目UUID */
    pid: string;
    /** 角色UUID */
    cid: string;
  };

  type Business = {
    as_of: string;
    capabilities: AnalyticsCapability[];
    cost_micros: string | null;
    profit_micros: string | null;
    reason: string;
    refund_micros: string | null;
    revenue_micros: string | null;
    status: string;
  };

  type cancelEmailChangeParams = {
    /** Operation UUID */
    id: string;
  };

  type cancelMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
  };

  type cancelMediaExportParams = {
    /** Export UUID */
    job_id: string;
  };

  type cancelMediaLibraryPackageParams = {
    /** 批次UUID */
    job_id: string;
  };

  type cancelMediaPurgeParams = {
    /** 清理UUID */
    job_id: string;
  };

  type cancelMediaTransferParams = {
    /** 转移UUID */
    job_id: string;
  };

  type cancelOperationBatchParams = {
    /** Batch UUID */
    id: string;
  };

  type cancelOperationParams = {
    /** Operation UUID */
    id: string;
  };

  type cancelProjectCopyParams = {
    /** 复制任务UUID */
    id: string;
  };

  type cancelProposalParams = {
    /** Proposal ID */
    id: string;
  };

  type cancelScriptFileImportParams = {
    /** Project UUID */
    pid: string;
    /** Import UUID */
    id: string;
  };

  type cancelScriptSourceWriteParams = {
    /** 项目UUID */
    pid: string;
    /** 保存意图UUID */
    wid: string;
  };

  type cancelTakeoverParams = {
    /** Team ID */
    id: string;
    /** Proposal ID */
    pid: string;
  };

  type cancelTeamTransferParams = {
    /** Team ID */
    id: string;
    /** Proposal ID */
    pid: string;
  };

  type CanvasCharge = {
    amount_micros?: string;
    created_at?: string;
    id?: string;
    model_key?: string;
    operation_id?: string;
  };

  type CanvasCreateInput = {
    kind?: "canvas" | "short_drama";
    name?: string;
    scope?: Record<string, any>;
  };

  type CanvasDraft = {
    aspect_ratio?: string;
    candidate_count?: number;
    composer?: PromptDraft;
    negative_prompt?: string;
    prompt?: string;
  };

  type CanvasHistoryResult = {
    asset_id?: string;
    kind?: string;
  };

  type CanvasInformation = {
    created_at?: string;
    id?: string;
    owner_name?: string;
    project_id?: string;
    revision?: string;
    updated_at?: string;
    usage?: CanvasUsage;
  };

  type CanvasInvitationAcceptance = {
    available?: boolean;
    canvas_id?: string;
    project_id?: string;
    scope_id?: string;
    team_id?: string;
  };

  type CanvasInvitationFlow = {
    id?: string;
  };

  type CanvasInvitationLink = {
    expires_at?: string;
    id?: string;
    url?: string;
  };

  type CanvasInvitationRequest = {
    email?: string;
  };

  type CanvasListResponse = {
    items?: DocumentDTO[];
    next_cursor?: string;
  };

  type CanvasOperationNode = {
    node_id?: string;
    operation_id?: string;
  };

  type CanvasOperationPage = {
    items?: CanvasOperationNode[];
    next_cursor?: string;
  };

  type CanvasSource = {
    canvas_id?: string;
    node_id?: string;
    revision?: number;
    row_id?: string | null;
    shot_id?: string | null;
    shot_revision?: number | null;
  };

  type CanvasUsage = {
    currency?: "CNY";
    entries?: CanvasCharge[];
    next_page?: number;
    settled_micros?: string;
    task_count?: string;
  };

  type Capabilities = {
    intelligent_voice?: SubjectCapability;
  };

  type captureEvalRunParams = {
    /** 原运行 ID */
    runId: string;
    /** 项目 ID */
    projectId: string;
  };

  type CaptureEvalSampleInput = {
    datasetId: string;
  };

  type CatalogModel = {
    capability?: GatewayCapability;
    capability_spec?: Record<string, any>;
    context_window?: number;
    default_options?: Record<string, any>;
    display_name?: string;
    icon?: string;
    id?: string;
    input_modalities?: string[];
    logical_code?: string;
    max_output_tokens?: number;
    price_reference?: PriceSpec;
    protocol?: Protocol;
    reasoning_efforts?: string[];
    /** live | curated | manual */
    source?: string;
    supports_streaming?: boolean;
    supports_tools?: boolean;
    variants?: ChannelModelVariant[];
  };

  type CatalogVoice = {
    model_key?: string;
    model_version?: number;
    model_version_id?: string;
    param_schema_sha256?: string;
    params?: VoiceParams;
    voice_key?: string;
  };

  type CenterAction = {
    action: string;
    actor_id: string;
    at: string;
    observed_from?: string;
    observed_to?: string;
    required_successes?: number;
    successes?: number;
  };

  type CenterAlert = {
    failed: number;
    fingerprint: string;
    from_time: string;
    to_time: string;
    total: number;
  };

  type CenterAnalysis = {
    buckets: CenterBucket[];
    interval_seconds: number;
  };

  type CenterBucket = {
    events: number;
    outcome: string;
    service: string;
    start: string;
  };

  type CenterCallAnalytics = {
    endpoints: CenterCallEndpointStat[];
    environment: string;
    from: string;
    interval_seconds: number;
    retained_from: string;
    role: string;
    services: CenterCallServiceStat[];
    status_codes: CenterCallStatusStat[];
    summary: CenterCallSummary;
    timeline: CenterCallBucket[];
    to: string;
  };

  type CenterCallBucket = {
    avg_duration_ms?: number;
    error: number;
    ok: number;
    p95_duration_ms?: number;
    start: string;
    timeout: number;
    total: number;
  };

  type CenterCallEndpointStat = {
    avg_duration_ms?: number;
    calls: number;
    error_calls: number;
    last_seen_at: string;
    location: string;
    ok_calls: number;
    operation: string;
    p95_duration_ms?: number;
    service: string;
    timeout_calls: number;
  };

  type CenterCallServiceStat = {
    avg_duration_ms?: number;
    calls: number;
    error_calls: number;
    ok_calls: number;
    p95_duration_ms?: number;
    service: string;
    timeout_calls: number;
  };

  type CenterCallStatusStat = {
    bucket: string;
    calls: number;
    outcome: string;
  };

  type CenterCallSummary = {
    active_services: number;
    avg_duration_ms?: number;
    error_calls: number;
    ok_calls: number;
    p95_duration_ms?: number;
    timeout_calls: number;
    total_calls: number;
    warn_calls: number;
  };

  type CenterCommand = {
    group: string;
    revision?: number;
    state: string;
  };

  type CenterEvent = {
    attempt_id?: string;
    attempt_number?: number;
    duration_ms?: number;
    instance_id?: string;
    location?: string;
    occurred_at: string;
    operation: string;
    outcome: string;
    release_id?: string;
    request_id?: string;
    run_id?: string;
    seq: number;
    service: string;
    status_code?: number;
    task_id?: string;
    trace_id?: string;
  };

  type CenterIssue = {
    attempts: number;
    comparison?: string;
    events: number;
    fingerprint: string;
    first_at: string;
    last_at: string;
    operation: string;
    outcome: string;
    owner_id?: string;
    revision: number;
    sample?: string;
    service: string;
    state: string;
    tasks: number;
  };

  type CenterPage = {
    alerts?: CenterAlert[];
    analysis?: CenterAnalysis;
    anchor?: string;
    cursor?: string;
    environment: string;
    events: CenterEvent[];
    from: string;
    history?: CenterAction[];
    issues: CenterIssue[];
    retained_from: string;
    role: string;
    slow?: CenterSlowPair;
    sources: CenterSource[];
    to: string;
  };

  type CenterSlowPair = {
    comparison?: string;
    operation: string;
    sample: string;
  };

  type CenterSource = {
    checked_at?: string;
    drops: number;
    indexed_at?: string;
    service: string;
    status: string;
  };

  type changePackagingParams = {
    /** 项目 UUID */
    pid: string;
    /** 会话 UUID */
    sid: string;
    /** 商品分镜运行 UUID */
    rid: string;
  };

  type changeTeamMemberCreditsParams = {
    /** Team UUID */
    id: string;
    /** Member UUID */
    uid: string;
  };

  type changeTeamMemberRoleParams = {
    /** Resource UUID */
    id: string;
    /** Resource UUID */
    uid: string;
  };

  type Channel = {
    api_format?: APIFormat;
    base_url?: string;
    created_at?: string;
    credentials?: Credential[];
    enabled?: boolean;
    extra_config?: Record<string, any>;
    headers?: Record<string, any>;
    id?: string;
    logo_asset_id?: string;
    logo_url?: string;
    model_count?: number;
    name?: string;
    preset_id?: string;
    retired_models?: string[];
    selected_models?: ChannelModelSelection[];
    slug?: string;
    sort_order?: number;
    updated_at?: string;
  };

  type ChannelModelSelection = {
    capability?: GatewayCapability;
    capability_spec?: Record<string, any>;
    default_options?: Record<string, any>;
    display_name?: string;
    enabled?: boolean;
    logical_code?: string;
    priority?: number;
    protocol?: Protocol;
    purchase_price?: PriceSpec;
    upstream_model_id?: string;
    variants?: ChannelModelVariant[];
    weight?: number;
  };

  type ChannelModelVariant = {
    enabled?: boolean;
    selector?: Record<string, any>;
    upstream_model_id?: string;
  };

  type CharacterContent = {
    aliases?: string[];
    definition?: CharacterDefinition;
    description?: string;
    looks?: LookContent[];
    name?: string;
    voice?: VoiceContent;
  };

  type CharacterDefinition = {
    appearance?: string;
    clothing?: string;
    consistency_prompt?: string;
    multi_view_prompt?: string;
    personality?: string;
    physique?: string;
    props?: string;
    role?: string;
    voice_age?: string;
    voice_language?: string;
    voice_timbre?: string;
  };

  type CharacterInput = {
    aliases?: string[];
    definition?: CharacterDefinition;
    description?: string;
    name?: string;
  };

  type ChatQuote = {
    estimated_cny_micros?: number;
    expires_at?: string;
    input_token_bound?: number;
    max_credits?: number;
    operation_id?: string;
    output_token_limit?: number;
    release_id?: string;
  };

  type CinemaCamera = {
    aperture?: string;
    body?: string;
    focal_length?: string;
    lens?: string;
  };

  type CinemaKit = {
    camera?: CinemaCamera;
    motion?: string;
    palette?: CinemaPalette;
    sources?: CinemaSource[];
    style?: string;
    version?: number;
  };

  type CinemaPalette = {
    colors?: string[];
    name?: string;
    preset?: string;
  };

  type CinemaSource = {
    hash?: string;
    kind?: string;
    node_id?: string;
  };

  type commandAgentRunParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
  };

  type CommandReceipt = {
    decision?: Decision;
    delivery_status?: string;
  };

  type CommandResult = {
    batch?: BatchResult;
    detail?: SubjectDetail;
    item?: ItemResult;
  };

  type CommandStatus = "pending" | "completed" | "cancelled";

  type CommittedEvent = {
    event_type: string;
    payload: Record<string, any>;
  };

  type completeEmailChangeParams = {
    /** Operation UUID */
    id: string;
  };

  type completeRegistrationParams = {
    /** Operation UUID */
    id: string;
  };

  type ConfigureProtection = {
    application_id?: string;
    rpm_limit?: number;
    traffic_class?: string;
  };

  type ConfirmationPage = {
    items?: ConfirmationSummary[];
    next_revision?: number;
  };

  type ConfirmationSummary = {
    candidate_set_id?: string;
    created_at?: string;
    episode_count?: number;
    formal_set_id?: string;
    id?: string;
    revision?: number;
  };

  type ConfirmBatchItem = {
    operation_id?: string;
    reasons?: string[];
    status?: OperationStatus;
  };

  type confirmBatchQuoteParams = {
    /** Batch UUID */
    id: string;
  };

  type ConfirmBatchRequest = {
    exclude_operation_ids?: string[];
    project_id?: string;
  };

  type ConfirmBatchResponse = {
    available_micros?: number;
    budget_revision?: number;
    confirmed_count?: number;
    items?: ConfirmBatchItem[];
    quote_total_micros?: number;
  };

  type confirmBibleEntryParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type confirmEpisodeLinesParams = {
    /** 项目 ID */
    pid: string;
  };

  type confirmOperationQuoteParams = {
    /** Operation UUID */
    id: string;
  };

  type ConfirmResponse = {
    available_micros?: number;
    budget_revision?: number;
    reservation_id?: string;
  };

  type confirmScriptEpisodeSplitParams = {
    /** 项目UUID */
    pid: string;
  };

  type ConsumerCapacity = {
    reserved?: number;
    total?: number;
  };

  type ConsumerProtection = {
    available?: boolean;
    caller_limit?: number;
    capacity?: ConsumerCapacity;
    impact?: ProtectionImpact;
  };

  type ConsumptionCell = {
    day?: string;
    events?: number;
    spent?: string;
  };

  type ContainerConfig = {
    background?: "none" | "cyan" | "blue" | "purple" | "orange" | "yellow";
    kind?: "group" | "stack";
    version?: number;
  };

  type ContentRequest = {
    character?: CharacterInput;
    expected_revision?: number;
    location?: LocationContent;
    prop?: PropContent;
  };

  type ControlInput = {
    project_id?: string;
    revision?: number;
  };

  type ControlRequest = {
    acknowledged_impact?: ImpactProof;
    expected_revision?: number;
  };

  type ControlStatus = {
    application_receipt?: AppliedReceipt;
    authorization_revision?: number;
    current_decision?: Decision;
    delivery_status?: string;
    request_decision?: Decision;
    request_delivery_status?: string;
    request_receipt?: AppliedReceipt;
  };

  type ConversationEntry = {
    created_at: string;
    id: string;
    kind: "agent" | "image" | "video" | "audio" | "music" | "avatar" | "motion";
  };

  type correctAdminCreditSettlementParams = {
    /** 原请求号 */
    id: string;
  };

  type Count = {
    key: string;
    operations: number;
  };

  type createAgentRunParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
  };

  type createAgentSceneTimelineParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 分镜交付运行UUID */
    rid: string;
  };

  type createAgentSessionParams = {
    /** 项目UUID */
    pid: string;
  };

  type CreateBatchFreeQuoteResult = {
    available_micros?: number;
    batch_id?: string;
    confirmable?: boolean;
    expires_at?: string;
    items?: BatchFreeQuoteItemResult[];
    total_micros?: number;
  };

  type createBibleEntryFromResultParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
  };

  type createBibleEntryParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
  };

  type createBibleLookParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type createCanvasAssistantSessionParams = {
    /** 画布UUID */
    id: string;
  };

  type createCanvasInvitationParams = {
    /** Canvas UUID */
    id: string;
  };

  type createCanvasParams = {
    /** 项目UUID */
    pid: string;
  };

  type CreatedAssetCanvas = {
    collection?: string;
    id?: string;
    is_template?: boolean;
    kind?: string;
    name?: string;
    project_id?: string;
    project_revision?: number;
    revision?: string;
    studio_draft_id?: string;
    template_key?: string;
  };

  type CreatedProject = {
    allow_overseas_models?: boolean;
    aspect_ratio?: string;
    canvas_id: string;
    cover_asset_id?: string;
    create_time?: string;
    description?: string;
    id?: string;
    name?: string;
    org_id?: string;
    resolution?: string;
    revision?: number;
    status?: string;
    style_key?: string | null;
    style_preset_id?: string;
    style_subtype?: string;
    style_type?: string;
    update_time?: string;
  };

  type createEpisodeStoryboardParams = {
    /** 项目UUID */
    pid: string;
    /** 分集UUID */
    eid: string;
  };

  type CreateEvalCaseInput = {
    active?: boolean;
    datasetId: string;
    expectations: Record<string, any>;
    input: Record<string, any>;
    rubric?: Record<string, any>;
    tags?: string[];
    title: string;
  };

  type CreateEvalDatasetInput = {
    active?: boolean;
    description?: string;
    domain: "routing" | "hitl" | "e2e";
    name: string;
    slug: string;
  };

  type CreateEvalSuiteInput = {
    active?: boolean;
    datasetId: string;
    description?: string;
    graders: CreateEvalSuiteInputGraders[];
    judgeConfig?: EvalJudgeLimits;
    name: string;
    slug: string;
    thresholds: Record<string, any>;
  };

  type CreateEvalSuiteInputGraders = {
    id: string;
    params?: Record<string, any>;
    weight: number;
  };

  type createFreeQuoteParams = {
    /** 项目UUID */
    pid: string;
  };

  type createGenerationQuotesParams = {
    /** 项目UUID */
    pid: string;
  };

  type createLibraryRoleParams = {
    /** Project UUID */
    pid: string;
  };

  type createMediaDepthParams = {
    /** Project UUID */
    pid: string;
  };

  type createMediaExportParams = {
    /** Project UUID */
    pid: string;
  };

  type createPlatformTeamInvitationParams = {
    /** Team ID */
    id: string;
  };

  type createProductBriefParams = {
    /** 项目 UUID */
    pid: string;
  };

  type createProjectCopyParams = {
    /** 源项目UUID */
    pid: string;
  };

  type CreateProjectRequest = {
    aspect_ratio: "9:16" | "16:9" | "1:1";
    description?: string;
    name: string;
    style_key?: string | null;
    style_preset_id?: string;
    style_subtype?: "anime_jp" | "guofeng_xianxia" | "cartoon_3d" | "manhwa";
    style_type?: "realistic" | "stylized";
  };

  type createPromptDraftParams = {
    /** 项目 */
    pid: string;
  };

  type createReferenceVoiceParams = {
    /** 项目UUID */
    pid: string;
  };

  type CreateRequest = {
    canvas_id?: string;
    create_private_canvas?: boolean;
    request_id?: string;
    title?: string;
  };

  type createScriptFileImportParams = {
    /** Project UUID */
    pid: string;
  };

  type createScriptSourceParams = {
    /** 项目UUID */
    pid: string;
  };

  type createTeamInvitationParams = {
    /** Team ID */
    id: string;
  };

  type createTeamMemberExportParams = {
    /** Team ID */
    id: string;
  };

  type CreateVoiceJobInput = {
    draft_intent_id?: string;
    name?: string;
    release_id?: string;
    speech_rate?: number;
    text?: string;
    voice_key?: string;
  };

  type Creation = {
    accepted_operations: number;
    as_of: string;
    attempts: number;
    cancelled_operations: number;
    completed_operations: number;
    cost_micros: string | null;
    coverage: AnalyticsCoverage;
    daily: Day[];
    entries: Count[];
    failed_operations: number;
    from: string;
    models: ModelCount[];
    outputs: number;
    partial_operations: number;
    profit_micros: string | null;
    revenue_micros: string | null;
    scope: string;
    statuses: Count[];
    terminal_success_rate: number | null;
    timezone: string;
    to: string;
    unknown_operations: number;
  };

  type Credential = {
    channel_id?: string;
    created_at?: string;
    id?: string;
    key_fingerprint?: string;
    key_id?: string;
    key_last4?: string;
    last_verified_at?: string;
    max_concurrency?: number;
    name?: string;
    quota_group?: string;
    rpm_limit?: number;
    state?: CredentialState;
    updated_at?: string;
    weight?: number;
  };

  type CredentialState = "active" | "draining" | "disabled";

  type CreditAccount = {
    available: string;
    deleted: boolean;
    held: string;
    label: string;
    login: string;
    scope_id?: string;
    spent: string;
    status: string;
    user_id: string;
  };

  type CreditAccountPage = {
    as_of: string;
    items: CreditAccount[];
    platform_wide: boolean;
    total: number;
  };

  type CreditCorrectionRequest = {
    reason: string;
    settlement_id: string;
  };

  type CreditDay = {
    credits: string;
    day: string;
  };

  type CreditFlowDay = {
    day: string;
    frozen: string;
    other: string;
    promotional: string;
    purchased: string;
    released: string;
    spent: string;
  };

  type CreditFlowReport = {
    as_of: string;
    available: string;
    days: CreditFlowDay[];
    finance: boolean;
    held: string;
    purchase_entries: number;
    purchased: string;
  };

  type CreditGrantInput = {
    credits: number;
    key: string;
    reason: string;
    scope_id: string;
  };

  type CreditGrantOrder = {
    created_at: string;
    credits: number;
    decided_at?: string;
    decided_by?: string;
    event_id?: string;
    id: string;
    key: string;
    proposer_id: string;
    reason: string;
    recipient_kind: string;
    recipient_label: string;
    scope_id: string;
    state: "pending" | "issued" | "rejected" | "withdrawn";
  };

  type CreditGrantPreview = {
    key: string;
    previous?: CreditGrantOrder;
  };

  type CreditGrantTerms = {
    credits: number;
    reason: string;
    scope_id: string;
  };

  type CreditHeatmapDay = {
    day: string;
    events: number;
    frozen: string;
    granted: string;
    purchased: string;
    released: string;
    spent: string;
  };

  type CreditHeatmapReport = {
    active_days: number;
    as_of: string;
    days: CreditHeatmapDay[];
    finance: boolean;
    first_year: number;
    hourly_matrix: CreditHeatmapSlot[];
    peak_day: string;
    peak_day_spent: string;
    today: string;
    total_events: number;
    total_granted: string;
    total_purchased: string;
    total_spent: string;
    year: number;
  };

  type CreditHeatmapSlot = {
    events: number;
    hour: number;
    spent: string;
    weekday: number;
  };

  type CreditMovement = {
    amount: string;
    created_at: string;
    id: string;
    kind: string;
    lot_id?: string;
    order_id?: string;
    recipient: string;
    request_id?: string;
    scope_id: string;
  };

  type CreditMovementPage = {
    items: CreditMovement[];
    next?: string;
  };

  type CreditOrderCount = {
    count: number;
    state: string;
  };

  type CreditOrderPage = {
    items: CreditGrantOrder[];
    states: CreditOrderCount[];
    total: number;
  };

  type CreditRecipient = {
    kind: string;
    label: string;
    login?: string;
    scope_id: string;
  };

  type CreditSettlement = {
    actor_id: string;
    can_correct: boolean;
    corrected_at?: string;
    correction_id?: string;
    credits: number;
    label: string;
    operator_id?: string;
    payer: "personal" | "team";
    reason?: string;
    request_id: string;
    scope_id: string;
    settled_at: string;
    settlement_id: string;
  };

  type currentPromptSubmissionParams = {
    /** 项目 */
    pid: string;
    /** prompt_draft 或 canvas_input */
    owner_kind: string;
    /** 草稿 */
    draft_id?: string;
    /** 画布 */
    canvas_id?: string;
    /** 节点 */
    node_id?: string;
  };

  type CurrentSubmission = {
    active_run?: RunSummary;
    latest_accepted?: AcceptedRun;
    unresolved_run_ids?: string[];
  };

  type Customization = {
    base_template_id?: string;
    content?: string;
    id?: string;
    mode?: Mode;
    operation?: string;
    revision?: number;
    update_time?: string;
  };

  type DataCenterAdoption = {
    adopted?: number;
    eligible?: number;
    observing?: number;
  };

  type DataCenterAuthority = {
    details?: boolean;
    exportable?: boolean;
    finance?: boolean;
    organization?: string;
    project?: string;
    scope?: string;
  };

  type DataCenterBreakdown = {
    contribution?: number;
    current?: number;
    current_base?: number;
    key?: string;
    label?: string;
    previous?: number;
    previous_base?: number;
  };

  type DataCenterBucket = {
    current?: number;
    current_base?: number;
    day?: string;
    previous?: number;
    previous_base?: number;
  };

  type DataCenterCohort = {
    immature?: number;
    mature?: number;
    returned?: number;
    week?: string;
  };

  type DataCenterCriteria = {
    compare?: string;
    day?: string;
    dimension?: string;
    from?: string;
    group?: string;
    interval?: string;
    lookup?: string;
    metric?: string;
    modality?: string;
    model?: string;
    organization?: string;
    origin?: string;
    period?: string;
    project?: string;
    scope?: string;
    space_type?: string;
    to?: string;
    unit?: string;
    window?: number;
    zone?: string;
  };

  type DataCenterExecutionStats = {
    output_trend?: DataCenterOutputDay[];
    outputs?: DataCenterBreakdown[];
    skill_calls?: DataCenterBreakdown[];
    skill_total?: DataCenterPair;
    skill_trend?: DataCenterBucket[];
  };

  type DataCenterExportFile = {
    count?: number;
    csv?: string;
    filename?: string;
  };

  type DataCenterFact = {
    actor?: string;
    amount?: string;
    artifact?: string;
    at?: string;
    currency?: string;
    key?: string;
    kind?: string;
    kind_label?: string;
    modality?: string;
    model?: string;
    model_name?: string;
    organization?: string;
    origin?: string;
    project?: string;
    scope?: string;
    space_type?: string;
    status?: string;
    task?: string;
  };

  type DataCenterModelPerformance = {
    attempts?: number;
    key?: string;
    label?: string;
    p95?: number;
    previous_p95?: number;
    retried?: number;
    tasks?: number;
    timed?: number;
  };

  type DataCenterMoney = {
    currency?: string;
    micros?: string;
    outputs?: number;
    pending?: number;
    verified?: number;
  };

  type DataCenterOutputDay = {
    audio?: number;
    day?: string;
    image?: number;
    text?: number;
    video?: number;
  };

  type DataCenterPair = {
    current?: number;
    current_base?: number;
    previous?: number;
    previous_base?: number;
  };

  type DataCenterReference = {
    criteria?: DataCenterCriteria;
    expires_at?: string;
    generation?: number;
    id?: string;
    purpose?: string;
  };

  type DataCenterReferenceRequest = {
    criteria: DataCenterCriteria;
    generation: number;
    purpose: string;
  };

  type DataCenterReport = {
    adoption?: DataCenterAdoption;
    as_of?: string;
    authority?: DataCenterAuthority;
    cohorts?: DataCenterCohort[];
    costs?: DataCenterMoney[];
    criteria?: DataCenterCriteria;
    environment?: string;
    execution?: DataCenterExecutionStats;
    funnel?: DataCenterStep[];
    generation?: number;
    groups?: DataCenterBreakdown[];
    ledger?: Record<string, any>;
    metric_label?: string;
    metrics?: Record<string, any>;
    models?: DataCenterModelPerformance[];
    outcomes?: Record<string, any>;
    page?: number;
    prior_adoption?: DataCenterAdoption;
    prior_from?: string;
    prior_ledger?: Record<string, any>;
    prior_to?: string;
    rows?: DataCenterFact[];
    server_time?: string;
    suppressed?: boolean;
    total?: number;
    trend?: DataCenterBucket[];
    version?: string;
  };

  type DataCenterStep = {
    completed?: number;
    entered?: number;
    lost?: number;
    manual?: number;
    name?: string;
    pending?: number;
  };

  type Day = {
    accepted: number;
    cancelled: number;
    completed: number;
    date: string;
    failed: number;
    unknown: number;
  };

  type decideAgentShotFieldParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 建议回执UUID */
    proposal: string;
  };

  type decideScriptOccurrencesParams = {
    /** 项目 ID */
    pid: string;
  };

  type Decision = {
    action?: string;
    actor_id?: string;
    authorization_revision?: number;
    candidate_hash?: string;
    canvas_id?: string;
    content_hash?: string;
    decision_id?: string;
    org_id?: string;
    project_id?: string;
    proposal_id?: string;
    root_run_id?: string;
    scope_id?: string;
    session_id?: string;
  };

  type DecisionInput = {
    action?: string;
    candidate_hash?: string;
    expected_authorization_revision?: number;
    proposal_id?: string;
    request_id?: string;
  };

  type DecisionReview = {
    action: "approve" | "reject" | "stop" | "pause" | "resume";
    confirmation?: "in_flight" | "completed" | "failed" | "unknown";
    delivery: "pending" | "applied" | "superseded";
    executionRevision?: number;
    id: string;
    proposalId?: string;
    revision: number;
  };

  type declineProposalParams = {
    /** Proposal ID */
    id: string;
  };

  type Definition = {
    category?: string;
    content?: string;
    description?: string;
    label?: string;
    operation?: string;
    output_contract?: string;
    output_type?: string;
    schema_key?: string;
    template_id?: string;
    template_version?: number;
    variables?: Variable[];
  };

  type DelegationView = {
    adopted?: boolean;
    conversation_id: number;
    model_budget?: number;
    model_used?: number;
    role: string;
    source_refs?: string[];
    status: string;
    task_id: string;
    tool_budget?: number;
    tool_used?: number;
  };

  type deleteAgentMemoryPreferenceParams = {
    /** 项目UUID */
    pid: string;
    /** 偏好UUID */
    prefId: string;
    /** 原偏好回执时间 */
    expected_updated_at?: string;
  };

  type deleteAiGatewayChannelParams = {
    /** 渠道 ID */
    id: string;
  };

  type deleteBibleEntryParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type deleteBibleLookParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
    /** Appearance UUID */
    look: string;
  };

  type deleteCanvasParams = {
    /** 画布UUID */
    id: string;
  };

  type DeleteDirectorRecoveryInput = {
    expected_revision?: number;
  };

  type deleteDirectorRecoveryParams = {
    /** 画布UUID */
    id: string;
    /** 导演节点UUID */
    nid: string;
  };

  type DeleteDTO = {
    expected_revision?: string;
  };

  type deleteEvalCaseParams = {
    /** ID */
    id: string;
  };

  type deleteEvalDatasetParams = {
    /** ID */
    id: string;
  };

  type DeleteEvalItemResult = {
    deleted: boolean;
  };

  type deleteEvalSuiteParams = {
    /** ID */
    id: string;
  };

  type deleteGatewayModelParams = {
    /** id */
    id: string;
    /** 页码 */
    page?: number;
    /** 每页条数 */
    page_size?: 10 | 20 | 50;
    /** 模型或渠道 */
    search?: string;
    /** 能力 */
    capability?: string;
  };

  type deleteGatewayModelRouteParams = {
    /** id */
    id: string;
    /** route_id */
    route_id: string;
  };

  type deleteLibraryRoleParams = {
    /** Project UUID */
    pid: string;
    /** Role UUID */
    id: string;
  };

  type DeleteMemoryPreferenceResponse = {
    deleted?: boolean;
    id?: string;
  };

  type deletePlatformNotificationParams = {
    /** Never-published announcement UUID */
    id: string;
  };

  type deleteProjectParams = {
    /** 项目UUID */
    pid: string;
  };

  type DeleteResultDTO = {
    deleted?: boolean;
    id?: string;
    revision?: string;
  };

  type DeleteRoleRequest = {
    expected_revision?: number;
  };

  type deleteScriptSourceParams = {
    /** 项目UUID */
    pid: string;
    /** 稳定来源UUID */
    lineage: string;
  };

  type deleteSessionParams = {
    /** Resource UUID */
    id: string;
  };

  type deleteStyleLibraryItemParams = {
    /** 风格ID */
    id: string;
  };

  type deleteSubjectParams = {
    /** 主体UUID */
    id: string;
  };

  type DeletionConfirmRequest = {
    code: string;
    expected_revision: string;
    operation_id: string;
    policy_version: string;
  };

  type DeletionImpactView = {
    blocking_duties: string[];
    policy_version: string;
    revision: string;
    team_ids: string[];
  };

  type DepthCreateInput = {
    canvas_id?: string;
    node_id?: string;
    revision?: number;
  };

  type DepthJob = {
    asset_id?: string | null;
    attempt?: number;
    cancellation_requested?: boolean;
    created_at?: string;
    execution_unconfirmed?: boolean;
    failure_code?: string | null;
    id?: string;
    needs_reconciliation?: boolean;
    profile_id?: string;
    project_id?: string;
    reconciliation_requested?: boolean;
    retryable?: boolean;
    revision?: number;
    sha256?: string | null;
    source?: Source;
    source_asset_id?: string;
    source_asset_revision?: number;
    source_sha256?: string;
    stage?: DepthStage;
    status?: DepthStatus;
    updated_at?: string;
  };

  type DepthJobResponse = {
    asset_id?: string | null;
    attempt?: number;
    cancellation_requested?: boolean;
    created_at?: string;
    execution_unconfirmed?: boolean;
    failure_code?: string | null;
    id?: string;
    needs_reconciliation?: boolean;
    profile_id?: string;
    project_id?: string;
    reconciliation_requested?: boolean;
    retryable?: boolean;
    revision?: number;
    sha256?: string | null;
    source?: Source;
    source_asset_id?: string;
    source_asset_revision?: number;
    source_sha256?: string;
    stage?: DepthStage;
    status?: DepthStatus;
    updated_at?: string;
  };

  type DepthPage = {
    current_actor_id?: string;
    current_org_id?: string;
    items?: DepthJob[];
    next_cursor?: string | null;
  };

  type DepthPreview = {
    asset?: AssetSummary;
    expires_at?: string;
    job_id?: string;
    revision?: number;
    sha256?: string;
    url?: string;
  };

  type DepthStage =
    | "queued"
    | "downloading"
    | "checking"
    | "preparing"
    | "loading"
    | "inferring"
    | "encoding"
    | "verifying"
    | "previews"
    | "storing"
    | "reconciling"
    | "cleanup"
    | "cancelling"
    | "cancelled"
    | "awaiting_reconciliation"
    | "review"
    | "complete"
    | "failed";

  type DepthStatus =
    | "queued"
    | "running"
    | "review_required"
    | "succeeded"
    | "failed"
    | "cancel_requested"
    | "cancelled";

  type DiagnosticRecord = {
    elapsed_ms: number;
    error_class?: string;
    event: string;
    id: string;
    level: string;
    method: string;
    panic: boolean;
    release: string;
    request_id: string;
    role: string;
    route: string;
    service: string;
    status: number;
    timestamp: string;
    trace_id?: string;
  };

  type DirectConfirmation = {
    expires?: number;
    proof?: string;
    review?: DirectReview;
  };

  type DirectorBoneFrame = {
    easing?: string;
    id?: string;
    rotation?: number[];
    time?: number;
  };

  type DirectorBoneTrack = {
    bone?: string;
    keyframes?: DirectorBoneFrame[];
  };

  type DirectorCamera = {
    aperture?: number;
    far?: number;
    focal_length?: number;
    focus_distance?: number;
    follow_anchor?: number[];
    follow_object_id?: string;
    fov?: number;
    id?: string;
    keyframes?: DirectorKeyframe[];
    locked?: boolean;
    look_at_mode?: string;
    look_at_object_id?: string;
    name?: string;
    near?: number;
    roll?: number;
    target?: number[];
    transform?: DirectorTransform;
  };

  type DirectorConfig = {
    active_shot_id?: string;
    aspect_ratio?: string;
    background?: string;
    cameras?: DirectorCamera[];
    cover?: DirectorCover;
    environment_intensity?: number;
    exposure?: number;
    grid_snap?: boolean;
    grid_visible?: boolean;
    ground?: DirectorGround;
    id?: string;
    labels_visible?: boolean;
    lights?: DirectorLight[];
    mode?: string;
    objects?: DirectorObject[];
    panorama?: DirectorPanorama;
    panorama_radius?: number;
    panorama_rotation?: number;
    shots?: DirectorShot[];
    stage_transform?: DirectorStageTransform;
    title?: string;
    version?: number;
    workspaces?: DirectorWorkspaces;
  };

  type DirectorCover = {
    asset_id?: string;
    shot_id?: string;
  };

  type DirectorFrozenNode = {
    morph_weights?: number[];
    transform?: DirectorTransform;
  };

  type DirectorGround = {
    color?: string;
    height?: number;
    opacity?: number;
    visible?: boolean;
  };

  type DirectorKeyframe = {
    easing?: string;
    fov?: number;
    id?: string;
    position_keyed?: boolean;
    roll?: number;
    rotation_keyed?: boolean;
    scale_keyed?: boolean;
    target?: number[];
    time?: number;
    transform?: DirectorTransform;
  };

  type DirectorLight = {
    angle?: number;
    cast_shadow?: boolean;
    color?: string;
    id?: string;
    intensity?: number;
    locked?: boolean;
    name?: string;
    penumbra?: number;
    transform?: DirectorTransform;
    type?: string;
  };

  type DirectorMotionClip = {
    blend_in?: number;
    duration?: number;
    id?: string;
    loop?: boolean;
    name?: string;
    playback_rate?: number;
    source_animation?: string;
    /** SourceOffset is the in-point in source seconds, before playback-rate scaling. */
    source_offset?: number;
    start?: number;
  };

  type DirectorMotionSource = {
    duration?: number;
    id?: string;
    kind?: string;
    name?: string;
    rest?: Record<string, any>;
    tracks?: DirectorMotionTrack[];
  };

  type DirectorMotionTrack = {
    bone?: string;
    property?: string;
    times?: number[];
    values?: number[];
  };

  type DirectorObject = {
    active_motion_clip_id?: string;
    asset_id?: string;
    body_profile?: Record<string, any>;
    bone_overrides?: Record<string, any>;
    bone_tracks?: DirectorBoneTrack[];
    builtin_actor?: string;
    builtin_model?: string;
    cast_shadow?: boolean;
    color?: string;
    frozen_bones?: Record<string, any>;
    frozen_nodes?: Record<string, any>;
    id?: string;
    keyframes?: DirectorKeyframe[];
    kind?: string;
    locked?: boolean;
    motion_clips?: DirectorMotionClip[];
    motion_library?: DirectorMotionSource[];
    name?: string;
    opacity?: number;
    pose?: string;
    primitive?: string;
    receive_shadow?: boolean;
    rig?: DirectorRig;
    source_node_id?: string;
    transform?: DirectorTransform;
    uniform_scale?: number;
    visible?: boolean;
  };

  type DirectorPanorama = {
    asset_id?: string;
    name?: string;
    rotation?: number;
  };

  type DirectorRecovery = {
    base_fingerprint?: string;
    director?: DirectorConfig;
    epoch?: string;
    revision?: number;
    updated_at?: string;
  };

  type DirectorRecoveryResult = {
    draft?: DirectorRecovery;
  };

  type DirectorRig = {
    animation_names?: string[];
    bone_map?: Record<string, any>;
  };

  type DirectorSceneData = {
    active_shot_id?: string;
    aspect_ratio?: string;
    background?: string;
    cameras?: DirectorCamera[];
    cover?: DirectorCover;
    environment_intensity?: number;
    exposure?: number;
    grid_snap?: boolean;
    grid_visible?: boolean;
    ground?: DirectorGround;
    labels_visible?: boolean;
    lights?: DirectorLight[];
    objects?: DirectorObject[];
    panorama?: DirectorPanorama;
    panorama_radius?: number;
    panorama_rotation?: number;
    shots?: DirectorShot[];
    stage_transform?: DirectorStageTransform;
  };

  type DirectorScreenshot = {
    asset_id?: string;
    created_at?: string;
    id?: string;
    kind?: string;
    name?: string;
  };

  type DirectorShot = {
    camera_id?: string;
    camera_move?: string;
    duration?: number;
    fps?: number;
    id?: string;
    name?: string;
    prompt?: string;
    screenshots?: DirectorScreenshot[];
    shot_size?: string;
  };

  type DirectorStageTransform = {
    position?: number[];
    rotation?: number[];
    scale?: number;
  };

  type DirectorTransform = {
    position?: number[];
    rotation?: number[];
    scale?: number[];
  };

  type DirectorWorkspaces = {
    dynamic?: DirectorSceneData;
    static?: DirectorSceneData;
  };

  type DirectoryExportFilter = {
    from?: string;
    in_team?: boolean;
    order?: string;
    platform_role?: string;
    role?: string;
    search?: string;
    status?: string;
    to?: string;
    verified?: boolean;
  };

  type DirectoryExportRequest = {
    filter: DirectoryExportFilter;
  };

  type DirectoryExportView = {
    as_of: string;
    error_category?: string;
    expires_at: string;
    id: string;
    row_count: number;
    status: string;
  };

  type DirectPreview = {
    confirmation?: DirectConfirmation;
    context_tokens?: number;
    max_output_tokens?: number;
    observed?: string;
    off_peak?: BandExample;
    peak?: BandExample;
    snapshot?: string;
    source?: string;
    valid_until?: string;
  };

  type DirectReview = {
    cache_write?: number;
    cached_input?: number;
    fx?: string;
    model_id?: string;
    multiplier?: string;
    output?: number;
    route_id?: string;
    uncached_input?: number;
  };

  type DiscoveryResponse = {
    models?: CatalogModel[];
    /** live | auth_only */
    source?: string;
    supports_manual_models?: boolean;
    verified?: boolean;
    warning?: string;
  };

  type DisplayAnnouncement = {
    action_path?: string;
    body?: string;
    duration_seconds?: number;
    endless?: boolean;
    ends_at?: string;
    frequency?: "once" | "daily" | "login";
    id?: string;
    manual_close?: boolean;
    notification_id?: string;
    placement?: string;
    revision?: string;
    starts_at?: string;
    title?: string;
  };

  type Document = {
    content?: Paragraph[];
    type?: string;
  };

  type DocumentDTO = {
    edges?: Edge[];
    id?: string;
    kind?: string;
    name?: string;
    nodes?: NodeDTO[];
    operation_version?: number;
    permissions?: Permissions;
    project_id?: string;
    read_only_reason?: string | null;
    revision?: string;
    schema_version?: number;
    scope?: Record<string, any>;
  };

  type downloadDataCenterExportParams = {
    /** Opaque owner-bound export */
    id: string;
  };

  type downloadDocumentAssetParams = {
    /** 项目UUID */
    pid: string;
    /** 文档素材UUID */
    asset_id: string;
  };

  type downloadLibraryMediaAssetParams = {
    /** 二进制素材条目UUID */
    item_id: string;
    /** personal/project；默认personal */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
  };

  type downloadMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type downloadMediaExportParams = {
    /** Export UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type downloadMediaExportSubtitlesParams = {
    /** Export UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type downloadMediaOriginalParams = {
    /** 项目UUID */
    pid: string;
    /** 媒体资产UUID */
    asset_id: string;
  };

  type downloadPlatformUserExportParams = {
    /** Export ID */
    id: string;
  };

  type downloadTeamMemberExportParams = {
    /** Team ID */
    id: string;
    /** Export ID */
    eid: string;
  };

  type DraftOrigin = {
    canvas_id?: string;
    command_id?: string;
    digest?: string;
    node_id?: string;
  };

  type DraftPage = {
    items?: DraftSnapshot[];
    next_cursor?: string;
  };

  type DraftRequest = {
    draft?: PromptDraft;
    expected_revision?: number;
  };

  type DraftSnapshot = {
    draft?: PromptDraft;
    draft_hash?: string;
    draft_id?: string;
    input_hash?: string;
    revision?: number;
    updated_at?: string;
  };

  type Edge = {
    binding?: Record<string, any>;
    edge_type?: string;
    id?: string;
    role?: string;
    source_node_id?: string;
    target_node_id?: string;
  };

  type EditorAgent = {
    goal?: string;
    maxRounds?: number;
    maxTools?: number;
    parallelism?: number;
    profile?: string;
  };

  type EditorConfig = {
    document?: Record<string, any>;
    files?: EditorFileReference[];
    metadata?: Record<string, any>;
    parameters?: EditorParameters;
    schemaVersion?: number;
  };

  type EditorFileReference = {
    fileId?: string;
    purpose?: string;
    referenceKey?: string;
    version?: string;
  };

  type EditorModelSelection = {
    connectionId?: string;
    modelId?: string;
  };

  type EditorParameters = {
    agent?: EditorAgent;
    mode?: string;
    modelParameterSchemaId?: string;
    modelParameters?: Record<string, any>;
    modelSelection?: EditorModelSelection;
    values?: Record<string, any>;
  };

  type EditorQuote = {
    available_micros?: number;
    compiler_version?: string;
    confirmable?: boolean;
    expires_at?: string;
    final_prompt?: string;
    quote_detail?: Record<string, any>;
    quote_micros?: number;
    reference_mapping?: ReferenceMapping[];
  };

  type EmailChangeCompleteRequest = {
    expected_revision: string;
  };

  type EmailChangeStartRequest = {
    expected_revision: string;
    new_email: string;
  };

  type EmailChangeVerifyRequest = {
    code: string;
    side: string;
  };

  type EmailLoginRequest = {
    email: string;
    password: string;
    persistent: boolean;
  };

  type EmailPasswordChangeRequest = {
    confirm_password: string;
    current_password: string;
    expected_credential_epoch: string;
    new_password: string;
  };

  type EmailSessionView = {
    absolute_expires_at: string;
    access_expires_at?: string;
    actor: MeView;
    credential_epoch: string;
    csrf_token: string;
    idle_expires_at: string;
    last_active_at: string;
    persistent: boolean;
    refresh_after_at?: string;
    refresh_generation?: string;
    server_time: string;
    session_id: string;
    session_protocol: string;
  };

  type EnableAnnouncementRequest = {
    command_id?: string;
    enabled?: boolean;
    expected_version?: string;
  };

  type Episode = {
    confirmed_structure_id?: string;
    current_structure_id?: string;
    id?: string;
    inherit_status?: EpisodeInheritStatus;
    is_delete?: boolean;
    org_id?: string;
    previous_episode_id?: string;
    project_id?: string;
    revision?: number;
    script_version_id?: string;
    seq_no?: number;
    span_end?: number;
    span_start?: number;
    split_set_id?: string;
    title?: string;
  };

  type EpisodeAssembly = {
    commands: string[];
    continuity: string;
    digest?: string;
    sample?: EpisodeSampleShot[];
  };

  type EpisodeBoundary = {
    seq_no?: number;
    source_lineage_id?: string;
    span_end?: number;
    span_start?: number;
    title?: string;
  };

  type EpisodeDefinition = {
    description?: string;
    entry_id?: string;
    image_id?: string;
    image_revision?: number;
    image_sha256?: string;
    kind?: string;
    name?: string;
    version_id?: string;
  };

  type EpisodeDelivery = {
    command_id?: string;
    first_node_id?: string;
    run_id?: string;
    session_id?: string;
    shot_titles?: string[];
  };

  type EpisodeInheritStatus =
    "not_inherited" | "pending" | "inherited" | "retained" | "invalidated";

  type EpisodeMapping = {
    episode_id?: string;
    inherit_status?: EpisodeInheritStatus;
    previous_episode_id?: string;
  };

  type EpisodeProduction = {
    canvas_id?: string;
    continuity?: string;
    definitions?: EpisodeDefinition[];
    episode_id?: string;
    needs_review?: boolean;
    revision?: number;
    scenes?: EpisodeScene[];
    title?: string;
  };

  type EpisodeReference = {
    entry_id?: string;
    image_id?: string;
    image_revision?: number;
    kind?: string;
    version_id?: string;
  };

  type EpisodeSampleShot = {
    asset_id?: string;
    node_id?: string;
    revision?: number;
    shot_digest?: string;
  };

  type EpisodeScene = {
    deliveries?: EpisodeDelivery[];
    source?: EpisodeSource;
    title?: string;
  };

  type EpisodeSettings = {
    expected_revision?: number;
    references?: EpisodeReference[];
  };

  type EpisodeSource = {
    continuity?: string;
    end?: number;
    episode_id?: string;
    lineage_id?: string;
    source_id?: string;
    start?: number;
    version_id?: string;
    version_span?: boolean;
  };

  type EpisodeTakeChoice = {
    asset_id: string;
    command_id: string;
    continuity: string;
    node_id: string;
    previous_asset_id?: string;
    previous_revision?: number;
    revision: number;
    shot_digest: string;
  };

  type EpisodeText = {
    content_hash?: string;
    episode_id?: string;
    script_version_id?: string;
    span_end?: number;
    span_start?: number;
    text?: string;
  };

  type EpisodeView = {
    candidate?: SplitSet;
    episodes?: Episode[];
    head?: VersionHead;
    locked_episode_ids?: string[];
    version_id?: string;
  };

  type estimateGenerationParams = {
    /** 项目UUID */
    pid: string;
  };

  type EvalCaseView = {
    active: boolean;
    createdAt: string;
    datasetId: string;
    expectations: Record<string, any>;
    id: string;
    input: Record<string, any>;
    rubric: Record<string, any>;
    sourceType: "manual" | "captured_from_run";
    tags: string[];
    title: string;
    version: number;
  };

  type EvalDatasetView = {
    active: boolean;
    caseCount?: number;
    createdAt: string;
    description: string;
    domain: "ingestion" | "routing" | "retrieval" | "hitl" | "e2e";
    id: string;
    name: string;
    slug: string;
    updatedAt: string;
    version: number;
  };

  type EvalJudgeLimits = {
    concurrency: number;
    maxTokensBudget: number;
    modelKey?: string;
    temperature: number;
  };

  type EvalRunCaseScore = {
    caseId: string;
    caseVersion: number;
    latencyMs: number;
    overallScore: number;
    passed: boolean;
    scores: Record<string, any>;
    totalTokens: number;
  };

  type EvalRunDetail = {
    results: EvalRunCaseScore[];
    run: EvalRunView;
  };

  type EvalRunView = {
    baselineRunId?: string;
    createdAt: string;
    finishedAt?: string;
    gateResult: EvalRunViewGateResult;
    id: string;
    status: "queued" | "running" | "passed" | "failed" | "error";
    suiteId: string;
    summaryMetrics: Record<string, any>;
    triggerSource: "admin_manual" | "ci_api" | "scheduled";
  };

  type EvalRunViewGateResult = {
    abortReason?: string;
    checks: EvalRunViewGateResultChecks[];
    diff?: EvalRunViewGateResultDiff[];
    passed: boolean;
  };

  type EvalRunViewGateResultChecks = {
    actual: number;
    metric: string;
    operator: ">=" | "<=";
    passed: boolean;
    threshold: number;
  };

  type EvalRunViewGateResultDiff = {
    baselineScore?: number;
    candidateScore?: number;
    caseId: string;
    delta?: number;
    status:
      "improved" | "regressed" | "unchanged" | "new" | "changed" | "removed";
  };

  type EvalSuiteView = {
    active: boolean;
    baselineRunId?: string;
    createdAt: string;
    datasetId: string;
    description: string;
    graders: EvalSuiteViewGraders[];
    id: string;
    judgeConfig: EvalJudgeLimits;
    name: string;
    slug: string;
    thresholds: Record<string, any>;
    updatedAt: string;
  };

  type EvalSuiteViewGraders = {
    id: string;
    params?: Record<string, any>;
    weight: number;
  };

  type ExportInput = {
    items?: ExportItem[];
  };

  type ExportItem = {
    id?: string;
    version_id?: string;
  };

  type ExportJob = {
    artifact_id?: string | null;
    asset_id?: string | null;
    attempt?: number;
    created_at?: string;
    failure_code?: string | null;
    id?: string;
    output_kind?:
      "video" | "audio" | "media_bundle" | "fcpxml" | "xmeml" | "jianying";
    progress?: number;
    project_id?: string;
    revision?: number;
    settings?: ExportSettings;
    sha256?: string | null;
    source?: Source;
    stage?: ExportStage;
    status?: MediatoolStatus;
    updated_at?: string;
  };

  type ExportJobResponse = {
    artifact_id?: string | null;
    asset_id?: string | null;
    attempt?: number;
    created_at?: string;
    failure_code?: string | null;
    id?: string;
    output_kind?:
      "video" | "audio" | "media_bundle" | "fcpxml" | "xmeml" | "jianying";
    progress?: number;
    project_id?: string;
    revision?: number;
    settings?: ExportSettings;
    sha256?: string | null;
    source?: Source;
    stage?: ExportStage;
    status?: MediatoolStatus;
    updated_at?: string;
  };

  type exportLogCenterParams = {
    /** environment */
    environment?: string;
    /** lookup */
    lookup?: string;
    /** group */
    group?: string;
    /** from */
    from?: string;
    /** to */
    to?: string;
    /** service */
    service?: string;
    /** outcome */
    outcome?: string;
    /** Minimum observed step duration in milliseconds */
    min_ms?: string;
    /** q */
    q?: string;
    /** cursor */
    cursor?: string;
  };

  type exportMediaLibraryPackageParams = {
    /** personal/project */
    scope?: string;
    /** 项目UUID */
    project_id?: string;
  };

  type ExportPage = {
    items?: ExportJob[];
    next_cursor?: string | null;
  };

  type ExportPreview = {
    artifact?: Artifact;
    asset?: AssetSummary;
    expires_at?: string;
    job_id?: string;
    launch_url?: string;
    revision?: number;
    sha256?: string;
    url?: string;
    waveform?: ExportWaveformPreview;
  };

  type ExportSettings = {
    destination?: "canvas" | "local";
    file_name?: string;
    resolution?: 480 | 720 | 1080 | 1440 | 2160;
  };

  type ExportStage =
    | "queued"
    | "downloading"
    | "rendering"
    | "encoding"
    | "previews"
    | "verifying"
    | "review"
    | "cancelling"
    | "complete"
    | "failed"
    | "cancelled";

  type ExportWaveformPreview = {
    expires_at?: string;
    height?: number;
    url?: string;
    width?: number;
  };

  type ExtractionWarning = {
    code?: string;
    count?: number;
    paragraph?: number;
  };

  type FavoriteInput = {
    expected_revision?: number;
    favorite?: boolean;
  };

  type favoriteSystemVoiceParams = {
    /** 项目UUID */
    pid: string;
    /** 系统音色 */
    speaker: string;
  };

  type FileImportControlRequest = {
    expected_revision?: number;
  };

  type FileImportRequest = {
    asset_ids?: string[];
    base_version_id?: string;
    expected_revision?: number;
    rights_confirmed?: boolean;
  };

  type FolderCover = {
    asset_id?: string;
    project_id?: string;
  };

  type GatewayAddCredentialRequest = {
    access_key_id?: string;
    api_key?: string;
    max_concurrency?: number;
    name?: string;
    quota_group?: string;
    rotate_credential_id?: string;
    rpm_limit?: number;
    secret_key?: string;
    weight?: number;
  };

  type GatewayArrival = {
    applicationId?: string;
    callerService?: string;
    clientRequestId?: string;
    createdAt?: string;
    effectiveRpm?: number;
    finishedAt?: string;
    httpStatus?: number;
    id?: string;
    instance?: string;
    integrationId?: string;
    operation?: string;
    outcome?: string;
    retryAfterSeconds?: number;
    traceId?: string;
    trafficClass?: string;
  };

  type GatewayArrivalCount = {
    callerService?: string;
    count?: number;
    httpStatus?: number;
    operation?: string;
    outcome?: string;
  };

  type GatewayBatchDeleteRequest = {
    ids?: string[];
  };

  type GatewayBatchEnabledRequest = {
    enabled?: boolean;
    ids?: string[];
  };

  type GatewayBillingConfigUpdateRequest = {
    default_sale_multiplier: string;
    usd_to_cny_rate: string;
  };

  type GatewayCapability = "chat" | "embedding" | "image" | "video" | "audio";

  type GatewayChannelsResponse = {
    channels?: Channel[];
  };

  type GatewayCircuitState = {
    failures?: number;
    fires?: number;
    lastChange?: string;
    rejects?: number;
    state?: string;
    successes?: number;
    target?: string;
  };

  type GatewayConsumer = {
    actor_id?: string;
    application_id?: string;
    budget?: number;
    created_at?: string;
    expires_at?: string;
    grant_id?: string;
    held?: number;
    model_code?: string;
    model_id?: string;
    name?: string;
    project_id?: string;
    rpm_limit?: number;
    scope_id?: string;
    spent?: number;
    state?: string;
    traffic_class?: string;
  };

  type GatewayDecision = {
    attemptNo?: number;
    entries?: GatewayRouteEntry[];
    instance?: string;
    observedAt?: string;
    order?: string[];
  };

  type GatewayDependencyCheck = {
    dependency?: string;
    durationMs?: number;
    ok?: boolean;
  };

  type GatewayDirectory = {
    members?: GatewayMember[];
    options?: GatewayReviewedOption[];
    reviewed?: GatewayReviewedMember[];
    service?: GatewayService;
  };

  type GatewayDispatchObservation = {
    attempts?: GatewayObservedAttempt[];
    completedAt?: string;
    createdAt?: string;
    decisions?: GatewayDecision[];
    freezeId?: string;
    id?: string;
    protocol?: string;
    requestId?: string;
    settlementStatus?: string;
    status?: string;
    strategy?: string;
    updatedAt?: string;
  };

  type GatewayEgress = {
    attempt_no?: number;
    cached_tokens?: number;
    channel_id?: string;
    channel_name?: string;
    connector?: string;
    credential_id?: string;
    delivery_failed?: boolean;
    failure_code?: string;
    finished_at?: string;
    id?: string;
    input_tokens?: number;
    member_release_id?: string;
    output_tokens?: number;
    proof_kind?: string;
    protocol?: string;
    purchase_estimated?: boolean;
    purchase_micros?: number;
    purchase_version_id?: string;
    request_id?: string;
    response_model?: string;
    route_id?: string;
    started_at?: string;
    state?: string;
    target_model?: string;
    ttft_ms?: number;
  };

  type GatewayExecutionLimit = {
    rpm: number;
  };

  type GatewayFetchModelsRequest = {
    access_key_id?: string;
    allow_private_network?: boolean;
    api_format?: APIFormat;
    api_key?: string;
    base_url?: string;
    channel_id?: string;
    headers?: Record<string, any>;
    preset_id?: string;
    secret_key?: string;
  };

  type GatewayInspection = {
    admittedMinute?: number;
    circuits?: GatewayCircuitState[];
    counts?: GatewayArrivalCount[];
    dispatches?: GatewayDispatchObservation[];
    instance?: string;
    journalAvailable?: boolean;
    observedAt?: string;
    pending?: number;
    protection?: GatewayProtection;
    readiness?: GatewayReadiness;
    recent?: GatewayArrival[];
    since?: string;
  };

  type GatewayLogicalModelsResponse = {
    models?: LogicalModel[];
  };

  type GatewayMember = {
    member_id?: string;
    preference?: number;
    priority?: number;
  };

  type GatewayMemberReview = {
    actor_id?: string;
    member_id?: string;
    operation_key?: string;
    reason?: string;
    reviewed_at?: string;
  };

  type GatewayModelPage = {
    models?: LogicalModel[];
    page?: number;
    page_size?: number;
    total?: number;
  };

  type GatewayObservedAttempt = {
    attemptNo?: number;
    finishedAt?: string;
    firstContentMs?: number;
    id?: string;
    memberReleaseId?: string;
    routeId?: string;
    startedAt?: string;
    status?: string;
    upstreamModelId?: string;
  };

  type GatewayPolicy = {
    actor_id?: string;
    max_attempts?: number;
    model_id?: string;
    strategy?: string;
    updated_at?: string;
  };

  type GatewayPresetsResponse = {
    presets?: ProviderPreset[];
  };

  type GatewayProbeResult = {
    error_message?: string;
    latency_ms?: number;
    model_count?: number;
    ok?: boolean;
    preview?: string;
    status_code?: number;
    ttft_ms?: number;
  };

  type GatewayProtection = {
    breakerVersion?: string;
    callerLimit?: number;
    errorPercent?: number;
    executionLimit?: number;
    limiterVersion?: string;
    minimumSamples?: number;
    probeVersion?: string;
    resetMs?: number;
    windowMs?: number;
  };

  type GatewayQuickConnectRequest = {
    access_key_id?: string;
    allow_private_network?: boolean;
    api_format?: APIFormat;
    api_key?: string;
    base_url?: string;
    headers?: Record<string, any>;
    name?: string;
    preset_id: string;
    secret_key?: string;
  };

  type GatewayQuickConnectResponse = {
    activated_count?: number;
    channel?: Channel;
    latency_ms?: number;
    pending_count?: number;
    source?: string;
    total_models?: number;
  };

  type GatewayQuoteRequest = {
    cache_write_tokens?: number;
    cached_input_tokens?: number;
    count?: number;
    input_tokens?: number;
    model_code: string;
    option_key?: string;
    output_tokens?: number;
    reference_count?: number;
    seconds?: number;
    upstream_cost?: string;
    upstream_currency?: string;
  };

  type GatewayQuoteResponse = {
    credits?: number;
    currency?: string;
    deterministic?: boolean;
    display_unit_summary?: string;
    effective_fx?: string;
    effective_multiplier?: string;
    model_code?: string;
    sale_micros?: number;
  };

  type GatewayReadiness = {
    checkedAt?: string;
    checks?: GatewayDependencyCheck[];
    failed?: string[];
    ready?: boolean;
    validUntil?: string;
  };

  type GatewayRequestLogsResponse = {
    requests?: RequestLogRecord[];
  };

  type GatewayReviewedMember = {
    channel_id?: string;
    channel_name?: string;
    credential_id?: string;
    credential_name?: string;
    eligible?: boolean;
    expires_at?: string;
    max_concurrency?: number;
    member_id?: string;
    route_id?: string;
    rpm_limit?: number;
    upstream_id?: string;
    verified_at?: string;
  };

  type GatewayReviewedOption = {
    channel_id?: string;
    channel_name?: string;
    credential_id?: string;
    credential_name?: string;
    expires_at?: string;
    max_concurrency?: number;
    route_id?: string;
    rpm_limit?: number;
    upstream_id?: string;
  };

  type GatewayRouteEntry = {
    binding?: string;
    capacity?: number;
    freeSlots?: number;
    group?: string;
    member?: string;
    priority?: number;
    remainingRequests?: number;
    share?: number;
    status?: string;
  };

  type GatewayService = {
    active?: number;
    active_grants?: number;
    available_priority?: number;
    capability?: string;
    code?: string;
    configured?: boolean;
    driver?: string;
    earliest_expiry?: string;
    eligible_members?: number;
    enabled?: boolean;
    last_request?: string;
    latest_verification?: string;
    max_attempts?: number;
    members?: number;
    model_id?: string;
    name?: string;
    preferred_priority?: number;
    primary_member_id?: string;
    recent_requests?: number;
    rpm?: number;
    sample_at?: string;
    sample_failure?: string;
    sample_fresh?: boolean;
    sample_request?: string;
    sample_result?: string;
    sampled_at?: string;
    settled?: number;
    slots?: number;
    strategy?: string;
    uncertain?: number;
  };

  type GatewaySettings = {
    max_attempts?: number;
    members?: GatewayMember[];
    model_id?: string;
    strategy?: string;
  };

  type GatewayTrafficPage = {
    has_more?: boolean;
    items?: GatewayTrafficRow[];
    summary?: GatewayTrafficSummary;
  };

  type GatewayTrafficRow = {
    actor_id?: string;
    attempts?: GatewayEgress[];
    capability?: string;
    charged_credits?: number;
    consumer_name?: string;
    created_at?: string;
    grant_id?: string;
    hold_closed?: boolean;
    id?: string;
    model_code?: string;
    model_id?: string;
    origin?: string;
    project_id?: string;
    protocol?: string;
    release_id?: string;
    released_credits?: number;
    reserved_credits?: number;
    routing_group?: string;
    run_id?: string;
    sale_micros?: number;
    scope_id?: string;
    source?: string;
    state?: string;
    strategy?: string;
    stream?: boolean;
    updated_at?: string;
  };

  type GatewayTrafficSummary = {
    avg_ms?: number;
    charged_credits?: number;
    failed?: number;
    limited_attempts?: number;
    p50_ms?: number;
    p95_ms?: number;
    provisional?: number;
    purchase_micros?: number;
    recovered?: number;
    released?: number;
    requests?: number;
    rerouted?: number;
    sale_micros?: number;
    settled?: number;
    since?: string;
    switched?: number;
    ttft_samples?: number;
    uncertain?: number;
    until?: string;
  };

  type GatewayUpdateCredentialRequest = {
    max_concurrency?: number;
    name?: string;
    quota_group?: string;
    rpm_limit?: number;
    state?: CredentialState;
    weight?: number;
  };

  type GenerationConfig = {
    capability?: string;
    inputs?: GenerationReference[];
    mode?: string;
    model_profile_id?: string | null;
    output_count?: number;
    params?: Record<string, any>;
    prompt?: string;
    version?: number;
  };

  type GenerationEstimate = {
    basis?: string;
    credits?: string;
    kind?: string;
    maximum_credits?: string;
    quantity?: string;
    reused?: boolean;
  };

  type GenerationEstimateRequest = {
    draft?: PromptDraft;
    force_regenerate?: boolean;
  };

  type GenerationReference = {
    media_asset_id?: string;
    role?: string;
  };

  type getAdminCreditFlowParams = {
    /** 近 7、30 或 90 个北京时间自然日 */
    days?: number;
    /** 受款空间 */
    scope_id?: string;
  };

  type getAdminCreditHeatmapParams = {
    /** 自然年（北京时间），默认当年 */
    year?: number;
    /** 受款空间 */
    scope_id?: string;
  };

  type getAdminCreditSettlementParams = {
    /** 请求号或原结算流水号 */
    id: string;
  };

  type getAgentControlStatusParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 原控制请求UUID */
    request_id?: string;
  };

  type getAgentEpisodeProductionParams = {
    /** 项目UUID */
    pid: string;
    /** 分集UUID */
    eid: string;
  };

  type getAgentMessageParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 消息身份 */
    messageId: string;
  };

  type getAgentRunParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
  };

  type getAgentSceneTimelineParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 分镜交付运行UUID */
    rid: string;
  };

  type getAgentSessionParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
  };

  type getAgentShotFieldParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 建议回执UUID */
    proposal: string;
  };

  type getAgentSubmissionParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 原请求UUID */
    requestId: string;
  };

  type getAiGatewayRequestParams = {
    /** 请求 ID */
    id: string;
  };

  type getAiGatewayRequestSummaryParams = {
    /** 模型 */
    model?: string;
    /** 状态 */
    state?: string;
  };

  type getBibleEntryParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type getBibleVersionParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
    /** Version UUID */
    version: string;
  };

  type getCanvasInformationParams = {
    /** 画布UUID */
    id: string;
    /** 明细页，从1开始 */
    page?: number;
    /** 每页数量，默认20 */
    page_size?: number;
  };

  type getCanvasParams = {
    /** 画布UUID */
    id: string;
  };

  type getCharacterTurnaroundParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 批量时指定角色UUID */
    entry_id?: string;
  };

  type getCreationAnalyticsParams = {
    /** personal (default) or platform; current platform permission required */
    scope?: string;
    /** Inclusive RFC3339 accepted-operation time, default last 7d */
    from?: string;
    /** Exclusive RFC3339 accepted-operation time, maximum range 31d */
    to?: string;
    /** Exact accessible project UUID */
    project_id?: string;
    /** Immutable model profile version UUID */
    model_id?: string;
    /** canvas, agent, pipeline, batch or system */
    origin?: string;
  };

  type getCreditWalletParams = {
    /** 每页数量，默认20 */
    limit?: number;
    /** 上一页的游标 */
    cursor?: string;
  };

  type getCurrentAgentSubmissionParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
  };

  type getDiagnosticLogParams = {
    /** Opaque diagnostic record UUID */
    id: string;
  };

  type getDiagnosticsOverviewParams = {
    /** Inclusive UTC RFC3339 time, default last 24h */
    from?: string;
    /** Exclusive UTC RFC3339 time, maximum range 7d */
    to?: string;
    /** Connected service: backend */
    service?: string;
    /** info, warn or error */
    level?: string;
    /** Exact request UUID */
    request_id?: string;
    /** Exact lowercase trace ID */
    trace_id?: string;
  };

  type getEffectiveHitlPolicyParams = {
    /** 项目 ID */
    projectId?: string;
  };

  type getEvalRunParams = {
    /** 评测 ID */
    id: string;
  };

  type getGatewayDirectoryParams = {
    /** 服务 ID */
    id: string;
  };

  type getGatewayProtectionParams = {
    /** 应用 ID */
    id: string;
  };

  type getHitlMetricsParams = {
    /** 项目 ID */
    projectId?: string;
  };

  type getLogCenterAnalyticsParams = {
    /** environment */
    environment?: string;
    /** from */
    from?: string;
    /** to */
    to?: string;
    /** service */
    service?: string;
    /** outcome */
    outcome?: string;
  };

  type getMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type getMediaExportParams = {
    /** Export UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type getMediaLibraryItemParams = {
    /** 条目UUID */
    item_id: string;
    /** personal/project */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
  };

  type getMediaLibraryPackageParams = {
    /** 导入批次UUID */
    job_id: string;
  };

  type getMediaLibraryStorageUsageParams = {
    /** personal/project；默认personal */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
  };

  type getMediaPreviewParams = {
    /** 项目UUID */
    pid: string;
    /** 媒体UUID */
    asset_id: string;
  };

  type getMediaPurgeParams = {
    /** 清理UUID */
    job_id: string;
  };

  type getMediaTransferParams = {
    /** 转移UUID */
    job_id: string;
  };

  type getMemoryHealthOverviewParams = {
    /** projectId */
    projectId?: string;
  };

  type getMySecurityEventsParams = {
    /** Continuation cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Supported security event action */
    action?: string;
    /** Inclusive RFC3339 timestamp */
    from?: string;
    /** Exclusive RFC3339 timestamp */
    to?: string;
  };

  type getNotificationParams = {
    /** Inbox notification UUID */
    id: string;
  };

  type getOperationBatchParams = {
    /** Batch UUID */
    id: string;
    /** 项目UUID */
    project_id: string;
  };

  type getOperationParams = {
    /** Operation UUID */
    id: string;
    /** 项目UUID */
    project_id: string;
  };

  type getOperationTextParams = {
    /** 原任务 ID */
    id: string;
    /** 项目 ID */
    project_id: string;
  };

  type getPersonalCreditActivityParams = {
    /** 北京时间的自然年，默认本年 */
    year?: number;
  };

  type getPlatformNotificationAuditParams = {
    /** Announcement UUID */
    id: string;
  };

  type getPlatformNotificationParams = {
    /** Announcement UUID */
    id: string;
  };

  type getPlatformSecurityEventsParams = {
    /** Continuation cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Supported security event action */
    action?: string;
    /** Inclusive RFC3339 timestamp */
    from?: string;
    /** Exclusive RFC3339 timestamp */
    to?: string;
    /** Exact actor UUID */
    actor_id?: string;
    /** Exact target user UUID */
    target_user_id?: string;
    /** Exact team UUID */
    team_id?: string;
  };

  type getPlatformUserExportParams = {
    /** Export ID */
    id: string;
  };

  type getPlatformUserParams = {
    /** User UUID */
    id: string;
  };

  type getPlatformUserStatisticsParams = {
    /** Filter */
    search?: string;
    /** Account status */
    status?: string;
    /** Platform role */
    platform_role?: string;
    /** Verified email */
    verified?: boolean;
    /** Available team member */
    in_team?: boolean;
    /** Directory order */
    order?: string;
    /** Created from inclusive RFC3339 */
    from?: string;
    /** Created before RFC3339 */
    to?: string;
  };

  type getProjectBudgetParams = {
    /** 项目ID */
    pid: string;
  };

  type getProjectCopyParams = {
    /** 复制任务UUID */
    id: string;
  };

  type getProjectCreationParams = {
    /** 原创建UUID幂等键 */
    key: string;
  };

  type getProjectModelDefaultsParams = {
    /** 项目UUID */
    pid: string;
  };

  type getProjectParams = {
    /** 项目UUID */
    pid: string;
  };

  type getProjectParsingQualityParams = {
    /** 项目 ID */
    pid: string;
  };

  type getProviderLogoParams = {
    /** Logo asset UUID */
    id: string;
  };

  type getPublishedWorkParams = {
    /** 作品UUID */
    work_id: string;
  };

  type getRunInteractionParams = {
    /** 项目 UUID */
    pid: string;
    /** 会话 UUID */
    sid: string;
    /** 运行 UUID */
    rid: string;
  };

  type getScriptEpisodeSourceTextParams = {
    /** 正式分集UUID */
    eid: string;
    /** 包含起点，Unicode scalar */
    from: number;
    /** 不包含终点，最多65536scalar */
    to: number;
  };

  type getScriptFileImportParams = {
    /** Project UUID */
    pid: string;
    /** Import UUID */
    id: string;
  };

  type getScriptOccurrenceSheetParams = {
    /** 项目 ID */
    pid: string;
    /** 已确认结构 ID */
    structure: string;
    /** 场次键 */
    scene: string;
  };

  type getScriptSourceParams = {
    /** 项目UUID */
    pid: string;
    /** 稳定来源lineageUUID */
    lineage: string;
    /** 历史版本UUID */
    version_id?: string;
  };

  type getScriptSourceSnapshotParams = {
    /** 项目UUID */
    pid: string;
    /** 来源快照UUID */
    sid: string;
  };

  type getScriptSourceWriteParams = {
    /** 项目UUID */
    pid: string;
    /** 保存意图UUID */
    wid: string;
  };

  type getScriptSplitConfirmationParams = {
    /** 项目UUID */
    pid: string;
    /** 不可变剧本版本UUID */
    vid: string;
    /** 确认UUID */
    cid: string;
  };

  type getScriptVersionSourceTextParams = {
    /** 项目UUID */
    pid: string;
    /** 不可变剧本版本UUID */
    vid: string;
    /** 包含起点，Unicode scalar */
    from: number;
    /** 不含终点，最多65536scalar */
    to: number;
  };

  type getScriptWorkspaceParams = {
    /** 项目UUID */
    pid: string;
  };

  type getSharedProfileParams = {
    /** Share token */
    token: string;
  };

  type getStyleLibraryItemParams = {
    /** 风格ID */
    id: string;
  };

  type getSubjectCommandParams = {
    /** 原永久命令UUID */
    key: string;
  };

  type getSubjectMediaParams = {
    /** 主体UUID */
    id: string;
    /** 不可变版本UUID */
    version: string;
    /** 该版本正式媒体绑定UUID */
    binding: string;
  };

  type getSubjectParams = {
    /** 主体UUID */
    id: string;
  };

  type getSubjectSourceParams = {
    /** 资产条目UUID */
    item_id: string;
  };

  type getSubjectVersionParams = {
    /** 主体UUID */
    id: string;
    /** 不可变版本UUID */
    version: string;
  };

  type getSubjectVoiceCommandParams = {
    /** 永久命令UUID */
    key: string;
  };

  type getSubjectVoiceJobParams = {
    /** 任务UUID */
    job_id: string;
  };

  type getTeamCreditsParams = {
    /** Team UUID */
    id: string;
    /** Initiating account */
    user_id?: string;
    /** Project UUID */
    project_id?: string;
    /** Task UUID */
    request_id?: string;
    /** Inclusive RFC3339 timestamp */
    from?: string;
    /** Exclusive RFC3339 timestamp */
    to?: string;
    /** Movement cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
  };

  type getTeamMemberExportParams = {
    /** Team ID */
    id: string;
    /** Export ID */
    eid: string;
  };

  type getTeamMemberParams = {
    /** Resource UUID */
    id: string;
    /** Resource UUID */
    uid: string;
  };

  type getTeamMemberStatisticsParams = {
    /** Team ID */
    id: string;
    /** Filter */
    search?: string;
    /** Membership status */
    status?: string;
    /** Team role */
    role?: string;
    /** Joined from inclusive RFC3339 */
    from?: string;
    /** Joined before RFC3339 */
    to?: string;
  };

  type getTeamParams = {
    /** Resource UUID */
    id: string;
  };

  type getTeamSecurityEventsParams = {
    /** Continuation cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Supported security event action */
    action?: string;
    /** Inclusive RFC3339 timestamp */
    from?: string;
    /** Exclusive RFC3339 timestamp */
    to?: string;
    /** Resource UUID */
    id: string;
  };

  type getUserGovernanceReceiptParams = {
    /** Account ID */
    id: string;
    /** Original request UUID */
    request: string;
  };

  type GoalContract = {
    delivery?: GoalDeliverySpec;
    kind?: GoalKind;
    required_deliveries?: number;
    source?: CanvasSource;
  };

  type GoalDeliverySpec = {
    aspect_ratio?: string;
    duration_ms?: number;
    fps?: number;
    project_format?: OutputKind;
    source_start_ms?: number;
  };

  type GoalKind = "chat" | "production";

  type GovernanceMutation = {
    expected_revision?: string;
    reason?: string;
  };

  type GovernanceVersion = {
    expected_revision?: string;
  };

  type Head = {
    confirmed_version_id?: string;
    created_at?: string;
    current_version_id?: string;
    deleted?: boolean;
    id?: string;
    kind?: Kind;
    org_id?: string;
    project_id?: string;
    redirect_id?: string;
    revision?: number;
    updated_at?: string;
  };

  type HistoryPublicationInput = {
    description?: string;
    publish_prompt?: boolean;
    targets?: HistoryPublicationTarget[];
    title?: string;
  };

  type HistoryPublicationReceipt = {
    items?: HistoryPublicationResult[];
  };

  type HistoryPublicationResult = {
    error_code?: string;
    operation_id?: string;
    output_id?: string;
    status?: string;
    url?: string;
    work_id?: string;
  };

  type HistoryPublicationTarget = {
    operation_id?: string;
    output_id?: string;
  };

  type HistoryResponse = {
    next_cursor?: string;
    versions?: Version[];
  };

  type HitlInterruptView = {
    allowedActions: string[];
    createdAt: string;
    expiresAt: string;
    id: string;
    kind:
      | "clarification"
      | "plan_review"
      | "action_approval"
      | "checkpoint_handoff";
    projectId: string;
    resolutionAction?: string;
    runId: string;
    sessionId: string;
    status: "pending" | "resolved" | "expired" | "cancelled";
    summary: string;
    title: string;
  };

  type HitlMetricsView = {
    approvalRate: number;
    avgWaitMs: number;
    byKind: Record<string, any>;
    byResolutionAction: Record<string, any>;
    cancelled: number;
    editRate: number;
    expired: number;
    feedbackRate: number;
    pending: number;
    resolved: number;
    total: number;
  };

  type HitlPolicyView = {
    autoApproveToolNames: string[];
    forceInterruptToolNames: string[];
    id: string;
    interruptTimeoutSec: number;
    mode: "strict" | "balanced" | "autonomous";
    requirePlanReviewMinSteps: number;
    scopeId: string;
    scopeType: "global" | "project" | "session";
    updatedAt: string;
  };

  type ImageReference = {
    media?: MediaFact;
    role?: ImageRole;
  };

  type ImageRole =
    | "primary"
    | "front"
    | "side"
    | "back"
    | "turnaround_sheet"
    | "expression_sheet";

  type ImpactProof = {
    aliases?: number;
    current_lines?: number;
    historical_lines?: number;
    revision?: number;
    sha256?: string;
  };

  type ImportFile = {
    asset_id?: string;
    attempt?: number;
    failure_code?: string;
    file_name?: string;
    position?: number;
    source_id?: string;
    source_lineage_id?: string;
    status?: ImportFileStatus;
    warnings?: ExtractionWarning[];
  };

  type ImportFileStatus = "queued" | "succeeded" | "failed";

  type ImportJob = {
    active_io?: boolean;
    attempt?: number;
    can_control?: boolean;
    cancellation_requested?: boolean;
    created_at?: string;
    expected_script_revision?: number;
    failure_code?: string;
    files?: ImportFile[];
    id?: string;
    latest_script_revision?: number;
    latest_version_id?: string;
    needs_reconciliation?: boolean;
    project_id?: string;
    reconciliation_requested?: boolean;
    retryable?: boolean;
    revision?: number;
    stage?: ImportStage;
    status?: ImportStatus;
    updated_at?: string;
  };

  type ImportPage = {
    current_actor_id?: string;
    current_org_id?: string;
    items?: ImportJob[];
    next_after?: number;
  };

  type importScriptSourcesParams = {
    /** 项目UUID */
    pid: string;
  };

  type ImportStage =
    | "queued"
    | "extracting"
    | "normalizing"
    | "storing"
    | "committing"
    | "completed"
    | "failed"
    | "cancelling"
    | "awaiting_reconciliation";

  type ImportStatus =
    | "queued"
    | "running"
    | "partial"
    | "succeeded"
    | "failed"
    | "cancel_requested"
    | "cancelled";

  type InboxNotification = {
    action_path?: string;
    announcement_id?: string;
    body?: string;
    category?: string;
    id?: string;
    inbox_seq?: string;
    occurred_at?: string;
    read?: boolean;
    revision?: string;
    source_id?: string;
    source_kind?: string;
    status?: string;
    title?: string;
  };

  type Inline = {
    attrs?: ReferenceAttrs;
    text?: string;
    type?: string;
  };

  type InputSource = {
    canvas_id?: string;
    canvas_revision?: number;
    draft_id?: string;
    input_revision?: number;
    kind?: string;
    node_id?: string;
    revision?: number;
  };

  type inspectGatewayParams = {
    /** request_id */
    request_id?: string;
  };

  type installAgentSkillParams = {
    /** 项目UUID */
    pid: string;
  };

  type InteractionAnswer = {
    action:
      "approve" | "edit" | "provide_input" | "reject_with_feedback" | "cancel";
    answer?: string;
    decision_id: string;
    interaction_id: string;
    omit_step_ids?: string[];
  };

  type InteractionStep = {
    can_omit: boolean;
    step_id: string;
    title: string;
  };

  type InventoryCommand = {
    ack_invalidate?: boolean;
    choices?: LineChoice[];
    episode_id?: string;
    episode_revision?: number;
    request_key?: string;
    script_revision?: number;
    script_version_id?: string;
    source_hash?: string;
    structure_version?: number;
  };

  type InventoryPreview = {
    characters?: SceneSubject[];
    episode_id?: string;
    episode_revision?: number;
    lines?: SourceLine[];
    requires_ack?: boolean;
    script_revision?: number;
    script_version_id?: string;
    source_hash?: string;
    structure_version?: number;
    title?: string;
  };

  type Invitation = {
    canvas_invitation?: boolean;
    created_at?: string;
    email?: string;
    expires_at?: string;
    id?: string;
    inviter_id?: string;
    kind?: string;
    revision?: string;
    status?: string;
    team_id?: string;
    team_role?: string;
  };

  type InvitationListPage = {
    as_of?: string;
    items?: Invitation[];
    next_cursor?: string;
  };

  type InvitationPreview = {
    already_accepted?: boolean;
    canvas_invitation?: boolean;
    expires_at?: string;
    kind?: string;
    team_id?: string;
    team_name?: string;
    team_role?: string;
  };

  type InvitationTokenRequest = {
    token?: string;
  };

  type IssuedConsumer = {
    expires_in?: number;
    grant_id?: string;
    token?: string;
  };

  type issuePendingAiCreditGrantParams = {
    /** 赠送单 ID */
    id: string;
  };

  type ItemResult = {
    code?: string;
    favorite?: boolean;
    id?: string;
    revision?: number;
    status?: string;
  };

  type Kind = "character" | "location" | "prop";

  type LabelAllocation = {
    labelKind?: string;
    ordinal?: number;
  };

  type LabelState = {
    allocations?: Record<string, any>;
    highWater?: Record<string, any>;
  };

  type leaveTeamParams = {
    /** Resource UUID */
    id: string;
  };

  type LibraryAction =
    | "create_folder"
    | "update_folder"
    | "delete_folder"
    | "create_text"
    | "update_item"
    | "move_items"
    | "recycle_items"
    | "restore_items"
    | "remove_items";

  type LibraryAssetSummary = {
    byte_size?: number;
    duration_ms?: number | null;
    file_name?: string;
    height?: number | null;
    id?: string;
    kind?: string;
    mime_type?: string;
    revision?: number;
    width?: number | null;
  };

  type LibraryCommand = {
    action?: LibraryAction;
    expected_folder_revision?: number;
    expected_item_revision?: number;
    expected_revision?: number;
    folder?: LibraryFolderInput | null;
    folder_id?: string | null;
    item_id?: string | null;
    items?: LibraryItemRevision[];
    metadata?: LibraryMetadata | null;
    scope?: LibraryScope;
    target_folder_id?: string | null;
  };

  type LibraryFolder = {
    created_at?: string;
    id?: string;
    library_id?: string;
    library_kind?: LibraryKind;
    name?: string;
    parent_id?: string | null;
    position?: number;
    revision?: number;
    style?: string;
    theme?: string;
    updated_at?: string;
  };

  type LibraryFolderInput = {
    name?: string;
    parent_id?: string | null;
    style?: string;
    theme?: string;
  };

  type LibraryItemChange = {
    asset_id?: string | null;
    catalog_state?: LibraryItemState;
    folder_id?: string | null;
    id?: string;
    kind?: string;
    revision?: number;
    trashed_at?: string | null;
  };

  type LibraryItemDetail = {
    asset_id?: string | null;
    catalog_state?: LibraryItemState;
    category?: string;
    created_at?: string;
    favorite?: boolean;
    folder_id?: string | null;
    id?: string;
    kind?: string;
    media?: LibraryAssetSummary | null;
    note?: string;
    plain_text?: string | null;
    position?: number;
    revision?: number;
    source_label?: string;
    tags?: string[];
    title?: string;
    trashed_at?: string | null;
    updated_at?: string;
  };

  type LibraryItemRevision = {
    id?: string;
    revision?: number;
  };

  type LibraryItemState = "active" | "trashed" | "removed";

  type LibraryItemSummary = {
    asset_id?: string | null;
    catalog_state?: LibraryItemState;
    category?: string;
    created_at?: string;
    favorite?: boolean;
    folder_id?: string | null;
    id?: string;
    kind?: string;
    media?: LibraryAssetSummary | null;
    note?: string;
    position?: number;
    revision?: number;
    source_label?: string;
    tags?: string[];
    title?: string;
    trashed_at?: string | null;
    updated_at?: string;
  };

  type LibraryKind = "project" | "personal";

  type LibraryMediaPreview = {
    asset?: LibraryAssetSummary;
    expires_at?: string;
    renditions?: LibraryRenditionPreview[];
    url?: string;
  };

  type LibraryMetadata = {
    category?: string;
    favorite?: boolean;
    folder_id?: string | null;
    note?: string;
    plain_text?: string | null;
    source_label?: string;
    tags?: string[];
    title?: string;
  };

  type LibraryPage = {
    category_counts?: Record<string, any>;
    current_actor_id?: string;
    current_org_id?: string;
    folder_counts?: Record<string, any>;
    folders?: LibraryFolder[];
    items?: LibraryItemSummary[];
    library_id?: string;
    next_cursor?: string | null;
    page?: number;
    page_size?: number;
    revision?: number;
    scope?: LibraryScope;
    total?: number;
  };

  type LibraryReceipt = {
    current_actor_id?: string;
    current_org_id?: string;
    folder?: LibraryFolder | null;
    items?: LibraryItemChange[];
    library_id?: string;
    project_revision?: number | null;
    revision?: number;
    scope?: LibraryScope;
  };

  type LibraryRenditionPreview = {
    expires_at?: string;
    height?: number | null;
    kind?: string;
    url?: string;
    width?: number | null;
  };

  type LibraryRoleInput = {
    canvas_id?: string;
    image_id?: string;
    source?: string;
    subject_id?: string;
    subject_version_id?: string;
  };

  type LibraryScope = {
    kind?: LibraryKind;
    project_id?: string | null;
  };

  type LineChoice = {
    clear_speaker?: boolean;
    key?: string;
    speaker_binding?: SpeakerBinding;
    type?: string;
  };

  type listAdminCreditAccountMovementsParams = {
    /** 个人空间编号 */
    scope_id: string;
    /** 近 7、30 或 90 个北京时间自然日 */
    days?: number;
    /** 流转阶段 */
    kind?: string;
    /** 每页记录数 */
    limit?: number;
    /** 汇总截止时间，用于固定分页窗口 */
    as_of?: string;
    /** 下一页游标 */
    cursor?: string;
  };

  type listAdminCreditAccountsParams = {
    /** 近 7、30 或 90 个北京时间自然日 */
    days?: number;
    /** 用户名、邮箱或用户编号 */
    q?: string;
    /** 页码 */
    page?: number;
    /** 每页数量 */
    limit?: number;
  };

  type listAdminCreditMovementsParams = {
    /** 近 7、30 或 90 个北京时间自然日 */
    days?: number;
    /** 受款空间 */
    scope_id?: string;
    /** 流转阶段 */
    kind?: string;
    /** 每页记录数 */
    limit?: number;
    /** 汇总截止时间，用于固定分页窗口 */
    as_of?: string;
    /** 下一页游标 */
    cursor?: string;
  };

  type listAdminCreditOrdersParams = {
    /** 发放单状态 */
    state?: string;
    /** 空间、单号或业务凭据 */
    q?: string;
    /** 页码 */
    page?: number;
    /** 每页数量 */
    limit?: number;
  };

  type listAgentHistoryParams = {
    /** 页大小，默认20，最大50 */
    limit?: number;
    /** 历史游标 */
    cursor?: string;
  };

  type listAgentMemoryPreferencesParams = {
    /** 项目UUID */
    pid: string;
  };

  type listAgentMessagesParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
    /** 页大小，默认20，最大100 */
    limit?: number;
    /** 消息游标 */
    before?: string;
    /** 快照截止游标 */
    through: string;
  };

  type listAgentRunsParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 页大小，默认20，最大50 */
    limit?: number;
    /** 历史游标 */
    cursor?: string;
    /** 包含已受理的直接生成记录 */
    include_operations?: boolean;
  };

  type listAgentSessionsParams = {
    /** 项目UUID */
    pid: string;
    /** 页大小，默认20，最大50 */
    limit?: number;
    /** 历史游标 */
    cursor?: string;
  };

  type listAgentSkillsParams = {
    /** 项目UUID */
    pid: string;
  };

  type listAiGatewayModelsParams = {
    /** 页码 */
    page?: number;
    /** 每页条数 */
    page_size?: 10 | 20 | 50;
    /** 模型或渠道 */
    search?: string;
    /** 能力 */
    capability?: string;
  };

  type listAiGatewayRequestsParams = {
    /** 请求 ID */
    id?: string;
    /** 模型编码 */
    model?: string;
    /** 状态 */
    state?: string;
  };

  type listAssetCanvasesParams = {
    /** 当前或历史画布来源，默认current */
    collection?: "current" | "legacy";
    /** 仅本人收藏 */
    favorite_only?: boolean;
    /** 显式画布分类，默认canvas */
    kind?: "canvas" | "short_drama";
    /** 画布名称，最多256字符 */
    search?: string;
    /** 排序字段，默认updated */
    sort?: "updated" | "created";
    /** 顺序，默认desc */
    order?: "asc" | "desc";
    /** 创建时间下界，RFC3339，包含 */
    created_from?: string;
    /** 创建时间上界，RFC3339，不包含 */
    created_before?: string;
    /** 每页1..200，默认20 */
    limit?: number;
    /** 绑定身份、空间和全部筛选的游标 */
    cursor?: string;
  };

  type listBibleEntriesParams = {
    /** Return soft-deleted entries only */
    deleted?: boolean;
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Page size, maximum 200 */
    limit?: number;
    /** Opaque page cursor */
    cursor?: string;
  };

  type listBibleVersionsParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
    /** Page size, maximum 50 */
    limit?: number;
    /** Opaque page cursor */
    cursor?: string;
  };

  type listBibleVoicesParams = {
    /** Project UUID */
    pid: string;
    /** Page size, maximum 200 */
    limit?: number;
    /** Opaque page cursor */
    cursor?: string;
  };

  type listCanvasAssetTemplatesParams = {
    /** 模板分类，省略返回全部 */
    kind?: "canvas" | "short_drama";
  };

  type listCanvasAssistantSessionsParams = {
    /** 画布UUID */
    id: string;
  };

  type listCanvasesParams = {
    /** 项目UUID */
    pid: string;
  };

  type listCanvasOperationNodesParams = {
    /** 项目 UUID */
    pid: string;
    /** 画布 UUID */
    canvas_id: string;
    /** 仅读取该节点 */
    node_id?: string;
    /** 按节点分页的画布游标 */
    cursor?: string;
  };

  type listDiagnosticLogsParams = {
    /** Inclusive UTC RFC3339 time, default last 24h */
    from?: string;
    /** Exclusive UTC RFC3339 time, maximum range 7d */
    to?: string;
    /** Connected service: backend */
    service?: string;
    /** info, warn or error */
    level?: string;
    /** Exact request UUID */
    request_id?: string;
    /** Exact lowercase trace ID */
    trace_id?: string;
    /** Page size 1..100, default 50 */
    limit?: number;
    /** Signed actor/filter/snapshot cursor; expires after 10 minutes */
    cursor?: string;
  };

  type listEvalCasesParams = {
    /** datasetId */
    datasetId: string;
  };

  type ListEvalCasesResult = {
    items: EvalCaseView[];
  };

  type ListEvalDatasetsResult = {
    items: EvalDatasetView[];
  };

  type listEvalRunsParams = {
    /** suiteId */
    suiteId?: string;
    /** limit */
    limit?: number;
  };

  type ListEvalRunsResult = {
    items: EvalRunView[];
  };

  type ListEvalSuitesResult = {
    items: EvalSuiteView[];
  };

  type listGatewayConsumersParams = {
    /** model_id */
    model_id?: string;
  };

  type listGatewayTrafficParams = {
    /** 5m / 1h / 24h / range（按创建时间统计整个窗口） */
    window?: string;
    /** request_id */
    request_id?: string;
    /** channel_id */
    channel_id?: string;
    /** actor_id */
    actor_id?: string;
    /** scope_id */
    scope_id?: string;
    /** project_id */
    project_id?: string;
    /** run_id */
    run_id?: string;
    /** grant_id */
    grant_id?: string;
    /** model */
    model?: string;
    /** origin */
    origin?: string;
    /** state */
    state?: string;
    /** since */
    since?: string;
    /** until */
    until?: string;
    /** before */
    before?: string;
    /** before_id */
    before_id?: string;
    /** limit */
    limit?: number;
  };

  type listHitlInterruptsParams = {
    /** 项目 ID */
    projectId?: string;
    /** 运行 ID */
    runId?: string;
    /** status */
    status?: string;
    /** kind */
    kind?: string;
    /** limit */
    limit?: number;
  };

  type ListHitlInterruptsResult = {
    items: HitlInterruptView[];
  };

  type ListHitlPoliciesResult = {
    items: HitlPolicyView[];
  };

  type listMediaAssetsParams = {
    /** 项目UUID */
    pid: string;
    /** image/video/audio/model/document；默认仅可渲染媒体 */
    kind?: string;
    /** 不透明游标 */
    cursor?: string;
    /** 1..200，默认20 */
    limit?: number;
  };

  type listMediaDepthsParams = {
    /** Project UUID */
    pid: string;
    /** Canvas UUID */
    canvas_id?: string;
    /** Timeline node UUID */
    node_id?: string;
    /** 1..200, default 50 */
    limit?: number;
    /** Project and source bound cursor */
    cursor?: string;
  };

  type listMediaExportsParams = {
    /** Project UUID */
    pid: string;
    /** Canvas UUID */
    canvas_id?: string;
    /** Timeline node UUID */
    node_id?: string;
    /** 1..200, default 50 */
    limit?: number;
    /** Project and source bound cursor */
    cursor?: string;
  };

  type listMediaLibraryPackagesParams = {
    /** personal/project */
    scope?: string;
    /** 项目UUID */
    project_id?: string;
    /** 页码1..100000 */
    page?: number;
    /** 每页1..120 */
    page_size?: number;
  };

  type listMediaLibraryParams = {
    /** personal/project；默认personal */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
    /** 页码1..100000；默认1 */
    page?: number;
    /** 每页1..120；默认20 */
    page_size?: number;
    /** 游标批大小1..120，与页码参数互斥 */
    limit?: number;
    /** 当前查询的上一批游标，与页码参数互斥 */
    cursor?: string;
    /** text/image/video/audio/document/model */
    kind?: string;
    /** character/environment/prop/material/other */
    category?: string;
    /** 当前库目录UUID */
    folder_id?: string;
    /** 只看未分类根目录 */
    root_only?: boolean;
    /** 个人收藏 */
    favorite_only?: boolean;
    /** 最近30日 */
    recent_only?: boolean;
    /** active/trashed；默认active */
    catalog_state?: string;
    /** 完整库文字搜索 */
    search?: string;
    /** updated_desc/updated_asc/name_asc */
    order?: string;
    /** 创建时间下界RFC3339，包含 */
    created_from?: string;
    /** 创建时间上界RFC3339，不包含 */
    created_before?: string;
    /** 真实素材来源 */
    origin?: "upload" | "generated" | "system";
    /** 图片实际长边1024/2048/4096/8192，1K,2K,4K,8K逗号分隔 */
    resolutions?: string;
    /** 图片实际宽高比例21:9,16:9,3:2,4:3,1:1,3:4,2:3,9:16逗号分隔 */
    ratios?: string;
  };

  type listMediaPurgesParams = {
    /** personal/project；默认personal */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
    /** 1..10000；默认1 */
    page?: number;
    /** 1..100；默认20 */
    page_size?: number;
  };

  type listMediaTransfersParams = {
    /** personal/project；默认personal */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
    /** 1..10000；默认1 */
    page?: number;
    /** 1..100；默认20 */
    page_size?: number;
  };

  type listNotificationsParams = {
    /** Default 20, maximum 100 */
    limit?: number;
    /** Condition-bound continuation */
    cursor?: string;
    /** interaction (collaboration), official (system/task/account), or a source category */
    category?: string;
    /** Unread only */
    unread_only?: boolean;
    /** Inclusive RFC3339 time */
    from?: string;
    /** Exclusive RFC3339 time */
    to?: string;
  };

  type listPersonalOperationHistoryParams = {
    /** 作者账号 */
    author_id?: string;
    /** home/canvas/drama/agent */
    source?: string;
    /** image/video/audio/document；按能力族分类，含处理中与失败 */
    kind?: string;
    /** 生成能力 */
    capability?: string;
    /** 模型名或冻结输入文本，最长200字符 */
    search?: string;
    /** 仅收藏结果 */
    favorite_only?: boolean;
    /** super_resolution,frame_interpolation，逗号分隔 */
    process_types?: string;
    /** 1K,2K,4K,8K,720P,1080P，逗号分隔 */
    resolutions?: string;
    /** 画面比例（如16:9），逗号分隔 */
    ratios?: string;
    /** all_reference,first_last_frame,multi_frame,lip_sync,motion_mimic,song,instrumental,tts，逗号分隔 */
    generation_modes?: string;
    /** RFC3339创建时间起点，包含 */
    created_from?: string;
    /** RFC3339创建时间终点，不包含 */
    created_before?: string;
    /** IANA 时区，默认 UTC，决定日历日期和日期分组 */
    time_zone?: string;
    /** 创建日期起点 YYYY-MM-DD，包含当天 */
    from_day?: string;
    /** 创建日期终点 YYYY-MM-DD，包含当天 */
    through_day?: string;
    /** desc/asc，默认desc */
    order?: string;
    /** 1..200，默认20 */
    limit?: number;
    /** 身份、空间与全部条件绑定的游标 */
    cursor?: string;
  };

  type listPlatformNotificationsParams = {
    /** Default 20, maximum 100 */
    limit?: number;
    /** Condition-bound continuation */
    cursor?: string;
    /** Title keyword */
    search?: string;
    /** banner, modal, inbox, sidebar, sidebar_badge */
    placement?: string;
    /** public, authenticated, team */
    audience?: string;
    /** draft, scheduled, active, expired, disabled */
    status?: string;
    /** Inclusive effective start time */
    from?: string;
    /** Exclusive effective start time */
    to?: string;
  };

  type listPlatformTakeoversParams = {
    /** Team ID */
    id: string;
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Proposal status */
    status?: string;
  };

  type listPlatformTeamInvitationsParams = {
    /** Team ID */
    id: string;
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Invitation status */
    status?: string;
  };

  type listPlatformUsersParams = {
    /** Filter */
    limit?: number;
    /** Filter */
    cursor?: string;
    /** Filter */
    search?: string;
    /** Filter */
    status?: string;
    /** Filter */
    platform_role?: string;
    /** Filter */
    order?: string;
    /** Filter */
    verified?: boolean;
    /** Filter */
    in_team?: boolean;
  };

  type listProductBriefsParams = {
    /** 项目 UUID */
    pid: string;
  };

  type listProductPlacementsParams = {
    /** 项目 UUID */
    pid: string;
    /** 商品版本 UUID */
    bid: string;
  };

  type listProjectCopiesParams = {
    /** 源项目UUID */
    pid: string;
    /** 1至100，默认20 */
    limit?: number;
    /** 上一页next_cursor */
    cursor?: string;
  };

  type listProjectFoldersParams = {
    /** 分页大小，上限200 */
    limit?: number;
    /** 当前主体目录分页游标 */
    cursor?: string;
  };

  type listProjectKnowledgeSourcesParams = {
    /** 项目 UUID */
    pid: string;
    /** 上一页的 next_cursor */
    cursor?: string;
    /** 每页条数 */
    limit?: number;
    /** 来源类型 */
    kind?: "project_text";
    /** 来源状态 */
    status?:
      "queued" | "indexing" | "ready" | "failed" | "published" | "withdrawn";
    /** 维护视图显示处理失败原因，需要编辑权限 */
    view?: "maintenance";
  };

  type listProjectMemoryHistoryParams = {
    /** 项目 UUID */
    pid: string;
    /** 约定名称 */
    key: string;
    /** 修订号上界 */
    before?: number;
    /** 镜头 UUID */
    shot_id?: string;
  };

  type listProjectMemoryParams = {
    /** 项目 UUID */
    pid: string;
    /** 镜头 UUID */
    shot_id?: string;
  };

  type listProjectModelsParams = {
    /** 项目UUID */
    project_id: string;
    /** 能力 */
    capability?: string;
    /** 生成模式 */
    mode?: string;
    /** 1..200，默认20 */
    limit?: number;
    /** 绑定项目与筛选的不透明游标 */
    cursor?: string;
  };

  type listProjectOperationsParams = {
    /** 项目UUID */
    pid: string;
    /** 任务状态 */
    status?: string;
    /** 能力 */
    capability?: string;
    /** 模型 */
    model_key?: string;
    /** 来源 */
    origin?: string;
    /** 冻结来源画布UUID */
    canvas_id?: string;
    /** 冻结来源节点UUID，需canvas_id */
    node_id?: string;
    /** 冻结来源行UUID，需node_id */
    row_id?: string;
    /** 1..200，默认20 */
    limit?: number;
    /** 项目与筛选绑定游标 */
    cursor?: string;
  };

  type listProjectsParams = {
    /** 分页大小，上限200 */
    limit?: number;
    /** 画布列表包含独立画布 */
    include_independent_canvases?: boolean;
    /** 不透明游标 */
    cursor?: string;
    /** 名称检索 */
    q?: string;
    /** active或archived */
    status?: string;
    /** 只查询回收中的项目 */
    deleted?: boolean;
    /** 回收核验包含过期对象，仅deleted=true可用 */
    include_expired?: boolean;
    /** 个人目录UUID，root表示未分类；未指定列出全部 */
    folder_id?: string;
    /** recent_content按真实最近修改排序，省略保持旧口径 */
    order?: "recent_content";
  };

  type listPromptDraftsParams = {
    /** 项目 */
    pid: string;
    /** 游标 */
    cursor?: string;
  };

  type listReferenceVoicesParams = {
    /** 项目UUID */
    pid: string;
    /** 分页游标 */
    cursor?: string;
  };

  type ListRegisteredGradersResult = {
    items: RegisteredGraderInfo[];
  };

  type listScriptEpisodesParams = {
    /** 项目UUID */
    pid: string;
    /** 剧本版本UUID */
    version_id: string;
  };

  type listScriptFileImportsParams = {
    /** Project UUID */
    pid: string;
    /** Offset */
    after?: number;
    /** Page size */
    limit?: number;
  };

  type listScriptSourceHistoryParams = {
    /** 项目UUID */
    pid: string;
    /** 稳定来源UUID */
    lineage: string;
    /** 严格早于来源修订 */
    before_revision?: number;
    /** 1..100 */
    limit?: number;
  };

  type listScriptSourcesParams = {
    /** 项目UUID */
    pid: string;
    /** 不可变历史版本UUID */
    version_id?: string;
    /** 下一个来源位置，须与返回version_id绑定 */
    after?: number;
    /** 1..100 */
    limit?: number;
  };

  type listScriptSourceWritesParams = {
    /** 项目UUID */
    pid: string;
    /** 分页位置 */
    after?: number;
    /** 1..100 */
    limit?: number;
  };

  type listScriptSplitConfirmationsParams = {
    /** 项目UUID */
    pid: string;
    /** 不可变剧本版本UUID */
    vid: string;
    /** 严格早于确认修订 */
    before_revision?: number;
    /** 1..100 */
    limit?: number;
  };

  type listScriptVersionsParams = {
    /** 项目UUID */
    pid: string;
    /** 严格早于版本号 */
    before_version_no?: number;
    /** 1..100 */
    limit?: number;
  };

  type listStyleLibraryParams = {
    /** 名称搜索，最多100字 */
    q?: string;
    /** 分类 */
    category?: "realistic" | "2d" | "3d";
    /** true仅本人，false仅官方，省略全部可见 */
    mine?: boolean;
    /** 默认20，最多100 */
    limit?: number;
    /** 绑定身份、归属和筛选的游标 */
    cursor?: string;
  };

  type listStylePresetsParams = {
    /** 风格类型 */
    style_type?: "realistic" | "stylized";
    /** 子风格 */
    style_subtype?: "anime_jp" | "guofeng_xianxia" | "cartoon_3d" | "manhwa";
    /** 每页数量（1～200，未传或0默认20） */
    limit?: number;
    /** 与账号、组织及筛选绑定的游标 */
    cursor?: string;
  };

  type listSubjectSourcesParams = {
    /** image/video/audio */
    kind: string;
    /** 完整素材库搜索 */
    search?: string;
    /** 仅收藏 */
    favorite_only?: boolean;
    /** upscaled；仅真实超清处理结果 */
    quality?: string;
    /** 默认1 */
    page?: number;
    /** 默认20；最大120 */
    page_size?: number;
  };

  type listSubjectsParams = {
    /** 主体类型 */
    type?: "character" | "scene" | "prop" | "product" | "style" | "other";
    /** 名称包含搜索 */
    q?: string;
    /** 仅收藏 */
    favorite?: boolean;
    /** 含开始时间 RFC3339 */
    from?: string;
    /** 不含结束时间 RFC3339 */
    to?: string;
    /** created或updated */
    time_field?: string;
    /** created_asc/created_desc/updated_asc/updated_desc */
    order?: string;
    /** 页码1..100000 */
    page?: number;
    /** 每页1..120 */
    page_size?: number;
    /** 游标批大小1..120，默认20，与页码参数互斥 */
    limit?: number;
    /** 当前查询的上一批游标，与页码参数互斥 */
    cursor?: string;
  };

  type listSystemVoicesParams = {
    /** 项目UUID */
    pid: string;
  };

  type listTeamMembersParams = {
    /** Resource UUID */
    id: string;
    /** Filter */
    limit?: number;
    /** Filter */
    cursor?: string;
    /** Filter */
    search?: string;
    /** Filter */
    role?: string;
    /** Filter */
    status?: string;
  };

  type locateCanvasParams = {
    /** 画布UUID */
    id: string;
  };

  type LocatedQuote = {
    id?: string;
    kind?: string;
    part?: number;
    quote?: SceneQuote;
    source_end?: number;
    source_start?: number;
    type?: string;
  };

  type Location = {
    canvas_id?: string;
    project_id?: string;
    scope_id?: string;
  };

  type LocationContent = {
    aliases?: string[];
    description?: string;
    name?: string;
    prompt?: string;
  };

  type LogicalModel = {
    active_revision_id?: string;
    active_routes?: LogicalModelRoute[];
    available?: boolean;
    can_toggle?: boolean;
    capability?: GatewayCapability;
    capability_spec?: Record<string, any>;
    code?: string;
    configured_routes?: LogicalModelRoute[];
    created_at?: string;
    credit_summary?: string;
    default_options?: Record<string, any>;
    description?: string;
    disable_skip_reason?: string;
    enable_skip_reason?: string;
    enabled?: boolean;
    icon?: string;
    id?: string;
    legacy_model_ids?: string[];
    name?: string;
    pricing_mode?: PricingMode;
    pricing_ready?: boolean;
    published_chat?: PublishedChat;
    published_media?: PublishedMedia;
    routes?: LogicalModelRoute[];
    sale_multiplier?: string;
    sale_price?: PriceSpec;
    sale_tariff?: TariffSpec;
    sort_order?: number;
    /** active | pending_pricing | no_route | disabled */
    status?: string;
    toggle_blocked_reason?: string;
    updated_at?: string;
  };

  type LogicalModelRoute = {
    can_review_media?: boolean;
    can_review_text?: boolean;
    channel_api_format?: APIFormat;
    channel_base_url?: string;
    channel_enabled?: boolean;
    channel_id?: string;
    channel_name?: string;
    channel_preset_id?: string;
    created_at?: string;
    enabled?: boolean;
    has_active_credential?: boolean;
    id?: string;
    priority?: number;
    protocol?: Protocol;
    purchase_price?: PriceSpec;
    review_currency?: string;
    revision_id?: string;
    updated_at?: string;
    upstream_delisted?: boolean;
    upstream_model_id?: string;
    variants?: ChannelModelVariant[];
    weight?: number;
  };

  type LookContent = {
    applies_to?: LookScope[];
    default?: boolean;
    description?: string;
    id?: string;
    name?: string;
    references?: ImageReference[];
  };

  type LookInput = {
    applies_to?: LookScope[];
    default?: boolean;
    description?: string;
    name?: string;
  };

  type LookRequest = {
    expected_revision?: number;
    look?: LookInput;
  };

  type LookScope = {
    episode_id?: string;
    scene_key?: string;
  };

  type MarkAttrs = {
    color?: string;
    href?: string;
  };

  type Media = {
    asset_id?: string;
    asset_revision?: number;
    binding_id?: string;
    duration_ms?: number;
    file_name?: string;
    height?: number;
    kind?: string;
    mime_type?: string;
    width?: number;
  };

  type MediaFact = {
    asset_id?: string;
    byte_size?: number;
    kind?: string;
    rendition_id?: string;
    rendition_sha256?: string;
    revision?: number;
    sha256?: string;
  };

  type MediaPin = {
    bindingId?: string;
    mediaKind: MediaPinMediaKind;
    sourceId: string;
    sourceVersion: string;
  };

  type MediaPinMediaKind = "audio" | "document" | "image" | "video";

  type MediaRate = {
    metric: string;
    purchase: string;
    sale: string;
  };

  type MediaRef = {
    asset_id?: string;
    empty?: boolean;
  };

  type MediaRoutePreview = {
    confirmation?: DirectConfirmation;
    credits?: number;
    example?: string;
    free_references?: number;
    modes?: string[];
    observed?: string;
    purchase_micros?: number;
    rates?: MediaRate[];
    sale_micros?: number;
    source?: string;
  };

  type MediaSelection = {
    asset_id?: string;
    binding_id?: string;
    project_id?: string;
  };

  type MediatoolCreateInput = {
    canvas_id?: string;
    node_id?: string;
    output_kind?:
      "video" | "audio" | "media_bundle" | "fcpxml" | "xmeml" | "jianying";
    revision?: number;
    settings?: ExportSettings;
  };

  type MediatoolStatus =
    | "queued"
    | "running"
    | "review_required"
    | "succeeded"
    | "failed"
    | "cancel_requested"
    | "cancelled";

  type MemoryHealthOverview = {
    activePreferences: number;
    activeSummaries: number;
    actorScopedPreferences: number;
    compactionRecommendedCount: number;
    invalidatedSummaries: number;
    projectScopedPreferences: number;
    recentManifestSamples: MemoryHealthOverviewRecentManifestSamples[];
    recentManifests: number;
  };

  type MemoryHealthOverviewRecentManifestSamples = {
    compactionRecommended: boolean;
    createdAt: string;
    estimatedInputTokens: number;
    evidenceCitations: number;
    modelKey: string;
    reasoningEffort: string;
  };

  type mergeBibleCharacterParams = {
    /** Project UUID */
    pid: string;
    /** Character kind */
    kind: "character";
    /** Source character UUID */
    id: string;
  };

  type MergeRequest = {
    acknowledged_impact?: ImpactProof;
    expected_revision?: number;
    expected_target_revision?: number;
    target_id?: string;
  };

  type MessagePage = {
    items: PublicMessage[];
    next_cursor?: string;
    through: string;
  };

  type MeView = {
    avatar_asset_id: string;
    bio: string;
    capabilities: string[];
    display_name: string;
    email: string;
    email_verified_at: string;
    id: string;
    platform_role: string;
    revision: string;
    status: string;
  };

  type Mode = "inherit" | "append" | "rewrite";

  type ModeAvailability = {
    available?: boolean;
    mode?: string;
    unavailable_reasons?: string[];
  };

  type ModelCount = {
    model_id: string | null;
    model_name: string | null;
    operations: number;
  };

  type ModelDefaults = {
    default_models?: Record<string, any>;
    project_id?: string;
    revision?: number;
  };

  type ModelDefaultsRequest = {
    default_models: Record<string, any>;
    expected_revision: number;
  };

  type ModelPage = {
    items?: ModelResponse[];
    next_cursor?: string | null;
  };

  type ModelPrice = {
    currency?: string;
    effective_from?: string;
    fx_rate_to_cny?: string | null;
    id?: string;
    reviewed_at?: string | null;
    rule?: Record<string, any>;
    source_url?: string | null;
    unit?: string;
    version_no?: number;
  };

  type ModelPublication = {
    model_id: string;
    previous_id?: string;
    purchase_version_id: string;
    sale_version_id: string;
    verification_id: string;
  };

  type ModelResponse = {
    availability_config_version_id?: string;
    availability_credential_id?: string;
    availability_model_version_id?: string;
    availability_price_version_id?: string;
    availability_release_id?: string;
    available?: boolean;
    capability?: string;
    credential_present?: boolean;
    credential_test_result?: string | null;
    current_price?: ModelPrice | null;
    current_version?: ModelVersion | null;
    display_name?: string;
    id?: string;
    input_roles?: string[];
    key?: string;
    mode_availability?: ModeAvailability[];
    pricing_preview?: PricingPreview;
    provider_adapter_key?: string;
    provider_id?: string;
    provider_logo_asset_id?: string;
    provider_logo_url?: string;
    provider_name?: string;
    provider_status?: string;
    region?: string;
    status?: string;
    unavailable_reasons?: string[];
  };

  type ModelVersion = {
    id?: string;
    limits?: Record<string, any>;
    modes?: string[];
    param_schema?: Record<string, any>[];
    supports_pi_tools?: boolean;
    version_no?: number;
  };

  type MonitoringReport = {
    actor_name?: string;
    as_of?: string;
    cells?: ConsumptionCell[];
    dropped?: number;
    environment?: string;
    events?: UsageEvent[];
    finance?: boolean;
    first_sample?: string;
    from?: string;
    last_sample?: string;
    more?: boolean;
    peak_qps?: number;
    previous?: UsageMetrics;
    publication?: string;
    queued?: number;
    rows?: UsageMetrics[];
    to?: string;
    total?: UsageMetrics;
    trend?: UsageMetrics[];
  };

  type moveProjectToFolderParams = {
    /** 项目UUID */
    pid: string;
  };

  type myProposalsParams = {
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Proposal status */
    status?: string;
  };

  type NodeConfig = {
    batch_table?: BatchTableConfig;
    cinema_kit?: CinemaKit;
    collapsed?: boolean;
    composer?: PromptDraft;
    container?: ContainerConfig;
    director?: DirectorConfig;
    draft?: CanvasDraft;
    editor?: EditorConfig;
    format?: string;
    format_version?: number;
    generation?: GenerationConfig;
    rich_text?: Record<string, any>;
    storyboard?: Storyboard;
    subject?: SubjectConfig;
    text?: string;
    timeline?: TimelineConfig;
  };

  type NodeDTO = {
    config?: NodeConfig;
    content_version?: string;
    height?: number;
    id?: string;
    input_revision?: number;
    last_operation_id?: string;
    media_ref?: MediaRef;
    node_action?: string;
    node_type?: string;
    parent_id?: string | null;
    ref_id?: string;
    ref_type?: string;
    title?: string;
    width?: number;
    x?: number;
    y?: number;
    z_index?: number;
  };

  type NotificationAudit = {
    action?: string;
    actor_id?: string;
    created_at?: string;
    id?: string;
    version?: string;
  };

  type NotificationAuditPage = {
    items?: NotificationAudit[];
  };

  type NotificationDisplayAck = {
    announcement_id?: string;
    kind?: string;
    revision?: string;
  };

  type NotificationDisplayValidity = {
    valid: boolean;
  };

  type NotificationDisplayView = {
    banner?: DisplayAnnouncement;
    popup?: DisplayAnnouncement;
    sidebar?: DisplayAnnouncement;
  };

  type NotificationPage = {
    data_epoch?: string;
    items?: InboxNotification[];
    mailbox_version?: string;
    max_inbox_seq?: string;
    next_cursor?: string;
    unread_count?: number;
  };

  type NotificationSummary = {
    data_epoch?: string;
    mailbox_version?: string;
    max_inbox_seq?: string;
    unread_count?: number;
  };

  type ObservabilityCoverage = {
    capacity: number;
    evicted: number;
    missing_services: string[];
    oldest_at: string | null;
    restart_loss: boolean;
    retained: number;
    retention_seconds: number;
    source: string;
    started_at: string;
    status: string;
  };

  type ObservabilityDetail = {
    coverage: ObservabilityCoverage;
    record: DiagnosticRecord;
  };

  type ObservabilityPage = {
    as_of: string;
    coverage: ObservabilityCoverage;
    first_cursor: string;
    from: string;
    items: DiagnosticRecord[];
    next_cursor: string | null;
    to: string;
  };

  type OccurrenceDecision = {
    kind?: string;
    narrative?: string;
    object_id?: string;
    polarity?: string;
    quotes?: SceneQuote[];
    rejected?: boolean;
    relation?: string;
    subject_id?: string;
  };

  type OccurrenceFact = {
    automatic?: boolean;
    evidence?: LocatedQuote[];
    narrative?: string;
    object?: SceneSubject;
    polarity?: string;
    position?: ScenePosition;
    previous?: StoryState;
    relation?: string;
    subject?: SceneSubject;
  };

  type OccurrencePage = {
    coverage?: ReviewCoverage;
    episode_count?: number;
    items?: OccurrenceFact[];
    mention_scenes?: number;
    next_cursor?: string;
    queue?: ScenePosition[];
    revision?: string;
    scene_count?: number;
    script_version_id?: string;
    subjects?: SceneSubject[];
    visible_scenes?: number;
    voice_scenes?: number;
  };

  type OccurrenceQuery = {
    cursor?: string;
    episode_id?: string;
    limit?: number;
    narrative?: string;
    queue?: boolean;
    relation?: string;
    scene_key?: string;
    subject_id?: string;
    through_episode?: string;
    through_scene?: string;
    timeline?: boolean;
  };

  type openDataCenterViewParams = {
    /** Opaque reference */
    id: string;
  };

  type openLibraryAssetParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type openLibraryRoleParams = {
    /** Project UUID */
    pid: string;
    /** Role UUID */
    id: string;
  };

  type OpenRoleRequest = {
    canvas_id?: string;
    expected_revision?: number;
  };

  type OperationStatus =
    | "draft"
    | "quoted"
    | "confirmed"
    | "submitting"
    | "submitted"
    | "succeeded"
    | "ingesting"
    | "completed"
    | "failed"
    | "unknown"
    | "reconciling"
    | "manual"
    | "cancelling"
    | "cancelled"
    | "expired";

  type OutlineOptions = {
    chapter_count: "3" | "5" | "8" | "10";
    chapter_length: "短" | "中" | "长";
    character_scale: "2 个" | "3-4 个" | "5-6 个";
    perspective: "第三人称" | "第一人称" | "多视角";
    structure: "单线推进" | "双线并行" | "群像多线" | "反转嵌套";
    tone: "平稳叙事" | "轻松喜剧" | "紧张悬疑" | "热血成长" | "甜宠治愈";
    word_count: "500" | "800" | "1200" | "2000";
  };

  type OutputKind =
    "video" | "audio" | "media_bundle" | "fcpxml" | "xmeml" | "jianying";

  type Overview = {
    as_of: string;
    client_errors: number;
    coverage: ObservabilityCoverage;
    from: string;
    p50_ms: number | null;
    p95_ms: number | null;
    panics: number;
    rate_limited: number;
    requests: number;
    server_error_rate: number | null;
    server_errors: number;
    to: string;
    unavailable: string[];
  };

  type PackageControl = {
    expected_revision?: number;
  };

  type PackageJob = {
    created_at?: string;
    folder_count?: number;
    id?: string;
    item_count?: number;
    library_revision?: number;
    project_revision?: number;
    revision?: number;
    scope?: LibraryScope;
    status?: PackageStatus;
    updated_at?: string;
    warnings?: PackageWarning[];
  };

  type PackagePage = {
    current_actor_id?: string;
    current_org_id?: string;
    jobs?: PackageJob[];
    page?: number;
    page_size?: number;
    scope?: LibraryScope;
    total?: number;
  };

  type PackageStatus = "needs_reconciliation" | "succeeded" | "cancelled";

  type PackageWarning = {
    code?: string;
    item_id?: string;
  };

  type PackagingChoice = {
    brief_id: string;
    node_id: string;
    previous_brief_id: string;
    shot_digest: string;
  };

  type PageResponse = {
    current_actor_id?: string;
    current_org_id?: string;
    entries?: Summary[];
    next_cursor?: string;
  };

  type PageSignal = {
    device: string;
    id: string;
    kind: string;
    screen: string;
    value?: number;
  };

  type Paragraph = {
    content?: Inline[];
    type?: string;
  };

  type ParsingQuality = {
    candidates: number;
    confirmed: number;
    failedImports: number;
    failureCounts: Record<string, any>;
    partialImports: number;
    projectId: string;
    revision: number;
    scenes: number;
    unassignedLines: number;
    unboundSpeakers: number;
    unprocessed: number;
    versionId?: string;
  };

  type PasswordResetCompleteRequest = {
    confirm_password: string;
    password: string;
    token: string;
  };

  type PasswordResetStartRequest = {
    email: string;
  };

  type Permissions = {
    read?: boolean;
    write?: boolean;
  };

  type PersonalCreditActivity = {
    days: CreditDay[];
    first_year: number;
    today: string;
    year: number;
  };

  type PersonalHistoryCommand = {
    action?: string;
    favorited?: boolean;
    targets?: PersonalHistoryTarget[];
  };

  type PersonalHistoryCommandReceipt = {
    action?: string;
    request_id?: string;
    results?: PersonalHistoryCommandResult[];
  };

  type PersonalHistoryCommandResult = {
    affected_output_ids?: string[];
    code?: string;
    ok?: boolean;
    operation_id?: string;
    output_id?: string;
    revision?: number;
  };

  type PersonalHistoryDay = {
    date?: string;
    task_ids?: string[];
    title?: string;
  };

  type PersonalHistoryItem = {
    author_id?: string;
    author_name?: string;
    batch_id?: string | null;
    cancel_requested?: boolean;
    canvas_prompt_preview?: string;
    canvas_results?: CanvasHistoryResult[];
    capability?: string;
    create_time?: string;
    failure_code?: string | null;
    finished_at?: string | null;
    history_revision?: number;
    id?: string;
    mode?: string;
    model_key?: string;
    model_name?: string;
    origin?: string;
    outputs?: PersonalHistoryOutput[];
    project_id?: string;
    prompt_preview?: string;
    queued?: boolean;
    quote_micros?: number | null;
    requested_by_me?: boolean;
    retryable?: boolean | null;
    settled_micros?: number | null;
    source?: CanvasSource | null;
    source_kind?: string;
    started_at?: string | null;
    status?: OperationStatus;
    target_id?: string | null;
    target_type?: string;
    update_time?: string;
  };

  type PersonalHistoryOutput = {
    can_download?: boolean;
    can_publish?: boolean;
    create_time?: string;
    duration_ms?: number;
    favorite?: boolean;
    generation_mode?: string;
    height?: number;
    id?: string;
    kind?: string;
    media_asset_id?: string | null;
    /** MediaAssetRevision is the version visible to the author in this task snapshot. */
    media_asset_revision?: number;
    metadata?: number[];
    metadata_revision?: number;
    moderation_status?: string;
    /** OutputPolicy explicitly distinguishes usable unreviewed text from moderation approval. */
    output_policy?: string;
    process_types?: string[];
    ratio?: string;
    resolution?: string;
    sequence?: number;
    text?: string;
    text_truncated?: boolean;
    width?: number;
  };

  type PersonalHistoryPageResponse = {
    day_groups?: PersonalHistoryDay[];
    items?: PersonalHistoryItem[];
    next_cursor?: string | null;
  };

  type PersonalHistoryTarget = {
    expected_revision?: number;
    operation_id?: string;
    output_id?: string;
  };

  type PersonalUploadResult = {
    asset?: LibraryAssetSummary;
    duplicate_of?: string | null;
  };

  type PlanItem = {
    artifacts?: string[];
    depends_on?: string[];
    id: string;
    status: string;
    title: string;
  };

  type platformDeleteUserParams = {
    /** Account ID */
    id: string;
  };

  type platformDisableParams = {
    /** Account ID */
    id: string;
  };

  type platformEnableParams = {
    /** Account ID */
    id: string;
  };

  type platformProposalsParams = {
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Proposal status */
    status?: string;
  };

  type platformResetProfileParams = {
    /** Account ID */
    id: string;
  };

  type platformRevokeAdminParams = {
    /** Account ID */
    id: string;
  };

  type platformRevokeSessionsParams = {
    /** Account ID */
    id: string;
  };

  type platformSendPasswordResetParams = {
    /** User ID */
    id: string;
  };

  type PlatformSettings = {
    registration_enabled?: boolean;
    revision?: string;
    team_creation_enabled?: boolean;
  };

  type PlatformStatisticsView = {
    account_states: Record<string, any>;
    active_team_users: number;
    as_of: string;
    filter: DirectoryExportFilter;
    membership_count: number;
    total_users: number;
    verified_users: number;
  };

  type PlatformTeam = {
    administrator_count?: number;
    avatar_asset_id?: string;
    avatar_url?: string;
    batch_actions?: string[];
    created_at?: string;
    created_by?: string;
    governance_blocked?: boolean;
    id?: string;
    invitation_enabled?: boolean;
    member_count?: number;
    name?: string;
    resume_status?: string;
    revision?: string;
    status?: string;
  };

  type platformTeamAvatarParams = {
    /** Team ID */
    id: string;
  };

  type PlatformTeamInvitationRequest = {
    email?: string;
    reason?: string;
    team_role?: string;
  };

  type PlatformTeamPage = {
    as_of?: string;
    items?: PlatformTeam[];
    next_cursor?: string;
  };

  type platformTeamParams = {
    /** Team ID */
    id: string;
  };

  type platformTeamsParams = {
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Name contains */
    search?: string;
    /** Exact team UUID */
    id?: string;
    /** Current eligible team administrator UUID */
    administrator_id?: string;
    /** Inclusive creation time (RFC3339) */
    created_from?: string;
    /** Exclusive creation time (RFC3339) */
    created_to?: string;
    /** Team status */
    status?: string;
    /** Governance freeze */
    governance_blocked?: boolean;
  };

  type platformUnlockParams = {
    /** Account ID */
    id: string;
  };

  type PlatformUserDetailView = {
    allowed_actions: string[];
    blocked_actions?: Record<string, any>;
    teams: TeamMembershipView[];
    user: PlatformUserView;
  };

  type PlatformUserPageView = {
    as_of: string;
    items: PlatformUserView[];
    next_cursor: string;
  };

  type PlatformUserView = {
    active_team_count: number;
    avatar_asset_id: string;
    avatar_url?: string;
    batch_actions?: string[];
    batch_blocked?: Record<string, any>;
    create_time: string;
    display_name: string;
    email: string;
    email_verified_at: string;
    id: string;
    last_login_at: string;
    platform_role: string;
    revision: string;
    status: string;
  };

  type Preference = {
    customization?: Customization;
    definition?: Definition;
    outdated?: boolean;
  };

  type PreferencesResponse = {
    items?: Preference[];
  };

  type PreferencesUpdateRequest = {
    canvas_background?: "dots" | "lines" | "blank";
    expected_revision: string;
    prompt_suffix?: string;
    theme?: string;
  };

  type PreferencesView = {
    canvas_background: "dots" | "lines" | "blank";
    prompt_suffix: string;
    revision: string;
    theme: string;
  };

  type prepareAgentShotImageParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 分镜交付运行UUID */
    rid: string;
    /** 分镜节点UUID */
    node: string;
  };

  type prepareAgentShotVideoParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 分镜交付运行UUID */
    rid: string;
    /** 分镜节点UUID */
    node: string;
  };

  type Preview = {
    asset?: AssetSummary;
    expires_at?: string;
    url?: string;
  };

  type previewAgentAssetDraftBatchParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 交付运行UUID */
    rid: string;
    /** 同批设定中的一个节点UUID */
    node: string;
  };

  type previewAgentAssetDraftParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 交付运行UUID */
    rid: string;
    /** 候选设定节点UUID */
    node: string;
  };

  type previewEpisodeLinesParams = {
    /** 项目 ID */
    pid: string;
    /** 分集 ID */
    eid: string;
  };

  type previewLibraryMediaAssetParams = {
    /** 二进制素材条目UUID */
    item_id: string;
    /** personal/project；默认personal */
    scope?: string;
    /** project scope必要UUID */
    project_id?: string;
  };

  type previewMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type previewMediaExportParams = {
    /** Export UUID */
    job_id: string;
    /** Project UUID */
    project_id: string;
  };

  type previewSubjectSourceParams = {
    /** 资产条目UUID */
    item_id: string;
  };

  type PriceSpec = {
    cached_per_million?: number;
    /** USD | CNY */
    currency?: string;
    input_per_million?: number;
    observed_from_source?: string;
    output_per_million?: number;
    per_1k_chars?: number;
    per_image?: number;
    per_request?: number;
    per_second?: number;
  };

  type PricingMode = "catalog_default" | "passthrough" | "custom" | "free";

  type PricingPreview = {
    amount_kind?: string;
    amount_micros?: number | null;
    confirmable?: boolean;
    currency?: string;
    price_version_id?: string | null;
    unit?: string;
  };

  type Problem = {
    code?: string;
    detail?: string;
    meta?: Record<string, any>;
    request_id?: string;
    status?: number;
    title?: string;
    type?: string;
  };

  type ProductBrief = {
    approved_claims: string[];
    brand_color: string;
    can_manage?: boolean;
    id: string;
    image_id: string;
    image_revision: number;
    name: string;
    packaging: string;
    shared?: boolean;
    sku: string;
    unavailable?: boolean;
  };

  type ProductBriefInput = {
    approved_claims: string[];
    brand_color: string;
    image_id: string;
    image_revision: number;
    name: string;
    packaging: string;
    request_id: string;
    sku: string;
  };

  type ProductPlacement = {
    id: string;
    project_id: string;
  };

  type ProductShare = {
    image_id: string;
    image_revision: number;
    request_id: string;
    target_project_id: string;
  };

  type ProductTakeChoice = {
    asset_id: string;
    node_id: string;
    previous_asset_id?: string;
    previous_revision?: number;
    revision: number;
    shot_digest: string;
  };

  type ProfileGovernanceRequest = {
    expected_revision?: string;
    reason?: string;
    reset_avatar?: boolean;
    reset_display_name?: boolean;
  };

  type ProfileShareLink = {
    url: string;
  };

  type ProfileUpdateRequest = {
    avatar_asset_id?: string | null;
    bio?: string;
    display_name?: string;
    expected_revision: string;
  };

  type ProjectBudgetView = {
    available_micros?: number;
    limit_micros?: number;
    project_id?: string;
    reserved_micros?: number;
    revision?: number;
    settled_micros?: number;
  };

  type ProjectCopyBibleCounts = {
    character_confirmations?: number;
    character_versions?: number;
    characters?: number;
    location_confirmations?: number;
    location_versions?: number;
    locations?: number;
    look_versions?: number;
    looks?: number;
    prop_confirmations?: number;
    prop_versions?: number;
    props?: number;
    redirects?: number;
    references?: number;
    splits?: number;
    voices?: number;
  };

  type ProjectCopyBibleProgress = {
    completed_counts?: ProjectCopyBibleCounts;
    counts?: ProjectCopyBibleCounts;
  };

  type ProjectCopyListResponse = {
    copies?: ProjectCopyResponse[];
    current_actor_id?: string;
    current_org_id?: string;
    next_cursor?: string | null;
  };

  type ProjectCopyPlacementRequest = {
    expected_folder_revision: number;
    expected_placement_revision: number;
    folder_id?: string | null;
  };

  type ProjectCopyRequest = {
    expected_revision: number;
    placement?: ProjectCopyPlacementRequest;
    target_name?: string;
  };

  type ProjectCopyResponse = {
    assets?: number;
    attempt?: number;
    bible?: ProjectCopyBibleProgress;
    cancellation_requested?: boolean;
    completed_assets?: number;
    completed_documents?: number;
    completed_renditions?: number;
    documents?: number;
    execution_unconfirmed?: boolean;
    failure_code?: string;
    id?: string;
    needs_reconciliation?: boolean;
    reconciliation_requested?: boolean;
    renditions?: number;
    retryable?: boolean;
    revision?: number;
    script?: ProjectCopyScriptProgress;
    source_project_id?: string;
    source_revision?: number;
    stage?:
      | "media"
      | "bible"
      | "script"
      | "canvases"
      | "finalizing"
      | "cleanup"
      | "complete";
    status?:
      | "queued"
      | "running"
      | "failed"
      | "cancel_requested"
      | "cancelled"
      | "succeeded";
    target_name?: string;
    target_project_id?: string;
  };

  type ProjectCopyScriptCounts = {
    action_lines?: number;
    dialogue_lines?: number;
    episodes?: number;
    objects?: number;
    project_states?: number;
    scenes?: number;
    sources?: number;
    split_confirmations?: number;
    split_sets?: number;
    structures?: number;
    version_heads?: number;
    version_sources?: number;
    versions?: number;
  };

  type ProjectCopyScriptProgress = {
    completed_counts?: ProjectCopyScriptCounts;
    counts?: ProjectCopyScriptCounts;
  };

  type ProjectCreationRecoveryResponse = {
    canvas_id?: string | null;
    project_id?: string | null;
    project_status?: string | null;
    state?: "created" | "unrecorded" | "pending" | "failed";
  };

  type ProjectDetailResponse = {
    allow_overseas_models?: boolean;
    archived_at?: string | null;
    aspect_ratio?: string;
    canvas_id?: string | null;
    cover_asset_id?: string | null;
    cover_unavailable?: boolean;
    create_time?: string;
    default_models?: Record<string, any>;
    delete_time?: string | null;
    description?: string;
    id?: string;
    is_delete?: boolean;
    last_modified_at?: string;
    last_modified_basis?: string;
    name?: string;
    purge_after?: string | null;
    resolution?: string;
    revision?: number;
    status?: string;
    style_key?: string | null;
    style_preset_id?: string | null;
    style_subtype?: string;
    style_type?: string;
    update_time?: string;
  };

  type ProjectEvidenceCitation = {
    id: string;
    kind: string;
    part?: number;
    version: string;
  };

  type ProjectEvidenceItem = {
    draft?: boolean;
    end?: number;
    excerpt?: string;
    id?: string;
    kind?: string;
    parent_id?: string;
    part?: number;
    position_unit?: string;
    revision?: number;
    start?: number;
    title?: string;
    version?: string;
  };

  type ProjectEvidenceQuery = {
    after_part?: number;
    episode_id?: string;
    kinds?: string[];
    limit?: number;
    query?: string;
    shot_id?: string;
  };

  type ProjectEvidenceResult = {
    items?: ProjectEvidenceItem[];
    next_after_part?: number;
    retrieval_mode?: string;
    script_index_pending?: boolean;
    status?: string;
  };

  type ProjectFolderChangeResponse = {
    folder?: ProjectFolderResponse;
    placement?: ProjectFolderPlacementResponse;
    recycled_project_ids?: string[];
  };

  type ProjectFolderCreateRequest = {
    cover?: FolderCover;
    name?: string;
  };

  type ProjectFolderListResponse = {
    current_actor_id?: string;
    current_org_id?: string;
    items?: ProjectFolderResponse[];
    next_cursor?: string | null;
  };

  type ProjectFolderMoveRequest = {
    expected_folder_revision?: number;
    expected_placement_revision?: number;
    expected_project_revision?: number;
    folder_id?: string | null;
  };

  type ProjectFolderPlacementResponse = {
    folder_id?: string | null;
    project_id?: string;
    revision?: number;
  };

  type ProjectFolderResponse = {
    cover?: FolderCover | null;
    cover_unavailable?: boolean;
    create_time?: string;
    delete_time?: string | null;
    id?: string;
    is_delete?: boolean;
    name?: string;
    project_count?: number | null;
    revision?: number;
    update_time?: string;
  };

  type ProjectFolderUpdateRequest = {
    cover?: FolderCover | null;
    expected_revision?: number;
    name?: string;
  };

  type ProjectKnowledgeCandidateChange = {
    expected_revision: number;
    version_id: string;
  };

  type ProjectKnowledgeWithdrawal = {
    expected_revision: number;
  };

  type ProjectMemory = {
    confirmed_at?: string;
    confirmed_by?: string;
    id?: string;
    key?: string;
    project_id?: string;
    revision?: number;
    shot_id?: string;
    statement?: string;
    withdrawn?: boolean;
  };

  type ProjectMemoryChange = {
    expected_revision: number;
    shot_id?: string;
    statement?: string;
    withdraw?: boolean;
  };

  type ProjectMemoryView = {
    can_edit?: boolean;
    items?: ProjectMemory[];
  };

  type ProjectRequest = {
    project_id?: string;
  };

  type ProjectResponse = {
    archived_at?: string | null;
    aspect_ratio?: string;
    canvas_id?: string | null;
    cover_asset_id?: string | null;
    cover_unavailable?: boolean;
    delete_time?: string | null;
    folder_id?: string | null;
    id?: string;
    is_delete?: boolean;
    last_modified_at?: string;
    last_modified_basis?: string;
    name?: string;
    placement_revision?: number;
    purge_after?: string | null;
    revision?: number;
    status?: string;
    style_key?: string | null;
    style_type?: string;
    update_time?: string;
  };

  type ProjectSession = {
    actor_id: string;
    canvas_id?: string;
    created_at?: string;
    execution_revision: number;
    id: string;
    org_id: string;
    pinned?: boolean;
    project_id: string;
    request_id?: string;
    run?: RunSnapshot;
    scope_id: string;
    title: string;
  };

  type ProjectSessionPage = {
    items: ProjectSession[];
    next_cursor?: string;
  };

  type ProjectState = {
    adopted_version_id?: string;
    draft_version_id?: string;
    org_id?: string;
    project_id?: string;
    revision?: number;
    updated_at?: string;
  };

  type ProjectTransitionRequest = {
    expected_revision: number;
  };

  type ProjectUpdateRequest = {
    allow_overseas_models?: boolean;
    aspect_ratio?: "9:16" | "16:9" | "21:9" | "3:4" | "4:3" | "1:1";
    cover_asset_id?: string | null;
    description?: string;
    expected_revision: number;
    name?: string;
    style_preset_id?: string;
  };

  type PromptDraft = {
    cinemaKit?: CinemaKit;
    document?: Document;
    labelState?: LabelState;
    mode?: string;
    modelVersion?: string;
    params?: Record<string, any>;
    references?: Reference[];
    schemaVersion?: number;
  };

  type PromptPreparation = {
    content_sha256?: string;
    customization_id?: string;
    customization_revision?: number;
    operation?: string;
    policy?: string;
    request_sha256?: string;
    template_id?: string;
    template_version?: number;
    user_prompt_sha256?: string;
    version?: number;
  };

  type PropContent = {
    aliases?: string[];
    description?: string;
    name?: string;
    prompt?: string;
  };

  type ProposalListPage = {
    as_of?: string;
    items?: AuthorityProposal[];
    next_cursor?: string;
  };

  type ProposalView = {
    authorization_revision: number;
    budget_micros?: number;
    candidate: Record<string, any>;
    candidate_hash: string;
    canvas_revision?: number;
    price_version?: string;
    proposal_id: string;
    quote_micros?: number;
  };

  type proposeTakeoverParams = {
    /** Team ID */
    id: string;
  };

  type proposeTransferParams = {
    /** Team ID */
    id: string;
  };

  type ProtectionImpact = {
    active_grants?: number;
    name?: string;
    rpm_limit?: number;
    services?: number;
    traffic_class?: string;
  };

  type Protocol =
    | "openai_chat"
    | "openai_responses"
    | "anthropic"
    | "gemini"
    | "openai_embedding"
    | "ark_embedding"
    | "openai_image"
    | "openrouter_image"
    | "ark_image"
    | "byteplus_image"
    | "ark_video"
    | "openrouter_video"
    | "byteplus_video"
    | "volcengine_avatar"
    | "volcengine_motion"
    | "volcengine_speech"
    | "ark_audio"
    | "volcengine_music";

  type ProviderPreset = {
    api_format?: APIFormat;
    /** api_key | ak_sk */
    auth_mode?: string;
    /** aggregator | vendor | custom */
    category?: string;
    curated_models?: CatalogModel[];
    default_base_url?: string;
    default_headers?: Record<string, any>;
    icon?: string;
    id?: string;
    keys_url?: string;
    name?: string;
    subtitle?: string;
    supports_live_fetch?: boolean;
    supports_manual_models?: boolean;
    website_url?: string;
  };

  type PublicMessage = {
    content: string;
    conversation_id: number;
    kind: string;
    message_id: string;
    part_index: number;
    run_id: string;
    sequence: string;
  };

  type PublicProfile = {
    avatar_url?: string;
    bio?: string;
    display_name: string;
  };

  type publishAgentSkillParams = {
    /** 项目UUID */
    pid: string;
    /** Skill UUID */
    id: string;
    /** Skill 版本 */
    version: string;
  };

  type PublishAnnouncementRequest = {
    command_id?: string;
    expected_version?: string;
  };

  type PublishedChat = {
    max_input_tokens?: number;
    max_output_tokens?: number;
    off_peak_purchase?: TextRatesCNY;
    off_peak_sale?: TextRatesCNY;
    purchase?: TextRatesCNY;
    route_id?: string;
    sale?: TextRatesCNY;
  };

  type PublishedMedia = {
    free_reference_images?: number;
    max_supplement_credits?: number;
    modes?: string[];
    rates?: PublishedMediaRate[];
    route_id?: string;
  };

  type PublishedMediaRate = {
    metric: string;
    purchase: string;
    sale: string;
  };

  type PublishedWork = {
    created_at?: string;
    description?: string;
    id?: string;
    kind?: string;
    media_expires_at?: string;
    media_url?: string;
    prompt?: string;
    title?: string;
  };

  type publishPlatformNotificationParams = {
    /** Announcement UUID */
    id: string;
  };

  type publishProjectKnowledgeSourceParams = {
    /** 项目 UUID */
    pid: string;
    /** 资料 UUID */
    id: string;
  };

  type publishProjectMemoryParams = {
    /** 项目 UUID */
    pid: string;
    /** 约定名称 */
    key: string;
  };

  type PurgeControlRequest = {
    revision?: number;
  };

  type PurgeInput = {
    expected_project_revision?: number;
    expected_revision?: number;
    items?: LibraryItemRevision[];
    permanent_delete_confirmed?: boolean;
    scope?: LibraryScope;
  };

  type PurgeItemResult = {
    asset_id?: string | null;
    failure_code?: string | null;
    index?: number;
    item_id?: string;
    status?: PurgeItemStatus;
  };

  type PurgeItemStatus =
    | "queued"
    | "running"
    | "needs_reconciliation"
    | "succeeded"
    | "blocked"
    | "cancelled";

  type PurgeJob = {
    attempt?: number;
    cancellation_requested?: boolean;
    created_at?: string;
    current_actor_id?: string;
    current_org_id?: string;
    execution_unconfirmed?: boolean;
    id?: string;
    items?: PurgeItemResult[];
    needs_reconciliation?: boolean;
    revision?: number;
    scope?: LibraryScope;
    stage?: PurgeStage;
    status?: PurgeStatus;
    updated_at?: string;
  };

  type PurgePage = {
    current_actor_id?: string;
    current_org_id?: string;
    items?: PurgeJob[];
    page?: number;
    page_size?: number;
  };

  type PurgeStage = "frozen" | "verifying" | "removing" | "completed";

  type PurgeStatus =
    | "queued"
    | "running"
    | "needs_reconciliation"
    | "cancel_requested"
    | "succeeded"
    | "partial_failed"
    | "failed"
    | "cancelled";

  type queryScriptOccurrencesParams = {
    /** 项目 ID */
    pid: string;
  };

  type QuotedMessage = {
    content_hash: string;
    message_id: string;
    run_id: string;
    shot?: StoryboardQuote;
    text: string;
  };

  type QuoteItemRequest = {
    capability?: string;
    expected_submission_epoch?: number;
    force_regenerate?: boolean;
    input_source?: InputSource;
    media_inputs?: QuoteMediaInput[];
    mode?: string;
    model_key?: string;
    output_count?: number;
    params?: Record<string, any>;
    prompt?: string;
    prompt_template?: TemplateRequest;
    source?: CanvasSource | null;
  };

  type QuoteMediaInput = {
    media_asset_id?: string;
    role?: string;
    subject_binding_id?: string;
  };

  type QuoteRef = {
    message_id: string;
    run_id: string;
    shot?: StoryboardQuote;
  };

  type QuoteResponse = {
    available_micros?: number;
    compiler_version?: string;
    confirm_key?: string;
    confirmable?: boolean;
    editor_draft?: PromptDraft;
    expires_at?: string;
    final_prompt?: string;
    operation_id?: string;
    prompt_preparation?: PromptPreparation;
    quote_detail?: Record<string, any>;
    quote_micros?: number;
    reference_mapping?: ReferenceMapping[];
    reused_from_id?: string | null;
    submission_epoch?: number;
    submission_id?: string;
  };

  type QuotesRequest = {
    items?: QuoteItemRequest[];
  };

  type readAiRequestParams = {
    /** 标识 */
    id: string;
  };

  type ReadAllNotificationsInput = {
    command_id?: string;
    data_epoch?: string;
    through_seq?: string;
  };

  type readCanvasAssistantSessionParams = {
    /** 画布UUID */
    id: string;
    /** 会话UUID */
    sid: string;
  };

  type readCanvasInvitationLinkParams = {
    /** Canvas UUID */
    id: string;
    /** Invitation UUID */
    iid: string;
  };

  type readDataCenterParams = {
    /** from */
    from?: string;
    /** to */
    to?: string;
    /** zone */
    zone?: string;
    /** compare */
    compare?: string;
    /** Organization UUID */
    organization?: string;
    /** personal or team */
    space_type?: string;
    /** scope */
    scope?: string;
    /** project */
    project?: string;
    /** origin */
    origin?: string;
    /** model */
    model?: string;
    /** modality */
    modality?: string;
    /** dimension */
    dimension?: string;
    /** unit */
    unit?: string;
    /** interval */
    interval?: string;
    /** metric */
    metric?: string;
    /** group */
    group?: string;
    /** day */
    day?: string;
    /** period */
    period?: string;
    /** lookup */
    lookup?: string;
    /** Observation days */
    window?: number;
    /** Fixed publication */
    generation?: number;
    /** Zero-based receipt page */
    page?: number;
  };

  type readDirectorRecoveryParams = {
    /** 画布UUID */
    id: string;
    /** 导演节点UUID */
    nid: string;
  };

  type readLogCenterParams = {
    /** environment */
    environment?: string;
    /** lookup */
    lookup?: string;
    /** group */
    group?: string;
    /** from */
    from?: string;
    /** to */
    to?: string;
    /** service */
    service?: string;
    /** outcome */
    outcome?: string;
    /** Minimum observed step duration in milliseconds */
    min_ms?: string;
    /** q */
    q?: string;
    /** cursor */
    cursor?: string;
  };

  type readMediaExportLaunchParams = {
    /** Opaque short-lived export capability */
    token: string;
  };

  type readMonitoringParams = {
    /** Grouping */
    group?: string;
    /** Fact family */
    domain?: string;
    /** Calendar days */
    days?: number;
    /** Last day in Shanghai */
    to?: string;
    /** Actor UUID */
    actor?: string;
    /** Payer UUID */
    scope?: string;
    /** Project UUID */
    project?: string;
    /** Request UUID */
    request?: string;
    /** Screen code */
    screen?: string;
    /** Device category */
    device?: string;
    /** Method and route template */
    endpoint?: string;
    /** Model name */
    model?: string;
    /** Shanghai calendar year for daily credit consumption */
    year?: number;
    /** Find a group */
    search?: string;
    /** Ranking metric */
    sort?: string;
    /** Zero based page */
    page?: number;
  };

  type ReadNotificationInput = {
    command_id?: string;
  };

  type readNotificationParams = {
    /** Inbox notification UUID */
    id: string;
  };

  type readPlatformTaskUsageParams = {
    /** First calendar day */
    from?: string;
    /** Last calendar day */
    to?: string;
    /** Time zone */
    zone?: string;
    /** Task category: image, video or text */
    kind?: string;
    /** Member, project or canvas name or ID */
    search?: string;
    /** Fixed publication */
    generation?: number;
    /** Zero-based page */
    page?: number;
    /** Organization UUID */
    organization?: string;
    /** Personal or team */
    space_type?: string;
    /** Scope UUID */
    scope?: string;
    /** Project UUID */
    project?: string;
    /** Origin */
    origin?: string;
    /** Model UUID */
    model?: string;
    /** Model capability */
    modality?: string;
  };

  type readPromptDraftParams = {
    /** 项目 */
    pid: string;
    /** 草稿 */
    id: string;
  };

  type readTeamTaskUsageParams = {
    /** Team UUID */
    id: string;
    /** First calendar day */
    from?: string;
    /** Last calendar day */
    to?: string;
    /** Time zone */
    zone?: string;
    /** Task category: image, video or text */
    kind?: string;
    /** Member, project or canvas name or ID */
    search?: string;
    /** Fixed publication */
    generation?: number;
    /** Zero-based page */
    page?: number;
  };

  type ReauthenticationRequest = {
    password: string;
  };

  type Receipt = {
    canvas_ids?: string[];
    confirmed_version_id?: string;
    content_sha256?: string;
    created_entry_id?: string;
    created_version_id?: string;
    draft?: DraftOrigin;
    entry_id?: string;
    kind?: Kind;
    project_revision?: number;
    redirect_id?: string;
    revision?: number;
    turnaround?: Turnaround;
    version_id?: string;
    version_number?: number;
  };

  type reconcileMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
  };

  type reconcileMediaLibraryPackageParams = {
    /** 批次UUID */
    job_id: string;
  };

  type reconcileMediaPurgeParams = {
    /** 清理UUID */
    job_id: string;
  };

  type reconcileMediaTransferParams = {
    /** 转移UUID */
    job_id: string;
  };

  type reconcileProjectCopyParams = {
    /** 复制任务UUID */
    id: string;
  };

  type reconcileScriptFileImportParams = {
    /** Project UUID */
    pid: string;
    /** Import UUID */
    id: string;
  };

  type reconcileScriptSourceWriteParams = {
    /** 项目UUID */
    pid: string;
    /** 保存意图UUID */
    wid: string;
  };

  type recoverOperationParams = {
    /** 原操作UUID */
    id: string;
  };

  type Recovery = {
    result?: CommandResult;
    state?: string;
  };

  type recycleProjectFolderParams = {
    /** 目录UUID */
    folder_id: string;
  };

  type Reference = {
    bindingGeneration?: number;
    id?: string;
    mediaKind?: string;
    order?: number;
    role?: string;
    source?: ReferenceSource;
  };

  type ReferenceAttrs = {
    referenceId?: string;
  };

  type ReferenceInput = {
    asset_id?: string;
    role?: ImageRole;
  };

  type ReferenceMapping = {
    label?: string;
    media_seq_nos?: number[];
    reference_id?: string;
    role?: string;
  };

  type ReferenceSource = {
    clientUploadId?: string;
    description?: string;
    kind?: string;
    media?: SourceMedia[];
    sourceId?: string;
    sourceVersion?: string;
    uploadAttemptId?: string;
    uploadSessionId?: string;
  };

  type ReferencesRequest = {
    expected_revision?: number;
    references?: ReferenceInput[];
  };

  type RegisterCatalogTariffInput = {
    cached_rate?: string;
    context_tokens?: number;
    currency?: string;
    image_sizes?: string[];
    input_rate?: string;
    max_duration?: number;
    max_output_tokens?: number;
    max_outputs?: number;
    min_duration?: number;
    output_rate?: string;
    per_image_rate?: string;
    route_id?: string;
    source_url?: string;
    supports_stream?: boolean;
    video_rate?: string;
    video_resolutions?: string[];
  };

  type RegisterCatalogTariffResult = {
    reference_id?: string;
    upstream_revision_id?: string;
  };

  type RegisterConsumer = {
    budget?: number;
    group_code?: string;
    model_id?: string;
    name?: string;
    operation_key?: string;
    project_id?: string;
    seconds?: number;
  };

  type RegisteredGraderInfo = {
    description: string;
    id: string;
  };

  type registerProjectKnowledgeSourceParams = {
    /** 项目 UUID */
    pid: string;
  };

  type RegisterText = {
    asset_id: string;
    asset_revision: number;
  };

  type RegistrationCompleteRequest = {
    confirm_password: string;
    display_name: string;
    password: string;
    registration_grant: string;
    terms_accepted: boolean;
    terms_version: string;
  };

  type RegistrationCompleteView = {
    account_id: string;
    next: string;
  };

  type RegistrationStartRequest = {
    email: string;
    invitation_token: string;
  };

  type RegistrationVerifyRequest = {
    code: string;
  };

  type RegistrationVerifyView = {
    outcome: string;
    registration_grant: string;
  };

  type ReminderSettings = {
    credit_mode?: string;
    credit_threshold?: number;
    model_change?: boolean;
    reference_video?: boolean;
    revision?: number;
  };

  type ReminderSettingsUpdate = {
    credit_mode: string;
    credit_threshold: number;
    model_change: boolean;
    reference_video: boolean;
    revision: number;
  };

  type removeTeamMemberParams = {
    /** Resource UUID */
    id: string;
    /** Resource UUID */
    uid: string;
  };

  type renameCanvasParams = {
    /** 画布UUID */
    id: string;
  };

  type RenameDTO = {
    expected_revision?: string;
    name?: string;
  };

  type renameTeamParams = {
    /** Resource UUID */
    id: string;
  };

  type reorderScriptSourcesParams = {
    /** 项目UUID */
    pid: string;
  };

  type replaceBibleReferencesParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
    /** Appearance UUID */
    look: string;
  };

  type RequestAnalyticsSummary = {
    avg_latency_ms?: number;
    failed_requests?: number;
    succeeded_requests?: number;
    success_rate?: number;
    total_charged_credits?: number;
    total_margin_micros?: number;
    total_purchase_micros?: number;
    total_requests?: number;
    total_sale_micros?: number;
  };

  type RequestCredits = {
    authorized?: number;
    extra_charged?: number;
    held?: number;
    overage?: number;
    released?: number;
    reserved?: number;
  };

  type RequestLogRecord = {
    attempt_count?: number;
    attempts?: AttemptRecord[];
    capability?: GatewayCapability;
    channels?: string;
    charged_credits?: number;
    created_at?: string;
    credits?: RequestCredits;
    error_code?: string;
    error_message?: string;
    id?: string;
    margin_micros?: number;
    model_code?: string;
    origin?: string;
    purchase_micros?: number;
    sale_micros?: number;
    state?: string;
    stream?: boolean;
    total_latency_ms?: number;
    usage_summary?: Usage;
  };

  type resendAccountInvitationParams = {
    /** Invitation ID */
    id: string;
  };

  type resendRegistrationParams = {
    /** Operation UUID */
    id: string;
  };

  type resendTeamInvitationParams = {
    /** Team ID */
    id: string;
    /** Invitation ID */
    iid: string;
  };

  type resolveProjectCitationParams = {
    /** 项目 UUID */
    pid: string;
  };

  type resolvePromptSubmissionParams = {
    /** 项目 */
    pid: string;
    /** 提交 */
    id: string;
  };

  type resolvePromptUploadParams = {
    /** 项目 */
    pid: string;
    /** 原上传尝试 UUID */
    attempt: string;
  };

  type ResolveSubmissionRequest = {
    action?: string;
    expected_epoch?: number;
  };

  type resplitScriptEpisodesParams = {
    /** 项目UUID */
    pid: string;
  };

  type respondRunInteractionParams = {
    /** 项目 UUID */
    pid: string;
    /** 会话 UUID */
    sid: string;
    /** 运行 UUID */
    rid: string;
  };

  type restoreBibleEntryParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type restorePlatformTeamParams = {
    /** Team ID */
    id: string;
  };

  type restoreProjectParams = {
    /** 项目UUID */
    pid: string;
  };

  type restoreTeamMemberParams = {
    /** Resource UUID */
    id: string;
    /** Resource UUID */
    uid: string;
  };

  type restoreTeamParams = {
    /** Team ID */
    id: string;
  };

  type ResultRequest = {
    expected_revision?: number;
    operation_id?: string;
    output_id?: string;
  };

  type ResultSource = {
    input_sha256?: string;
    operation_id?: string;
    output_id?: string;
    output_sha256?: string;
  };

  type resumeCanvasInvitationFlowParams = {
    /** Flow UUID */
    flow: string;
  };

  type resumeOperationBatchParams = {
    /** Batch UUID */
    id: string;
  };

  type retryMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
  };

  type retryMediaExportParams = {
    /** Export UUID */
    job_id: string;
  };

  type retryMediaTransferParams = {
    /** 转移UUID */
    job_id: string;
  };

  type retryProjectCopyParams = {
    /** 复制任务UUID */
    id: string;
  };

  type retryProjectKnowledgeSourceParams = {
    /** 项目 UUID */
    pid: string;
    /** 资料 UUID */
    id: string;
  };

  type retryScriptFileImportParams = {
    /** Project UUID */
    pid: string;
    /** Import UUID */
    id: string;
  };

  type reviewAgentRunParams = {
    /** 原运行 ID */
    runId: string;
    /** 项目 ID */
    projectId: string;
  };

  type ReviewCommand = {
    decision?: SceneDecision;
    expected_revision?: string;
    request_key?: string;
    scene_key?: string;
    structure_id?: string;
  };

  type ReviewCoverage = {
    complete?: boolean;
    episodes?: number;
    failed?: number;
    lines?: number;
    missing_structures?: string[];
    reviewed?: number;
    scenes?: number;
    unassigned?: number;
    unbound_speakers?: number;
    unchecked_actions?: number;
    verified?: number;
  };

  type ReviewGatewayMember = {
    credential_id?: string;
    model_id?: string;
    operation_key?: string;
    reason?: string;
    route_id?: string;
  };

  type ReviewInput = {
    local_review_confirmed?: boolean;
    project_id?: string;
    revision?: number;
    sha256?: string;
  };

  type reviewMediaDepthParams = {
    /** Depth UUID */
    job_id: string;
  };

  type reviewMediaExportParams = {
    /** Export UUID */
    job_id: string;
  };

  type ReviewReceipt = {
    actor_id?: string;
    created_at?: string;
    review_revision?: number;
    scene_key?: string;
    structure_id?: string;
  };

  type ReviewSheet = {
    decision?: SceneDecision;
    last?: ReviewReceipt;
    lines?: SceneLine[];
    matches?: SceneMatch[];
    parser?: string;
    position?: ScenePosition;
    revision?: string;
    script_version_id?: string;
    subjects?: SceneSubject[];
    suggestions?: OccurrenceDecision[];
    unassigned?: UnassignedLine[];
  };

  type RevisionInput = {
    expected_revision?: number;
  };

  type revokeAccountInvitationParams = {
    /** Invitation ID */
    id: string;
  };

  type revokeAiIntegrationGrantParams = {
    /** 标识 */
    id: string;
  };

  type revokeGatewayConsumerParams = {
    /** 调用授权号 */
    id: string;
  };

  type revokePlatformTeamInvitationParams = {
    /** Team ID */
    id: string;
    /** Invitation ID */
    iid: string;
  };

  type revokeTeamInvitationParams = {
    /** Team ID */
    id: string;
    /** Invitation ID */
    iid: string;
  };

  type RichAttrs = {
    language?: string;
    level?: number;
    start?: number;
    text_align?: string;
  };

  type RichDocument = {
    attrs?: RichAttrs;
    content?: RichDocument[];
    marks?: RichMark[];
    text?: string;
    type?: string;
  };

  type RichMark = {
    attrs?: MarkAttrs;
    type?: string;
  };

  type RoutePatchInput = {
    enabled?: boolean;
    id?: string;
    priority?: number;
    purchase_price?: PriceSpec;
    variants?: ChannelModelVariant[];
    weight?: number;
  };

  type RoutingGroup = {
    code?: string;
    enabled?: boolean;
    members?: RoutingTarget[];
    name?: string;
    pattern?: string;
    strategy?: string;
  };

  type RoutingTarget = {
    model_id?: string;
    priority?: number;
    weight?: number;
  };

  type RunChargeReview = {
    pendingMicros: number;
    settledMicros: number;
  };

  type RunEvalSuiteInput = {
    triggerSource: "admin_manual";
  };

  type runEvalSuiteParams = {
    /** idOrSlug */
    idOrSlug: string;
  };

  type RunInput = {
    attempt: string;
    content: string;
    mode: "steer" | "follow_up";
    request_id: string;
  };

  type RunInputReceipt = {
    attempt: string;
    request_id: string;
    run_id: string;
    sequence: number;
  };

  type RunInputWithdrawal = {
    attempt: string;
    request_id: string;
  };

  type RunInputWithdrawalReceipt = {
    attempt: string;
    request_id: string;
    run_id: string;
    sequence: number;
    withdrawn: boolean;
  };

  type RunInteraction = {
    allowed_actions: string[];
    decision_id?: string;
    expires_at: string;
    id: string;
    kind:
      | "clarification"
      | "plan_review"
      | "action_approval"
      | "checkpoint_handoff";
    resolution_action?: string;
    run_id: string;
    status: "pending" | "resolved" | "cancelled" | "expired";
    steps: InteractionStep[];
    title: string;
  };

  type RunPage = {
    items: RunSummary[];
    next_cursor?: string;
    timeline?: ConversationEntry[];
  };

  type RunReview = {
    cost?: RunChargeReview;
    decisions: DecisionReview[];
    runId: string;
  };

  type RunSnapshot = {
    events: CommittedEvent[];
    execution_available: boolean;
    goal: string;
    history_incomplete?: boolean;
    input?: AuthorizedInput;
    manifest: Record<string, any>;
    messages_page: MessagePage;
    recovery?: Record<string, any>[];
    retry_of_run_id?: string;
    root_run_id: string;
    session_id: string;
    snapshot_cursor: string;
    state: AgentState;
    submission_id: string;
  };

  type RunSummary = {
    accepted_revision: number;
    created_at: string;
    input_excerpt: string;
    retry_of_run_id?: string;
    root_run_id: string;
    session_id: string;
    status: string;
  };

  type SampleInput = {
    asset_id?: string;
    name?: string;
  };

  type SampleVoice = {
    media?: MediaFact;
    name?: string;
  };

  type SaveAnnouncementInput = {
    command_id?: string;
    content?: AnnouncementContent;
    expected_version?: string;
  };

  type SaveChannelInput = {
    access_key_id?: string;
    api_format?: APIFormat;
    api_key?: string;
    base_url?: string;
    credential_name?: string;
    enabled?: boolean;
    extra_config?: Record<string, any>;
    headers?: Record<string, any>;
    id?: string;
    logo_asset_id?: string;
    max_concurrency?: number;
    name?: string;
    preset_id?: string;
    quota_group?: string;
    retired_models?: string[];
    rpm_limit?: number;
    secret_key?: string;
    selected_models?: ChannelModelSelection[];
    sort_order?: number;
  };

  type SaveDirectorRecoveryInput = {
    base_fingerprint?: string;
    director?: DirectorConfig;
    epoch?: string;
    expected_revision?: number;
  };

  type saveDirectorRecoveryParams = {
    /** 画布UUID */
    id: string;
    /** 导演节点UUID */
    nid: string;
  };

  type SaveInput = {
    description?: string;
    expected_revision?: number;
    name?: string;
    primary?: MediaSelection;
    references?: MediaSelection[];
    type?: "character" | "scene" | "prop" | "product" | "style" | "other";
    voice?: SubjectVoiceSelection;
  };

  type savePlatformNotificationParams = {
    /** Announcement UUID */
    id: string;
  };

  type saveProjectModelDefaultsParams = {
    /** 项目UUID */
    pid: string;
  };

  type savePromptDraftParams = {
    /** 项目 */
    pid: string;
    /** 草稿 */
    id: string;
  };

  type savePromptPreferenceParams = {
    /** 只读目录中的操作标识 */
    operation: string;
  };

  type SaveRequest = {
    base_template_id: string;
    content?: string;
    expected_revision: number;
    mode: Mode;
  };

  type ScalarSpan = {
    end?: number;
    start?: number;
  };

  type SceneDecision = {
    empty_scene?: boolean;
    facts?: OccurrenceDecision[];
    reason?: string;
    reviewed?: string[];
    status?: string;
  };

  type SceneLine = {
    bound_id?: string;
    key?: string;
    source_end?: number;
    source_start?: number;
    speaker?: string;
    text?: string;
    type?: string;
  };

  type SceneMatch = {
    candidates?: string[];
    quote?: SceneQuote;
  };

  type ScenePosition = {
    episode_id?: string;
    episode_no?: number;
    episode_title?: string;
    heading?: string;
    inherited?: boolean;
    reason?: string;
    review_revision?: number;
    scene_key?: string;
    scene_no?: number;
    source_hash?: string;
    status?: string;
    structure_id?: string;
    structure_version?: number;
  };

  type SceneQuote = {
    end?: number;
    field?: string;
    line_key?: string;
    start?: number;
    text?: string;
  };

  type SceneSubject = {
    aliases?: string[];
    id?: string;
    kind?: string;
    name?: string;
    version_id?: string;
  };

  type SceneTimeline = {
    aspect_ratio?: string;
    canvas_id?: string;
    digest?: string;
    episode_title?: string;
    export_revision?: number;
    fps?: number;
    product_brief_id?: string;
    shots?: SceneTimelineShot[];
    timeline_node_id?: string;
  };

  type SceneTimelineChoice = {
    digest: string;
  };

  type SceneTimelineShot = {
    asset_id?: string;
    duration_ms?: number;
    node_id?: string;
    prompt?: string;
    revision?: number;
    sha256?: string;
    shot_digest?: string;
    status?: string;
    title?: string;
  };

  type searchAiCreditRecipientsParams = {
    /** 名称或账号 */
    q?: string;
    /** 发放对象类型 */
    kind?: "personal" | "team";
  };

  type searchProjectKnowledgeParams = {
    /** 项目 UUID */
    pid: string;
  };

  type SecurityEventPageView = {
    as_of: string;
    first_cursor: string;
    items: SecurityEventView[];
    next_cursor: string | null;
  };

  type SecurityEventView = {
    action: string;
    actor_id: string;
    created_at: string;
    id: string;
    reason: string;
    request_id: string;
    result: string;
    safe_diff: Record<string, any>;
    target_user_id: string;
    team_id: string;
  };

  type SessionGovernanceRequest = {
    expected_revision?: string;
    reason?: string;
  };

  type SessionItemView = {
    absolute_expires_at: string;
    created_at: string;
    current: boolean;
    device_summary: string;
    id: string;
    last_active_at: string;
  };

  type SessionPageView = {
    as_of: string;
    items: SessionItemView[];
    next_cursor: string;
  };

  type SessionView = {
    actor_id: string;
    canvas_id?: string;
    created_at?: string;
    execution_revision: number;
    id: string;
    org_id: string;
    pinned?: boolean;
    project_id: string;
    run?: RunSnapshot;
    scope_id: string;
    title: string;
  };

  type setAgentEpisodeProductionParams = {
    /** 项目UUID */
    pid: string;
    /** 分集UUID */
    eid: string;
  };

  type setAgentSkillEnabledParams = {
    /** 项目UUID */
    pid: string;
    /** Skill UUID */
    id: string;
    /** Skill 版本 */
    version: string;
  };

  type setBibleDefaultLookParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
    /** Appearance UUID */
    look: string;
  };

  type setGatewayModelsEnabledParams = {
    /** 页码 */
    page?: number;
    /** 每页条数 */
    page_size?: 10 | 20 | 50;
    /** 模型或渠道 */
    search?: string;
    /** 能力 */
    capability?: string;
  };

  type setPlatformNotificationEnabledParams = {
    /** Announcement UUID */
    id: string;
  };

  type setSubjectFavoriteParams = {
    /** 主体UUID */
    id: string;
  };

  type SettingsGovernanceRequest = {
    expected_revision?: string;
    reason?: string;
    registration_enabled?: boolean;
    team_creation_enabled?: boolean;
  };

  type shareProductBriefParams = {
    /** 项目 UUID */
    pid: string;
    /** 商品版本 UUID */
    bid: string;
  };

  type ShotFieldChoice = {
    decision: "adopted" | "discarded";
  };

  type ShotFieldDecision = {
    commit_seq?: string;
    content_revision?: string;
    proposal_id?: string;
    status?: "pending" | "adopted" | "discarded";
  };

  type ShotImageDraft = {
    canvas_id?: string;
    image_node_id?: string;
    shot_id?: string;
    source_node_id?: string;
  };

  type ShotVideoDraft = {
    canvas_id?: string;
    shot_id?: string;
    source_node_id?: string;
    video_node_id?: string;
  };

  type SkillEnabledRequest = {
    enabled?: boolean;
  };

  type SkillInput = {
    body?: string;
    description?: string;
    name?: string;
    request_id?: string;
    /** Base64 attachments by path */
    resources?: Record<string, any>;
    skill_id?: string;
    version?: string;
  };

  type SkillPublication = {
    audience?: string;
    expected_current_hash?: string;
    resource_hash?: string;
  };

  type SkillVersion = {
    builtin_name?: string;
    delivery_count?: number;
    delivery_kind?: string;
    delivery_kinds?: string[];
    delivery_shape?: string;
    description?: string;
    enabled?: boolean;
    entries?: string[];
    flow_eligible?: boolean;
    generation_kind?: string;
    name?: string;
    other_project?: boolean;
    owned?: boolean;
    preview_image?: string;
    publication?: string;
    reasoning_effort?: string;
    required_input?: string;
    resource_hash?: string;
    role?: string;
    scope?: string;
    skill_id?: string;
    source_kind?: string;
    version?: string;
  };

  type smokeTestAiGatewayRouteParams = {
    /** route_id */
    route_id: string;
  };

  type Source = {
    canvas_id?: string;
    node_id?: string;
    revision?: number;
  };

  type SourceAction = "create" | "update" | "import" | "delete" | "reorder";

  type SourceChange = {
    new_source_id?: string;
    old_source_id?: string;
    source_lineage_id?: string;
  };

  type SourceControlAction = "cancel" | "reconcile";

  type SourceControlReceipt = {
    accepted?: boolean;
    action?: SourceControlAction;
    intent_id?: string;
    revision?: number;
  };

  type SourceControlRequest = {
    expected_revision?: number;
  };

  type SourceDeleteRequest = {
    base_version_id?: string;
    expected_revision?: number;
  };

  type SourceDetail = {
    char_count?: number;
    content_hash?: string;
    document?: RichDocument;
    id?: string;
    media_asset_id?: string;
    origin?: SourceOrigin;
    plain_text?: string;
    position?: number;
    previous_source_id?: string;
    provenance?: SourceProvenance;
    rich_sha256?: string;
    source_kind?: SourceKind;
    source_lineage_id?: string;
    source_revision?: number;
    source_span?: SourceSpan;
    status?: SourceStatus;
    title?: string;
  };

  type SourceExtractionWarning = {
    code?: string;
    count?: number;
    paragraph?: number;
  };

  type SourceHistoryPage = {
    items?: SourceSummary[];
    next_revision?: number;
  };

  type SourceImportItem = {
    document?: RichDocument;
    original_html?: string;
    provenance?: SourceProvenance;
    source_kind?: SourceKind;
    status?: SourceStatus;
    title?: string;
  };

  type SourceImportRequest = {
    base_version_id?: string;
    expected_revision?: number;
    rights_confirmed?: boolean;
    sources?: SourceImportItem[];
  };

  type SourceKind = "chapter" | "episode" | "document";

  type SourceLine = {
    end?: number;
    key?: string;
    speaker?: string;
    speaker_binding?: SpeakerBinding;
    speaker_candidate_id?: string;
    start?: number;
    suggested?: string;
    text?: string;
  };

  type SourceMedia = {
    bindingId?: string;
    mediaKind?: string;
    sourceId?: string;
    sourceVersion?: string;
  };

  type SourceOrigin = "manual" | "beeftv" | "file";

  type SourceOriginMapping = {
    decoded_end?: number;
    decoded_start?: number;
    paragraph?: number;
    part?: string;
    span_end?: number;
    span_start?: number;
  };

  type SourcePage = {
    items?: SourceSummary[];
    next_position?: number;
    version_id?: string;
  };

  type SourceProvenance = {
    encoding?: string;
    external_id?: string;
    external_position?: number;
    mapping?: SourceOriginMapping[];
    warnings?: SourceExtractionWarning[];
  };

  type SourceReceipt = {
    appended_episode_id?: string;
    changed?: boolean;
    duplicate?: boolean;
    project_revision?: number;
    script_revision?: number;
    source_mappings?: SourceChange[];
    split_set_id?: string;
    version_id?: string;
  };

  type SourceReorderRequest = {
    base_version_id?: string;
    expected_revision?: number;
    source_lineage_ids?: string[];
  };

  type SourceSnapshotDetail = {
    char_count?: number;
    content_hash?: string;
    document?: RichDocument;
    id?: string;
    media_asset_id?: string;
    origin?: SourceOrigin;
    original_html?: string;
    plain_text?: string;
    position?: number;
    previous_source_id?: string;
    provenance?: SourceProvenance;
    rich_sha256?: string;
    source_kind?: SourceKind;
    source_lineage_id?: string;
    source_revision?: number;
    status?: SourceStatus;
    title?: string;
  };

  type SourceSpan = {
    end?: number;
    position?: number;
    source_id?: string;
    source_lineage_id?: string;
    start?: number;
  };

  type SourceStatus = "draft" | "ready" | "completed";

  type SourceSummary = {
    char_count?: number;
    content_hash?: string;
    id?: string;
    media_asset_id?: string;
    origin?: SourceOrigin;
    position?: number;
    previous_source_id?: string;
    rich_sha256?: string;
    source_kind?: SourceKind;
    source_lineage_id?: string;
    source_revision?: number;
    status?: SourceStatus;
    title?: string;
  };

  type SourceWriteIntent = {
    action?: SourceAction;
    active_io?: boolean;
    base_version_id?: string;
    can_control?: boolean;
    cancellation_requested?: boolean;
    confirmed_object_count?: number;
    created_at?: string;
    expected_script_revision?: number;
    id?: string;
    needs_reconciliation?: boolean;
    object_count?: number;
    revision?: number;
    status?: CommandStatus;
    updated_at?: string;
  };

  type SourceWritePage = {
    current_actor_id?: string;
    current_org_id?: string;
    items?: SourceWriteIntent[];
    next_after?: number;
  };

  type SourceWriteRequest = {
    append_episode?: boolean;
    base_version_id?: string;
    document?: RichDocument;
    expected_revision?: number;
    original_html?: string;
    provenance?: SourceProvenance;
    rights_confirmed?: boolean;
    source_kind?: SourceKind;
    status?: SourceStatus;
    title?: string;
  };

  type SpacePageView = {
    items: SpaceView[];
    team_creation_enabled: boolean;
  };

  type SpaceView = {
    avatar_url?: string;
    id: string;
    kind: string;
    name: string;
    read_only_reason?: "viewer" | "archived" | "governance_blocked";
    role: string;
    team_id: string;
    writable: boolean;
  };

  type SpeakerBinding = {
    character_id?: string;
    version_id?: string;
  };

  type splitBibleCharacterParams = {
    /** Project UUID */
    pid: string;
    /** Character kind */
    kind: "character";
    /** Parent character UUID */
    id: string;
  };

  type SplitConfirmation = {
    actor_id?: string;
    candidate_set_id?: string;
    created_at?: string;
    episodes?: Episode[];
    formal_set_id?: string;
    id?: string;
    org_id?: string;
    preface?: ScalarSpan;
    project_id?: string;
    revision?: number;
    version_id?: string;
  };

  type SplitReceipt = {
    confirmation_id?: string;
    episode_mappings?: EpisodeMapping[];
    episodes?: Episode[];
    project_revision?: number;
    renamed_episode_ids?: string[];
    script_revision?: number;
    split_revision?: number;
    split_set_id?: string;
  };

  type SplitRequest = {
    character?: CharacterInput;
    expected_revision?: number;
  };

  type SplitReviewRequest = {
    ack_invalidate?: boolean;
    boundaries?: EpisodeBoundary[];
    candidate_set_id?: string;
    expected_revision?: number;
    expected_split_revision?: number;
    preface?: ScalarSpan;
    version_id?: string;
  };

  type SplitSet = {
    boundaries?: EpisodeBoundary[];
    created_at?: string;
    id?: string;
    kind?: SplitSetKind;
    org_id?: string;
    origin?: SplitSetOrigin;
    preface?: ScalarSpan;
    project_id?: string;
    version_id?: string;
    warnings?: string[];
  };

  type SplitSetKind = "candidate" | "formal";

  type SplitSetOrigin = "sources" | "rules" | "manual";

  type StartRequest = {
    canvas_id?: string;
    expected_execution_revision?: number;
    goal_contract?: GoalContract;
    input?: Record<string, any>;
    manifest?: Record<string, any>;
    quoted_from?: QuoteRef;
    request_id?: string;
    retry_of_run_id?: string;
  };

  type StorageUsage = {
    calculated_at?: string;
    current_actor_id?: string;
    current_org_id?: string;
    library_id?: string;
    limit_bytes?: number | null;
    object_count?: number;
    scope?: LibraryScope;
    used_bytes?: number;
  };

  type Storyboard = {
    shots?: StoryboardShot[];
  };

  type StoryboardQuote = {
    board: number;
    position: number;
    version: string;
  };

  type StoryboardRequest = {
    continuity: string;
    scene: number;
  };

  type StoryboardShot = {
    action?: string;
    adopted?: StoryboardTake;
    camera?: string;
    dialogue?: string;
    duration_ms?: number;
    id?: string;
    revision?: number;
    sound?: string;
    title?: string;
  };

  type StoryboardTake = {
    asset_id?: string;
    asset_version?: number;
    operation_id?: string;
    output_id?: string;
    shot_revision?: number;
  };

  type StoryboardTargetDto = {
    board_id: string;
    ordinal: number;
    shot_id: string;
    shot_revision: number;
  };

  type StoryState = {
    automatic?: boolean;
    episode_no?: number;
    polarity?: string;
    relation?: string;
    scene_key?: string;
    scene_no?: number;
    structure_id?: string;
    subject?: SceneSubject;
  };

  type StructureReceipt = {
    episode_revision?: number;
    project_revision?: number;
    review_status?: StructureReviewStatus;
    script_revision?: number;
    structure_id?: string;
    version_no?: number;
  };

  type StructureReviewStatus = "candidate" | "confirmed";

  type StudioBrief = {
    choose_skill?: boolean;
    episodes?: number;
    market?: string;
    mode?: string;
    needs_file?: boolean;
    pins?: StudioPin[];
    ratio?: string;
    source_language?: string;
    style?: string;
    style_id?: string;
    style_revision?: number;
    target_language?: string;
    text?: string;
  };

  type StudioPin = {
    asset_id?: string;
    asset_revision?: number;
    id?: string;
    revision?: number;
    slot?: string;
  };

  type StyleLibraryChangeResult = {
    action?: string;
    deleted?: boolean;
    preset?: StyleLibraryDetail;
    request_id?: string;
  };

  type StyleLibraryDeleteRequest = {
    expected_revision?: number;
  };

  type StyleLibraryDetail = {
    can_edit?: boolean;
    category?: string;
    cover_asset_id?: string | null;
    cover_item_id?: string;
    id?: string;
    name?: string;
    negative_prompt?: string;
    owned?: boolean;
    prompt_fragment?: string;
    reference_asset_ids?: string[];
    reference_items?: StyleLibraryReference[];
    references_available?: boolean;
    revision?: number;
  };

  type StyleLibraryEntry = {
    can_edit?: boolean;
    category?: string;
    cover_asset_id?: string | null;
    cover_item_id?: string;
    id?: string;
    name?: string;
    owned?: boolean;
    reference_asset_ids?: string[];
    reference_items?: StyleLibraryReference[];
    references_available?: boolean;
    revision?: number;
  };

  type StyleLibraryListResponse = {
    items?: StyleLibraryEntry[];
    next_cursor?: string | null;
  };

  type StyleLibraryReference = {
    asset_id?: string;
    asset_revision?: number;
    id?: string;
    revision?: number;
    title?: string;
  };

  type StyleLibrarySaveRequest = {
    category?: "realistic" | "2d" | "3d";
    name?: string;
    prompt_fragment?: string;
    reference_asset_ids?: string[];
  };

  type StyleLibraryUpdateRequest = {
    category?: "realistic" | "2d" | "3d";
    expected_revision?: number;
    name?: string;
    prompt_fragment?: string;
    reference_asset_ids?: string[];
  };

  type StylePresetListResponse = {
    items?: StylePresetSummary[];
    next_cursor?: string | null;
  };

  type StylePresetSummary = {
    id?: string;
    name?: string;
    style_subtype?: string;
    style_type?: string;
  };

  type SubjectCapability = {
    available?: boolean;
    reason?: string;
  };

  type SubjectConfig = {
    local?: SubjectLocal;
    subject_id?: string;
    version?: number;
    version_id?: string;
  };

  type SubjectDetail = {
    created_at?: string;
    description?: string;
    favorite?: boolean;
    id?: string;
    name?: string;
    owner_scope_id?: string;
    primary?: Media;
    references?: Media[];
    revision?: number;
    type?: "character" | "scene" | "prop" | "product" | "style" | "other";
    updated_at?: string;
    version_id?: string;
    voice?: Voice;
  };

  type SubjectLocal = {
    description?: string;
    primary?: SubjectMedia;
    references?: SubjectMedia[];
    voice?: SubjectVoice;
  };

  type SubjectMedia = {
    asset_id?: string;
    asset_revision?: number;
    binding_id?: string;
    kind?: string;
    source_node_id?: string;
  };

  type SubjectPage = {
    capabilities?: Capabilities;
    current_actor_id?: string;
    current_scope_id?: string;
    items?: SubjectDetail[];
    next_cursor?: string | null;
    page?: number;
    page_size?: number;
    total?: number;
  };

  type SubjectSourceCapabilities = {
    upscaled_filter?: boolean;
    upscaled_reason?: string;
  };

  type SubjectSourceItem = {
    created_at?: string;
    favorite?: boolean;
    id?: string;
    kind?: string;
    media?: SubjectSourceMedia;
    project_id?: string | null;
    revision?: number;
    source?: SubjectSourceKind;
    title?: string;
    updated_at?: string;
    upscaled?: boolean;
  };

  type SubjectSourceKind =
    "personal_asset" | "generated_output" | "project_asset";

  type SubjectSourceMedia = {
    byte_size?: number;
    duration_ms?: number | null;
    file_name?: string;
    height?: number | null;
    id?: string;
    kind?: string;
    mime_type?: string;
    origin?: string;
    revision?: number;
    width?: number | null;
  };

  type SubjectSourcePage = {
    capabilities?: SubjectSourceCapabilities;
    current_actor_id?: string;
    current_scope_id?: string;
    items?: SubjectSourceItem[];
    page?: number;
    page_size?: number;
    total?: number;
  };

  type SubjectUploadAsset = {
    byte_size?: number;
    duration_ms?: number | null;
    file_name?: string;
    height?: number | null;
    id?: string;
    kind?: string;
    mime_type?: string;
    project_id?: string;
    revision?: number;
    width?: number | null;
  };

  type SubjectUploadResult = {
    asset?: SubjectUploadAsset;
    duplicate_of?: string | null;
  };

  type SubjectVoice = {
    media?: SubjectMedia;
    name?: string;
  };

  type SubjectVoiceSelection = {
    asset_id?: string;
    binding_id?: string;
    name?: string;
    project_id?: string;
  };

  type Submission = {
    confirm_key?: string;
    draft?: PromptDraft;
    epoch?: number;
    id?: string;
    input_source?: InputSource;
    operation_id?: string;
    quote?: EditorQuote;
    state?: string;
  };

  type SubmissionCurrent = {
    epoch?: number;
    submission?: Submission;
  };

  type submitRunInputParams = {
    /** 项目 UUID */
    pid: string;
    /** 会话 UUID */
    sid: string;
    /** 运行 UUID */
    rid: string;
  };

  type subscribeAgentEventsParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
    /** 运行UUID */
    rid: string;
  };

  type SubtitleStyle = {
    color?: string;
    font_size?: number;
    position?: string;
  };

  type Summary = {
    content_sha256?: string;
    head?: Head;
    name?: string;
  };

  type suspendPlatformTeamParams = {
    /** Team ID */
    id: string;
  };

  type suspendTeamMemberParams = {
    /** Resource UUID */
    id: string;
    /** Resource UUID */
    uid: string;
  };

  type SystemAssetTemplate = {
    description?: string;
    is_template?: boolean;
    key?: string;
    kind?: string;
    name?: string;
    node_count?: number;
    requires_model?: boolean;
  };

  type SystemVoice = {
    age?: string;
    favorite?: boolean;
    gender?: string;
    id?: string;
    language?: string;
    name?: string;
    style?: string;
  };

  type TariffKind = "token" | "per_image" | "per_second" | "per_request";

  type TariffSpec = {
    base_unit_price?: string;
    cache_write_per_million?: string;
    cached_input_per_million?: string;
    /** "USD" | "CNY" */
    currency?: string;
    custom_fx?: string;
    free_reference_images?: number;
    input_per_million?: string;
    kind?: TariffKind;
    /** empty inherits global default (1.1) */
    multiplier?: string;
    option_prices?: Record<string, any>;
    output_per_million?: string;
    reference_image_unit_price?: string;
    tiers?: TokenTierSpec[];
    use_global_fx?: boolean;
  };

  type TaskDetail = {
    audio_subtitle?: AudioSubtitle;
    batch_id?: string | null;
    billing_outcome?: BillingOutcome;
    cancel_requested?: boolean;
    canvas_prompt_preview?: string;
    canvas_results?: CanvasHistoryResult[];
    capability?: string;
    create_time?: string;
    editor_compiler_version?: string;
    editor_draft?: PromptDraft;
    editor_reference_mapping?: ReferenceMapping[];
    events?: TaskEvent[];
    failure_code?: string | null;
    finished_at?: string | null;
    id?: string;
    inputs?: TaskInput[];
    mode?: string;
    model_key?: string;
    model_name?: string;
    origin?: string;
    output_count?: number;
    outputs?: TaskOutput[];
    params?: Record<string, any>;
    project_id?: string;
    prompt_preparation?: PromptPreparation;
    queued?: boolean;
    quote_detail?: Record<string, any>;
    quote_expires_at?: string | null;
    quote_micros?: number | null;
    requested_by_me?: boolean;
    retryable?: boolean | null;
    reused_from_id?: string | null;
    settled_micros?: number | null;
    source?: CanvasSource | null;
    started_at?: string | null;
    status?: OperationStatus;
    target_content_version?: string;
    target_id?: string | null;
    target_type?: string;
    update_time?: string;
  };

  type TaskEvent = {
    create_time?: string;
    from_status?: string | null;
    id?: string;
    reason?: string | null;
    to_status?: string;
  };

  type TaskInput = {
    mask_asset_id?: string | null;
    media_asset_id?: string | null;
    media_asset_revision?: number;
    role?: string;
    sequence?: number;
    text?: string | null;
  };

  type TaskOutput = {
    create_time?: string;
    id?: string;
    kind?: string;
    media_asset_id?: string | null;
    /** MediaAssetRevision is the version visible to the author in this task snapshot. */
    media_asset_revision?: number;
    metadata?: number[];
    moderation_status?: string;
    /** OutputPolicy explicitly distinguishes usable unreviewed text from moderation approval. */
    output_policy?: string;
    sequence?: number;
    text?: string;
    text_truncated?: boolean;
  };

  type TaskPageResponse = {
    items?: TaskSummary[];
    next_cursor?: string | null;
  };

  type TaskSummary = {
    batch_id?: string | null;
    cancel_requested?: boolean;
    canvas_prompt_preview?: string;
    canvas_results?: CanvasHistoryResult[];
    capability?: string;
    create_time?: string;
    failure_code?: string | null;
    finished_at?: string | null;
    id?: string;
    mode?: string;
    model_key?: string;
    model_name?: string;
    origin?: string;
    project_id?: string;
    queued?: boolean;
    quote_micros?: number | null;
    retryable?: boolean | null;
    settled_micros?: number | null;
    source?: CanvasSource | null;
    started_at?: string | null;
    status?: OperationStatus;
    target_id?: string | null;
    target_type?: string;
    update_time?: string;
  };

  type TaskUsageBucket = {
    count?: number;
    day?: string;
    kind?: string;
  };

  type TaskUsageReport = {
    buckets?: TaskUsageBucket[];
    from?: string;
    generation?: number;
    page_size?: number;
    rows?: TaskUsageRow[];
    to?: string;
    total?: number;
    zone?: string;
  };

  type TaskUsageRow = {
    actor_id?: string;
    actor_name?: string;
    at?: string;
    canvas_id?: string;
    canvas_name?: string;
    key?: string;
    kind?: string;
    project_id?: string;
    project_name?: string;
    status?: string;
  };

  type teamAuthorityProposalsParams = {
    /** Team ID */
    id: string;
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Proposal status */
    status?: string;
  };

  type teamAvatarParams = {
    /** Team ID */
    id: string;
  };

  type TeamAvatarPreview = {
    asset_id?: string;
    expires_at?: string;
    url?: string;
  };

  type TeamBatchRequest = {
    action?: string;
    password?: string;
    reason?: string;
    targets?: BatchTarget[];
  };

  type TeamCreateRequest = {
    avatar_asset_id?: string;
    name: string;
  };

  type TeamCreditChangeRequest = {
    action: "set" | "add" | "clear" | "pause" | "resume";
    amount?: string;
    expected_revision: string;
    member_revision: string;
    reason: string;
  };

  type TeamCreditEntryView = {
    available_delta: string;
    capability?: string;
    created_at: string;
    held_delta: string;
    id: string;
    kind: string;
    project_id?: string;
    request_id?: string;
    spent_delta: string;
    state?: string;
    user_id: string;
  };

  type TeamCreditView = {
    available: string;
    entries: TeamCreditEntryView[];
    held: string;
    manager: boolean;
    members: TeamMemberCreditView[];
    next_cursor?: string;
  };

  type TeamInvitationRequest = {
    email?: string;
    team_role?: string;
  };

  type TeamInvitationSettingsRequest = {
    expected_revision?: string;
    invitation_enabled?: boolean;
  };

  type TeamLeaveRequest = {
    expected_revision: string;
  };

  type TeamLifecycleRequest = {
    expected_revision?: string;
    reason?: string;
  };

  type teamListInvitationsParams = {
    /** Team ID */
    id: string;
    /** Signed cursor */
    cursor?: string;
    /** Page size */
    limit?: number;
    /** Invitation status */
    status?: string;
  };

  type teamMemberAvatarParams = {
    /** Team ID */
    id: string;
    /** Member ID */
    uid: string;
  };

  type TeamMemberCreditView = {
    ceiling?: string;
    held: string;
    paused: boolean;
    revision: string;
    spent: string;
    user_id: string;
  };

  type TeamMemberPageView = {
    as_of: string;
    items: TeamMemberView[];
    member_count: number;
    next_cursor: string;
  };

  type TeamMembershipView = {
    role: string;
    status: string;
    team_id: string;
  };

  type TeamMemberStatisticsView = {
    as_of: string;
    filter: DirectoryExportFilter;
    member_states: Record<string, any>;
    team_id: string;
    total_members: number;
  };

  type TeamMemberView = {
    access_available?: boolean;
    avatar_asset_id: string;
    avatar_url?: string;
    display_name: string;
    email?: string;
    joined_at?: string;
    last_team_activity_at?: string;
    revision?: string;
    role: string;
    source?: string;
    status?: string;
    user_id: string;
  };

  type TeamMutation = {
    expected_revision: string;
    reason: string;
  };

  type TeamProfileRequest = {
    avatar_asset_id?: string | null;
    expected_revision?: string;
    name?: string;
    reason?: string;
  };

  type TeamRoleRequest = {
    expected_revision: string;
    reason: string;
    role: string;
  };

  type TeamView = {
    avatar_asset_id?: string;
    avatar_url?: string;
    capabilities: string[];
    governance_blocked: boolean;
    id: string;
    invitation_enabled: boolean;
    member_count: number;
    membership_revision: string;
    name: string;
    revision: string;
    role: string;
    status: string;
  };

  type TemplateRequest = {
    expected_customization_revision: number;
    expected_template_id: string;
    operation:
      | "chapter_assets_extract"
      | "character_extract"
      | "character_turnaround"
      | "storyboard_plan"
      | "storyboard_repair"
      | "storyboard_first_frame"
      | "storyboard_video"
      | "short_drama_outline"
      | "skill_draft";
    outline?: OutlineOptions;
  };

  type testAiGatewayCredentialParams = {
    /** id */
    id: string;
    /** cred_id */
    cred_id: string;
  };

  type TextPage = {
    items: TextSource[];
    next_cursor?: string;
  };

  type TextRatesCNY = {
    cache_write?: string;
    cached_input?: string;
    input?: string;
    long_cached?: string;
    long_from?: number;
    long_input?: string;
    long_output?: string;
    long_write?: string;
    output?: string;
  };

  type TextSource = {
    asset_id: string;
    asset_revision: number;
    candidate_version_id: string;
    failure?: string;
    id: string;
    published_version_id?: string;
    revision: number;
    status: string;
    title: string;
  };

  type TextUnitPrices = {
    cache_write?: string;
    cached_input?: string;
    input?: string;
    long_cached?: string;
    long_from?: number;
    long_input?: string;
    long_output?: string;
    long_write?: string;
    output?: string;
  };

  type TimelineClip = {
    asset_id?: string | null;
    asset_sha256?: string;
    crop?: TimelineCrop | null;
    duration_ms?: number;
    fade_in_ms?: number;
    fade_out_ms?: number;
    id?: string;
    kind?: string;
    node_id?: string | null;
    source_duration_ms?: number | null;
    source_start_ms?: number;
    start_ms?: number;
    text?: string;
    title?: string;
    track_id?: string;
    volume?: number;
  };

  type TimelineConfig = {
    aspect_ratio?: string;
    clips?: TimelineClip[];
    fps?: number;
    imported_assets?: string[];
    snapping?: boolean;
    subtitle_style?: SubtitleStyle;
    tracks?: TimelineTrack[];
    version?: number;
  };

  type TimelineCrop = {
    height?: number;
    width?: number;
    x?: number;
    y?: number;
  };

  type TimelineTrack = {
    id?: string;
    kind?: string;
    label?: string;
    locked?: boolean;
    muted?: boolean;
    visible?: boolean;
  };

  type TokenTierSpec = {
    cache_write_per_million?: string;
    cached_input_per_million?: string;
    input_per_million?: string;
    input_tokens_above?: number;
    output_per_million?: string;
  };

  type TransferControlRequest = {
    revision?: number;
  };

  type TransferInput = {
    expected_folder_revision?: number;
    expected_project_revision?: number;
    expected_source_revision?: number;
    expected_target_revision?: number;
    items?: LibraryItemRevision[];
    source?: LibraryScope;
    target?: LibraryScope;
    target_folder_id?: string | null;
  };

  type TransferItemResult = {
    failure_code?: string | null;
    index?: number;
    source_item_id?: string;
    status?: TransferItemStatus;
    target_asset_id?: string | null;
    target_item_id?: string;
  };

  type TransferItemStatus =
    | "queued"
    | "running"
    | "needs_reconciliation"
    | "succeeded"
    | "failed"
    | "cancelled";

  type TransferJob = {
    attempt?: number;
    cancellation_requested?: boolean;
    created_at?: string;
    current_actor_id?: string;
    current_org_id?: string;
    execution_unconfirmed?: boolean;
    id?: string;
    items?: TransferItemResult[];
    needs_reconciliation?: boolean;
    revision?: number;
    source?: LibraryScope;
    source_scope_id?: string;
    stage?: TransferStage;
    status?: TransferStatus;
    target?: LibraryScope;
    target_folder_id?: string | null;
    target_scope_id?: string;
    updated_at?: string;
  };

  type TransferPage = {
    current_actor_id?: string;
    current_org_id?: string;
    items?: TransferJob[];
    page?: number;
    page_size?: number;
  };

  type TransferStage =
    "frozen" | "copying" | "registering" | "cleanup" | "completed";

  type TransferStatus =
    | "queued"
    | "running"
    | "needs_reconciliation"
    | "cancel_requested"
    | "succeeded"
    | "partial_failed"
    | "failed"
    | "cancelled";

  type Turnaround = {
    asset_id?: string;
    asset_revision?: number;
    entry_id?: string;
    expected_revision?: number;
    look_id?: string;
    operation_id?: string;
    output_id?: string;
    version_id?: string;
  };

  type TurnaroundImage = {
    asset_id?: string;
    asset_revision?: number;
  };

  type TurnaroundResult = {
    character_title?: string;
    confirmed_version_id?: string;
    image?: TurnaroundImage;
    operation_id?: string;
    output_id?: string;
    status?: string;
    target?: TurnaroundTarget;
  };

  type TurnaroundTarget = {
    entry_id?: string;
    expected_revision?: number;
    look_id?: string;
    version_id?: string;
  };

  type unarchiveProjectParams = {
    /** 项目UUID */
    pid: string;
  };

  type UnassignedLine = {
    content?: string;
    line_key?: string;
    span_end?: number;
    span_start?: number;
  };

  type unbindBibleVoiceParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type updateAgentSessionParams = {
    /** 项目UUID */
    pid: string;
    /** 会话UUID */
    sid: string;
  };

  type updateAiGatewayChannelCredentialParams = {
    /** 渠道 ID */
    id: string;
    /** 凭据 ID */
    cred_id: string;
  };

  type updateAiGatewayChannelParams = {
    /** 渠道 ID */
    id: string;
  };

  type updateAiGatewayModelParams = {
    /** 逻辑模型 ID */
    id: string;
  };

  type updateBibleEntryParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
  };

  type updateBibleLookParams = {
    /** Project UUID */
    pid: string;
    /** Identity kind */
    kind: "character" | "location" | "prop";
    /** Identity UUID */
    id: string;
    /** Appearance UUID */
    look: string;
  };

  type UpdateEvalCaseInput = {
    active?: boolean;
    expectations?: Record<string, any>;
    input?: Record<string, any>;
    rubric?: Record<string, any>;
    tags?: string[];
    title?: string;
    version: number;
  };

  type updateEvalCaseParams = {
    /** ID */
    id: string;
  };

  type UpdateEvalDatasetInput = {
    active?: boolean;
    description?: string;
    name?: string;
    version: number;
  };

  type updateEvalDatasetParams = {
    /** ID */
    id: string;
  };

  type UpdateEvalSuiteInput = {
    active?: boolean;
    baselineRunId?: string | null;
    description?: string;
    graders?: CreateEvalSuiteInputGraders[];
    judgeConfig?: EvalJudgeLimits;
    name?: string;
    thresholds?: Record<string, any>;
    updatedAt: string;
  };

  type updateEvalSuiteParams = {
    /** ID */
    id: string;
  };

  type UpdateLogicalModelInput = {
    default_options?: Record<string, any>;
    description?: string;
    enabled?: boolean;
    name?: string;
    pricing_mode?: PricingMode;
    routes?: RoutePatchInput[];
    sale_multiplier?: string;
    sale_price?: PriceSpec;
    sale_tariff?: TariffSpec;
    sort_order?: number;
  };

  type updatePlatformTeamParams = {
    /** Team ID */
    id: string;
  };

  type updateProjectFolderParams = {
    /** 目录UUID */
    folder_id: string;
  };

  type updateProjectParams = {
    /** 项目UUID */
    pid: string;
  };

  type updateReferenceVoiceParams = {
    /** 项目UUID */
    pid: string;
    /** 音色UUID */
    vid: string;
  };

  type updateScriptSourceParams = {
    /** 项目UUID */
    pid: string;
    /** 稳定来源UUID */
    lineage: string;
  };

  type UpdateSessionRequest = {
    action: "pin" | "unpin" | "rename" | "delete";
    title?: string;
  };

  type updateStyleLibraryItemParams = {
    /** 风格ID */
    id: string;
  };

  type updateSubjectParams = {
    /** 主体UUID */
    id: string;
  };

  type updateTeamSettingsParams = {
    /** Team ID */
    id: string;
  };

  type uploadMediaAssetParams = {
    /** 项目UUID */
    pid: string;
  };

  type UploadResolution = {
    found?: boolean;
    media_kind?: string;
    source?: ReferenceSource;
  };

  type UploadResult = {
    asset?: AssetSummary;
    duplicate_of?: string;
  };

  type upsertAgentMemoryPreferenceParams = {
    /** 项目UUID */
    pid: string;
  };

  type UpsertHitlPolicyInput = {
    autoApproveToolNames: string[];
    expectedUpdatedAt?: string | null;
    forceInterruptToolNames: string[];
    interruptTimeoutSec: number;
    mode: "strict" | "balanced" | "autonomous";
    requirePlanReviewMinSteps: number;
    scopeId: string;
    scopeType: "global" | "project" | "session";
  };

  type UpsertMemoryPreferenceRequest = {
    create_only?: boolean;
    expected_id?: string;
    expected_updated_at?: string;
    pref_key?: string;
    pref_value?: string;
    scope?: string;
    source_run_id?: string;
  };

  type UpsertMemoryPreferenceResponse = {
    preference?: AgentMemoryPreference;
  };

  type Usage = {
    cache_write_tokens?: number;
    cached_input_tokens?: number;
    input_tokens?: number;
    metrics?: Record<string, any>;
    output_tokens?: number;
    reasoning_tokens?: number;
    /** provider_usage | missing | reconciliation | not_charged */
    source?: string;
    total_tokens?: number;
  };

  type UsageEvent = {
    actor?: string;
    at?: string;
    attempts?: number;
    elapsed?: number;
    endpoint?: string;
    id?: string;
    kind?: string;
    model?: string;
    project?: string;
    request?: string;
    scope?: string;
    screen?: string;
    spent?: string;
    state?: string;
    status?: number;
  };

  type UsageMetrics = {
    affected?: number;
    attempts?: number;
    cached_tokens?: number;
    calls?: number;
    client_errors?: number;
    cls?: number;
    cls_samples?: number;
    completed?: number;
    creators?: number;
    error_p95?: number;
    failed?: number;
    http_success?: number;
    images?: number;
    inp?: number;
    inp_samples?: number;
    input_tokens?: number;
    js_error_users?: number;
    js_errors?: number;
    key?: string;
    last?: string;
    lcp?: number;
    lcp_samples?: number;
    limited?: number;
    model_p50?: number;
    model_p95?: number;
    model_p99?: number;
    model_success?: number;
    name?: string;
    new_users?: number;
    output_tokens?: number;
    p50?: number;
    p95?: number;
    p99?: number;
    payers?: number;
    pending?: number;
    requests?: number;
    retries?: number;
    samples?: number;
    sent?: number;
    server_errors?: number;
    settlements?: number;
    spent?: string;
    success?: number;
    success_p95?: number;
    tasks?: number;
    timeouts?: number;
    ttft?: number;
    unknown?: number;
    unknown_actors?: number;
    users?: number;
    video_ms?: number;
    views?: number;
    visitors?: number;
  };

  type UserCommandReceipt = {
    action?: string;
    request_id?: string;
    target_id?: string;
  };

  type validateNotificationDisplayParams = {
    /** Announcement UUID */
    id: string;
    /** Published revision, decimal string */
    revision: string;
  };

  type validatePromptFragmentParams = {
    /** 目标项目 */
    pid: string;
  };

  type Variable = {
    label?: string;
    placeholder?: string;
  };

  type verifyEmailChangeParams = {
    /** Operation UUID */
    id: string;
  };

  type verifyRegistrationParams = {
    /** Operation UUID */
    id: string;
  };

  type Version = {
    actor_id?: string;
    character?: CharacterContent;
    content_sha256?: string;
    created_at?: string;
    entry_id?: string;
    id?: string;
    kind?: Kind;
    location?: LocationContent;
    number?: number;
    org_id?: string;
    origin?: VersionOrigin;
    previous_id?: string;
    project_id?: string;
    prop?: PropContent;
    result?: ResultSource;
  };

  type VersionHead = {
    candidate_split_set_id?: string;
    confirmed_split_set_id?: string;
    split_revision?: number;
    version_id?: string;
  };

  type VersionOrigin = "manual" | "ai";

  type VersionPage = {
    items?: VersionSummary[];
    next_version_no?: number;
  };

  type VersionSummary = {
    char_count?: number;
    content_hash?: string;
    created_at?: string;
    document_sha256?: string;
    id?: string;
    source_count?: number;
    source_manifest_sha256?: string;
    version_no?: number;
  };

  type VersionText = {
    content_hash?: string;
    script_version_id?: string;
    span_end?: number;
    span_start?: number;
    text?: string;
  };

  type VideoLinkRequest = {
    local_review_confirmed?: boolean;
    url?: string;
  };

  type Voice = {
    media?: Media;
    name?: string;
  };

  type VoiceChoice = {
    display_name?: string;
    model_key?: string;
    model_version?: number;
    voice_key?: string;
  };

  type VoiceContent = {
    catalog?: CatalogVoice;
    instructions?: string;
    kind?: VoiceKind;
    sample?: SampleVoice;
  };

  type VoiceCreate = {
    age?: string;
    asset_id?: string;
    consent?: boolean;
    gender?: string;
    language?: string;
    name?: string;
    request_id?: string;
    style?: string;
  };

  type VoiceFavoriteRequest = {
    favorite?: boolean;
  };

  type VoiceInput = {
    catalog?: BibleVoiceSelection;
    instructions?: string;
    kind?: VoiceKind;
    sample?: SampleInput;
  };

  type VoiceJob = {
    created_at?: string;
    current_actor_id?: string;
    current_scope_id?: string;
    draft_intent_id?: string;
    error_code?: string;
    id?: string;
    model_version_id?: string;
    name?: string;
    release_id?: string;
    result?: VoiceJobResult;
    revision?: number;
    /** queued/dispatching/ingesting/succeeded/failed/unknown */
    status?: string;
    text?: string;
    updated_at?: string;
    voice_key?: string;
  };

  type VoiceJobResult = {
    asset_id?: string;
    asset_revision?: number;
    file_name?: string;
    kind?: string;
    library_item_id?: string;
    library_source?: string;
    mime_type?: string;
    project_id?: string;
  };

  type VoiceKind = "catalog" | "sample";

  type VoiceModelOption = {
    default_voice_key?: string;
    display_name?: string;
    model_key?: string;
    model_version_id?: string;
    release_id?: string;
    voices?: VoiceOption[];
  };

  type VoiceOption = {
    key?: string;
    name?: string;
  };

  type VoiceOptions = {
    available?: boolean;
    current_actor_id?: string;
    current_scope_id?: string;
    models?: VoiceModelOption[];
    reason?: string;
  };

  type VoicePage = {
    items?: VoiceProfile[];
    next_cursor?: string;
  };

  type VoiceParams = {
    emotion?: string;
    language?: string;
    pitch?: number;
    speed?: number;
    volume?: number;
  };

  type VoiceProfile = {
    age?: string;
    asset_id?: string;
    asset_revision?: number;
    favorite?: boolean;
    gender?: string;
    id?: string;
    language?: string;
    name?: string;
    project_id?: string;
    revision?: number;
    style?: string;
    updated_at?: string;
  };

  type VoiceRecovery = {
    job?: VoiceJob;
    state?: string;
  };

  type VoiceRequest = {
    expected_revision?: number;
    voice?: VoiceInput;
  };

  type VoiceResponse = {
    next_cursor?: string;
    voices?: VoiceChoice[];
  };

  type VoiceUpdate = {
    delete?: boolean;
    favorite?: boolean;
    name?: string;
    revision?: number;
  };

  type WalletEntry = {
    capability?: string;
    created_at?: string;
    credits?: string;
    expires_at?: string;
    grant_order_id?: string;
    id?: string;
    kind?: string;
    model_key?: string;
    operation_id?: string;
    request_charge?: WalletRequestCharge;
    source?: string;
  };

  type WalletMember = {
    available: string;
    ceiling?: string;
    held: string;
    paused: boolean;
    spent: string;
  };

  type WalletRequestCharge = {
    charged: string;
    held: string;
    released: string;
    reserved: string;
    state: string;
  };

  type WalletView = {
    enabled?: boolean;
    entries?: WalletEntry[];
    general_credits?: string;
    held_credits?: string;
    history_available?: boolean;
    member?: WalletMember;
    next_cursor?: string;
    payer?: string;
    redeemed_today?: string;
    restricted_credits?: string;
    version?: number;
  };

  type withdrawAiCreditGrantParams = {
    /** 赠送单 ID */
    id: string;
  };

  type withdrawProductBriefParams = {
    /** 项目 UUID */
    pid: string;
    /** 商品版本 UUID */
    bid: string;
    /** 授权 UUID */
    placement: string;
  };

  type withdrawProjectKnowledgeSourceParams = {
    /** 项目 UUID */
    pid: string;
    /** 资料 UUID */
    id: string;
  };

  type withdrawRunInputParams = {
    /** 项目 UUID */
    pid: string;
    /** 会话 UUID */
    sid: string;
    /** 运行 UUID */
    rid: string;
  };

  type WorkflowControlResult = {
    accepted?: boolean;
    action?: string;
    event_id?: string;
    request_id?: string;
    target_id?: string;
    target_type?: string;
  };

  type WorkspaceListResponse = {
    items?: ProjectResponse[];
    next_cursor?: string | null;
    server_time?: string;
  };

  type WorkspaceView = {
    current_actor_id?: string;
    current_org_id?: string;
    state?: ProjectState;
  };
}
