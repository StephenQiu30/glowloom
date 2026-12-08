package http

// These wire types document the JSON returned by the Agent service.
// The Go proxy forwards the original body and does not transform these views.

// KnowledgeProjectSummary summarizes knowledge ingestion audits for a project.
type KnowledgeProjectSummary struct {
	ProjectID            string  `json:"projectId" binding:"required"`
	OrgID                string  `json:"orgId" binding:"required"`
	TotalAudits          float64 `json:"totalAudits" binding:"required"`
	DistinctSources      float64 `json:"distinctSources" binding:"required"`
	PassedCount          float64 `json:"passedCount" binding:"required"`
	WarnedCount          float64 `json:"warnedCount" binding:"required"`
	RejectedCount        float64 `json:"rejectedCount" binding:"required"`
	FailedCount          float64 `json:"failedCount" binding:"required"`
	TotalChunks          float64 `json:"totalChunks" binding:"required"`
	AvgOrphanRatio       float64 `json:"avgOrphanRatio" binding:"required"`
	AvgDuplicateRatio    float64 `json:"avgDuplicateRatio" binding:"required"`
	AvgHeadingCoverage   float64 `json:"avgHeadingCoverage" binding:"required"`
	AvgReusedVectorRatio float64 `json:"avgReusedVectorRatio" binding:"required"`
	LatestGeneration     string  `json:"latestGeneration,omitempty"`
	LatestIndexMode      string  `json:"latestIndexMode" binding:"required" enums:"lexical,semantic"`
	LastAuditedAt        string  `json:"lastAuditedAt" binding:"required"`
}

// KnowledgeAuditWarning identifies a quality warning and the affected chunks.
type KnowledgeAuditWarning struct {
	Code         string    `json:"code" binding:"required"`
	Message      string    `json:"message" binding:"required"`
	ChunkIndices []float64 `json:"chunkIndices,omitempty"`
}

// KnowledgeSampleChunk shows an excerpt and its quality signals.
type KnowledgeSampleChunk struct {
	Part             float64  `json:"part" binding:"required"`
	StartOffset      float64  `json:"startOffset" binding:"required"`
	EndOffset        float64  `json:"endOffset" binding:"required"`
	HeadingPath      []string `json:"headingPath" binding:"required"`
	ContextualHeader string   `json:"contextualHeader" binding:"required"`
	Preview          string   `json:"preview" binding:"required"`
	IsDuplicate      bool     `json:"isDuplicate" binding:"required"`
	IsOrphan         bool     `json:"isOrphan" binding:"required"`
}

// KnowledgeIngestionAudit reports the results of one ingestion quality check.
type KnowledgeIngestionAudit struct {
	ID                  string                  `json:"id" binding:"required"`
	OrgID               string                  `json:"orgId" binding:"required"`
	ProjectID           string                  `json:"projectId" binding:"required"`
	SourceID            string                  `json:"sourceId" binding:"required"`
	SourceKind          string                  `json:"sourceKind" binding:"required" enums:"script,text_document,canvas_note"`
	SourceTitle         string                  `json:"sourceTitle" binding:"required"`
	SourceVersion       string                  `json:"sourceVersion" binding:"required"`
	Generation          string                  `json:"generation,omitempty"`
	IndexMode           string                  `json:"indexMode" binding:"required" enums:"lexical,semantic"`
	Status              string                  `json:"status" binding:"required" enums:"passed,warned,rejected,failed"`
	FailureCode         string                  `json:"failureCode,omitempty"`
	ParserVersion       string                  `json:"parserVersion" binding:"required"`
	ChunkCount          float64                 `json:"chunkCount" binding:"required"`
	TotalChars          float64                 `json:"totalChars" binding:"required"`
	CharLenP50          float64                 `json:"charLenP50" binding:"required"`
	CharLenP95          float64                 `json:"charLenP95" binding:"required"`
	OrphanChunkCount    float64                 `json:"orphanChunkCount" binding:"required"`
	OrphanChunkRatio    float64                 `json:"orphanChunkRatio" binding:"required"`
	DuplicateChunkCount float64                 `json:"duplicateChunkCount" binding:"required"`
	DuplicateRatio      float64                 `json:"duplicateRatio" binding:"required"`
	HeadingCoverage     float64                 `json:"headingCoverage" binding:"required"`
	EntityCount         float64                 `json:"entityCount" binding:"required"`
	ReusedVectorCount   float64                 `json:"reusedVectorCount" binding:"required"`
	ReusedVectorRatio   float64                 `json:"reusedVectorRatio" binding:"required"`
	DurationMs          float64                 `json:"durationMs" binding:"required"`
	Warnings            []KnowledgeAuditWarning `json:"warnings" binding:"required"`
	SampleChunks        []KnowledgeSampleChunk  `json:"sampleChunks" binding:"required"`
	CreatedAt           string                  `json:"createdAt" binding:"required"`
}

// MemoryHealthOverviewRecentManifestSamples describes a recent context manifest and its token usage.
type MemoryHealthOverviewRecentManifestSamples struct {
	RunID                 string  `json:"runId" binding:"required"`
	SessionID             string  `json:"sessionId" binding:"required"`
	ModelKey              string  `json:"modelKey" binding:"required"`
	ReasoningEffort       string  `json:"reasoningEffort" binding:"required"`
	EstimatedInputTokens  float64 `json:"estimatedInputTokens" binding:"required"`
	CompactionRecommended bool    `json:"compactionRecommended" binding:"required"`
	EvidenceCitations     float64 `json:"evidenceCitations" binding:"required"`
	CreatedAt             string  `json:"createdAt" binding:"required"`
}

// MemoryHealthOverview reports the health of stored memories and context manifests.
type MemoryHealthOverview struct {
	ActiveSummaries            float64                                     `json:"activeSummaries" binding:"required"`
	InvalidatedSummaries       float64                                     `json:"invalidatedSummaries" binding:"required"`
	ActivePreferences          float64                                     `json:"activePreferences" binding:"required"`
	ProjectScopedPreferences   float64                                     `json:"projectScopedPreferences" binding:"required"`
	ActorScopedPreferences     float64                                     `json:"actorScopedPreferences" binding:"required"`
	RecentManifests            float64                                     `json:"recentManifests" binding:"required"`
	CompactionRecommendedCount float64                                     `json:"compactionRecommendedCount" binding:"required"`
	RecentManifestSamples      []MemoryHealthOverviewRecentManifestSamples `json:"recentManifestSamples" binding:"required"`
}

// RegisteredGraderInfo identifies a grader that a suite can use.
type RegisteredGraderInfo struct {
	ID          string `json:"id" binding:"required"`
	Description string `json:"description" binding:"required"`
}

// EvalDatasetView describes a versioned collection of evaluation cases.
type EvalDatasetView struct {
	ID          string  `json:"id" binding:"required"`
	Slug        string  `json:"slug" binding:"required"`
	Name        string  `json:"name" binding:"required"`
	Description string  `json:"description" binding:"required"`
	Domain      string  `json:"domain" binding:"required" enums:"ingestion,routing,retrieval,hitl,e2e"`
	Active      bool    `json:"active" binding:"required"`
	Version     float64 `json:"version" binding:"required"`
	CaseCount   float64 `json:"caseCount,omitempty"`
	CreatedAt   string  `json:"createdAt" binding:"required"`
	UpdatedAt   string  `json:"updatedAt" binding:"required"`
}

// EvalCaseView holds the input and grading criteria for one case.
type EvalCaseView struct {
	ID           string         `json:"id" binding:"required"`
	DatasetID    string         `json:"datasetId" binding:"required"`
	Title        string         `json:"title" binding:"required"`
	Tags         []string       `json:"tags" binding:"required"`
	SourceType   string         `json:"sourceType" binding:"required" enums:"manual,captured_from_run"`
	SourceRunID  string         `json:"sourceRunId,omitempty"`
	Input        map[string]any `json:"input" binding:"required"`
	Expectations map[string]any `json:"expectations" binding:"required"`
	Rubric       map[string]any `json:"rubric" binding:"required"`
	Active       bool           `json:"active" binding:"required"`
	Version      float64        `json:"version" binding:"required"`
	CreatedAt    string         `json:"createdAt" binding:"required"`
}

// EvalSuiteViewGraders assigns a weight to a grader in a suite.
type EvalSuiteViewGraders struct {
	ID     string  `json:"id" binding:"required"`
	Weight float64 `json:"weight" binding:"required"`
}

// EvalSuiteView describes the dataset and scoring thresholds for a suite.
type EvalSuiteView struct {
	ID            string                 `json:"id" binding:"required"`
	Slug          string                 `json:"slug" binding:"required"`
	Name          string                 `json:"name" binding:"required"`
	Description   string                 `json:"description" binding:"required"`
	DatasetID     string                 `json:"datasetId" binding:"required"`
	Graders       []EvalSuiteViewGraders `json:"graders" binding:"required"`
	Thresholds    map[string]float64     `json:"thresholds" binding:"required"`
	BaselineRunID string                 `json:"baselineRunId,omitempty"`
	Active        bool                   `json:"active" binding:"required"`
	CreatedAt     string                 `json:"createdAt" binding:"required"`
}

// EvalRunViewGateResultChecks compares one measured metric with its threshold.
type EvalRunViewGateResultChecks struct {
	Metric    string  `json:"metric" binding:"required"`
	Actual    float64 `json:"actual" binding:"required"`
	Threshold float64 `json:"threshold" binding:"required"`
	Operator  string  `json:"operator" binding:"required" enums:">=,<="`
	Passed    bool    `json:"passed" binding:"required"`
}

// EvalRunViewGateResultDiff compares a case score with its baseline.
type EvalRunViewGateResultDiff struct {
	CaseID         string  `json:"caseId" binding:"required"`
	BaselineScore  float64 `json:"baselineScore,omitempty"`
	CandidateScore float64 `json:"candidateScore" binding:"required"`
	Delta          float64 `json:"delta" binding:"required"`
	Status         string  `json:"status" binding:"required" enums:"improved,regressed,unchanged,new"`
}

// EvalRunViewGateResult reports the threshold checks and changes from the baseline.
type EvalRunViewGateResult struct {
	Passed      bool                          `json:"passed" binding:"required"`
	Checks      []EvalRunViewGateResultChecks `json:"checks" binding:"required"`
	Diff        []EvalRunViewGateResultDiff   `json:"diff,omitempty"`
	AbortReason string                        `json:"abortReason,omitempty"`
}

// EvalRunView describes the state and results of a suite run.
type EvalRunView struct {
	ID             string                `json:"id" binding:"required"`
	SuiteID        string                `json:"suiteId" binding:"required"`
	TriggerSource  string                `json:"triggerSource" binding:"required" enums:"admin_manual,ci_api,scheduled"`
	Status         string                `json:"status" binding:"required" enums:"queued,running,passed,failed,error"`
	SummaryMetrics map[string]float64    `json:"summaryMetrics" binding:"required"`
	GateResult     EvalRunViewGateResult `json:"gateResult" binding:"required"`
	CreatedAt      string                `json:"createdAt" binding:"required"`
	FinishedAt     string                `json:"finishedAt,omitempty"`
}

// HitlMetricsView summarizes intervention counts, outcomes and wait times.
type HitlMetricsView struct {
	Total              float64            `json:"total" binding:"required"`
	Pending            float64            `json:"pending" binding:"required"`
	Resolved           float64            `json:"resolved" binding:"required"`
	Expired            float64            `json:"expired" binding:"required"`
	Cancelled          float64            `json:"cancelled" binding:"required"`
	ByKind             map[string]float64 `json:"byKind" binding:"required"`
	ByResolutionAction map[string]float64 `json:"byResolutionAction" binding:"required"`
	ApprovalRate       float64            `json:"approvalRate" binding:"required"`
	EditRate           float64            `json:"editRate" binding:"required"`
	FeedbackRate       float64            `json:"feedbackRate" binding:"required"`
	AvgWaitMs          float64            `json:"avgWaitMs" binding:"required"`
}

// HitlInterruptView describes a pending or resolved intervention.
type HitlInterruptView struct {
	ID               string   `json:"id" binding:"required"`
	RunID            string   `json:"runId" binding:"required"`
	SessionID        string   `json:"sessionId" binding:"required"`
	ProjectID        string   `json:"projectId" binding:"required"`
	Kind             string   `json:"kind" binding:"required" enums:"clarification,plan_review,action_approval,checkpoint_handoff"`
	Status           string   `json:"status" binding:"required" enums:"pending,resolved,expired,cancelled"`
	Title            string   `json:"title" binding:"required"`
	Summary          string   `json:"summary" binding:"required"`
	AllowedActions   []string `json:"allowedActions" binding:"required"`
	ResolutionAction string   `json:"resolutionAction,omitempty"`
	ExpiresAt        string   `json:"expiresAt" binding:"required"`
	CreatedAt        string   `json:"createdAt" binding:"required"`
}

// HitlPolicyView describes the intervention settings for one scope.
type HitlPolicyView struct {
	ID                        string   `json:"id" binding:"required"`
	ScopeType                 string   `json:"scopeType" binding:"required" enums:"global,project,session"`
	ScopeID                   string   `json:"scopeId" binding:"required"`
	Mode                      string   `json:"mode" binding:"required" enums:"strict,balanced,autonomous"`
	RequirePlanReviewMinSteps float64  `json:"requirePlanReviewMinSteps" binding:"required"`
	AutoApproveToolNames      []string `json:"autoApproveToolNames" binding:"required"`
	ForceInterruptToolNames   []string `json:"forceInterruptToolNames" binding:"required"`
	InterruptTimeoutSec       float64  `json:"interruptTimeoutSec" binding:"required"`
	UpdatedAt                 string   `json:"updatedAt" binding:"required"`
}

// ListKnowledgeProjectsResult contains project-level knowledge audit summaries.
type ListKnowledgeProjectsResult struct {
	Items []KnowledgeProjectSummary `json:"items" binding:"required"`
}

// ListKnowledgeAuditsResult contains matching ingestion audits.
type ListKnowledgeAuditsResult struct {
	Items []KnowledgeIngestionAudit `json:"items" binding:"required"`
}

// PreviewKnowledgeAuditInput accepts text and source metadata for a quality preview.
type PreviewKnowledgeAuditInput struct {
	SourceTitle string `json:"sourceTitle" binding:"required"`
	SourceKind  string `json:"sourceKind,omitempty" enums:"script,text_document,canvas_note"`
	Text        string `json:"text" binding:"required"`
	Persist     bool   `json:"persist,omitempty"`
}

// PreviewKnowledgeAuditResultReport contains the preview quality signals and excerpts.
type PreviewKnowledgeAuditResultReport struct {
	Status            string                  `json:"status" binding:"required"`
	DetectedStructure string                  `json:"detectedStructure" binding:"required"`
	ChunkCount        float64                 `json:"chunkCount" binding:"required"`
	CharLenP50        float64                 `json:"charLenP50" binding:"required"`
	CharLenP95        float64                 `json:"charLenP95" binding:"required"`
	OrphanChunkRatio  float64                 `json:"orphanChunkRatio" binding:"required"`
	DuplicateRatio    float64                 `json:"duplicateRatio" binding:"required"`
	HeadingCoverage   float64                 `json:"headingCoverage" binding:"required"`
	EntityCount       float64                 `json:"entityCount" binding:"required"`
	FailureCode       string                  `json:"failureCode,omitempty"`
	Warnings          []KnowledgeAuditWarning `json:"warnings" binding:"required"`
	SampleChunks      []KnowledgeSampleChunk  `json:"sampleChunks" binding:"required"`
}

// PreviewKnowledgeAuditResult wraps the requested quality preview.
type PreviewKnowledgeAuditResult struct {
	Report PreviewKnowledgeAuditResultReport `json:"report" binding:"required"`
}

// ListRegisteredGradersResult contains the available suite graders.
type ListRegisteredGradersResult struct {
	Items []RegisteredGraderInfo `json:"items" binding:"required"`
}

// ListEvalDatasetsResult contains the evaluation datasets visible to the operator.
type ListEvalDatasetsResult struct {
	Items []EvalDatasetView `json:"items" binding:"required"`
}

// CreateEvalDatasetInput names and classifies a new evaluation dataset.
type CreateEvalDatasetInput struct {
	Slug        string `json:"slug" binding:"required"`
	Name        string `json:"name" binding:"required"`
	Description string `json:"description,omitempty"`
	Domain      string `json:"domain" binding:"required" enums:"ingestion,routing,retrieval,hitl,e2e"`
}

// ListEvalCasesResult contains the cases in the selected dataset.
type ListEvalCasesResult struct {
	Items []EvalCaseView `json:"items" binding:"required"`
}

// CreateEvalCaseInput supplies a case and its expected results.
type CreateEvalCaseInput struct {
	DatasetID    string         `json:"datasetId" binding:"required"`
	Title        string         `json:"title" binding:"required"`
	Tags         []string       `json:"tags,omitempty"`
	Input        map[string]any `json:"input" binding:"required"`
	Expectations map[string]any `json:"expectations" binding:"required"`
	Rubric       map[string]any `json:"rubric,omitempty"`
}

// ListEvalSuitesResult contains the available evaluation suites.
type ListEvalSuitesResult struct {
	Items []EvalSuiteView `json:"items" binding:"required"`
}

// CreateEvalSuiteInputGraders selects a grader and its contribution to the score.
type CreateEvalSuiteInputGraders struct {
	ID     string  `json:"id" binding:"required"`
	Weight float64 `json:"weight" binding:"required"`
}

// CreateEvalSuiteInput selects a dataset, graders and passing thresholds.
type CreateEvalSuiteInput struct {
	Slug        string                        `json:"slug" binding:"required"`
	Name        string                        `json:"name" binding:"required"`
	Description string                        `json:"description,omitempty"`
	DatasetID   string                        `json:"datasetId" binding:"required"`
	Graders     []CreateEvalSuiteInputGraders `json:"graders" binding:"required"`
	Thresholds  map[string]float64            `json:"thresholds" binding:"required"`
}

// RunEvalSuiteInput records that an administrator requested a suite run.
type RunEvalSuiteInput struct {
	TriggerSource string `json:"triggerSource" binding:"required" enums:"admin_manual"`
}

// ListEvalRunsResult contains matching evaluation runs.
type ListEvalRunsResult struct {
	Items []EvalRunView `json:"items" binding:"required"`
}

// ListHitlInterruptsResult contains matching interventions.
type ListHitlInterruptsResult struct {
	Items []HitlInterruptView `json:"items" binding:"required"`
}

// ListHitlPoliciesResult contains the effective policy records.
type ListHitlPoliciesResult struct {
	Items []HitlPolicyView `json:"items" binding:"required"`
}

// UpsertHitlPolicyInput supplies intervention settings for one scope.
type UpsertHitlPolicyInput struct {
	ScopeType                 string   `json:"scopeType" binding:"required" enums:"global,project,session"`
	ScopeID                   string   `json:"scopeId" binding:"required"`
	Mode                      string   `json:"mode" binding:"required" enums:"strict,balanced,autonomous"`
	RequirePlanReviewMinSteps float64  `json:"requirePlanReviewMinSteps" binding:"required"`
	AutoApproveToolNames      []string `json:"autoApproveToolNames" binding:"required"`
	ForceInterruptToolNames   []string `json:"forceInterruptToolNames" binding:"required"`
	InterruptTimeoutSec       float64  `json:"interruptTimeoutSec" binding:"required"`
}

// @Summary 查询知识库项目
// @ID listKnowledgeProjects
// @Tags agent-governance
// @Produce json
// @Success 200 {object} ListKnowledgeProjectsResult
// @Router /api/platform/agent-governance/knowledge/projects [get]

// @Summary 查询知识入库审计
// @ID listKnowledgeAudits
// @Tags agent-governance
// @Produce json
// @Param projectId query string false "projectId"
// @Param status query string false "status"
// @Param limit query integer false "limit"
// @Success 200 {object} ListKnowledgeAuditsResult
// @Router /api/platform/agent-governance/knowledge/audits [get]

// @Summary 预览知识入库质检
// @ID previewKnowledgeAudit
// @Tags agent-governance
// @Produce json
// @Accept json
// @Param input body PreviewKnowledgeAuditInput true "请求参数"
// @Success 200 {object} PreviewKnowledgeAuditResult
// @Router /api/platform/agent-governance/knowledge/audit-preview [post]

// @Summary 读取记忆概况
// @ID getMemoryHealthOverview
// @Tags agent-governance
// @Produce json
// @Param projectId query string false "projectId"
// @Success 200 {object} MemoryHealthOverview
// @Router /api/platform/agent-governance/memory/overview [get]

// @Summary 读取评估评分器
// @ID listRegisteredGraders
// @Tags agent-governance
// @Produce json
// @Success 200 {object} ListRegisteredGradersResult
// @Router /api/platform/agent-governance/evals/graders [get]

// @Summary 查询评估数据集
// @ID listEvalDatasets
// @Tags agent-governance
// @Produce json
// @Success 200 {object} ListEvalDatasetsResult
// @Router /api/platform/agent-governance/evals/datasets [get]

// @Summary 创建评估数据集
// @ID createEvalDataset
// @Tags agent-governance
// @Produce json
// @Accept json
// @Param input body CreateEvalDatasetInput true "请求参数"
// @Success 200 {object} EvalDatasetView
// @Router /api/platform/agent-governance/evals/datasets [post]

// @Summary 查询评估用例
// @ID listEvalCases
// @Tags agent-governance
// @Produce json
// @Param datasetId path string true "datasetId"
// @Success 200 {object} ListEvalCasesResult
// @Router /api/platform/agent-governance/evals/datasets/{datasetId}/cases [get]

// @Summary 创建评估用例
// @ID createEvalCase
// @Tags agent-governance
// @Produce json
// @Accept json
// @Param input body CreateEvalCaseInput true "请求参数"
// @Success 200 {object} EvalCaseView
// @Router /api/platform/agent-governance/evals/cases [post]

// @Summary 查询评估套件
// @ID listEvalSuites
// @Tags agent-governance
// @Produce json
// @Success 200 {object} ListEvalSuitesResult
// @Router /api/platform/agent-governance/evals/suites [get]

// @Summary 创建评估套件
// @ID createEvalSuite
// @Tags agent-governance
// @Produce json
// @Accept json
// @Param input body CreateEvalSuiteInput true "请求参数"
// @Success 200 {object} EvalSuiteView
// @Router /api/platform/agent-governance/evals/suites [post]

// @Summary 运行评估套件
// @ID runEvalSuite
// @Tags agent-governance
// @Produce json
// @Accept json
// @Param idOrSlug path string true "idOrSlug"
// @Param input body RunEvalSuiteInput true "触发来源"
// @Success 200 {object} EvalRunView
// @Router /api/platform/agent-governance/evals/suites/{idOrSlug}/run [post]

// @Summary 查询评估运行
// @ID listEvalRuns
// @Tags agent-governance
// @Produce json
// @Param suiteId query string false "suiteId"
// @Param limit query integer false "limit"
// @Success 200 {object} ListEvalRunsResult
// @Router /api/platform/agent-governance/evals/runs [get]

// @Summary 读取人工介入指标
// @ID getHitlMetrics
// @Tags agent-governance
// @Produce json
// @Success 200 {object} HitlMetricsView
// @Router /api/platform/agent-governance/hitl/metrics [get]

// @Summary 查询人工介入记录
// @ID listHitlInterrupts
// @Tags agent-governance
// @Produce json
// @Param status query string false "status"
// @Param kind query string false "kind"
// @Param limit query integer false "limit"
// @Success 200 {object} ListHitlInterruptsResult
// @Router /api/platform/agent-governance/hitl/interrupts [get]

// @Summary 查询人工介入策略
// @ID listHitlPolicies
// @Tags agent-governance
// @Produce json
// @Success 200 {object} ListHitlPoliciesResult
// @Router /api/platform/agent-governance/hitl/policies [get]

// @Summary 保存人工介入策略
// @ID upsertHitlPolicy
// @Tags agent-governance
// @Produce json
// @Accept json
// @Param input body UpsertHitlPolicyInput true "请求参数"
// @Success 200 {object} HitlPolicyView
// @Router /api/platform/agent-governance/hitl/policies [put]
