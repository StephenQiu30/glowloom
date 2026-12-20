package http

// These wire types document the JSON returned by the Agent service.
// The Go proxy forwards the original body and does not transform these views.

// MemoryHealthOverviewRecentManifestSamples describes a recent context manifest and its token usage.
type MemoryHealthOverviewRecentManifestSamples struct {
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
	Input        map[string]any `json:"input" binding:"required"`
	Expectations map[string]any `json:"expectations" binding:"required"`
	Rubric       map[string]any `json:"rubric" binding:"required"`
	Active       bool           `json:"active" binding:"required"`
	Version      float64        `json:"version" binding:"required"`
	CreatedAt    string         `json:"createdAt" binding:"required"`
}

// EvalSuiteViewGraders assigns a weight to a grader in a suite.
type EvalSuiteViewGraders struct {
	Params map[string]any `json:"params,omitempty"`
	ID     string         `json:"id" binding:"required"`
	Weight float64        `json:"weight" binding:"required"`
}

// EvalSuiteView describes the dataset and scoring thresholds for a suite.
type EvalSuiteView struct {
	UpdatedAt     string                 `json:"updatedAt" binding:"required"`
	JudgeConfig   EvalJudgeLimits        `json:"judgeConfig" binding:"required"`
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
	CandidateScore float64 `json:"candidateScore,omitempty"`
	Delta          float64 `json:"delta,omitempty"`
	Status         string  `json:"status" binding:"required" enums:"improved,regressed,unchanged,new,changed,removed"`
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
	BaselineRunID  string                `json:"baselineRunId,omitempty"`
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
	Active      *bool  `json:"active,omitempty"`
	Slug        string `json:"slug" binding:"required"`
	Name        string `json:"name" binding:"required"`
	Description string `json:"description,omitempty"`
	Domain      string `json:"domain" binding:"required" enums:"routing,hitl,e2e"`
}

// ListEvalCasesResult contains the cases in the selected dataset.
type ListEvalCasesResult struct {
	Items []EvalCaseView `json:"items" binding:"required"`
}

// CreateEvalCaseInput supplies a case and its expected results.
type CreateEvalCaseInput struct {
	Active       *bool          `json:"active,omitempty"`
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
	Params map[string]any `json:"params,omitempty"`
	ID     string         `json:"id" binding:"required"`
	Weight float64        `json:"weight" binding:"required"`
}

// CreateEvalSuiteInput selects a dataset, graders and passing thresholds.
type CreateEvalSuiteInput struct {
	Active      *bool                         `json:"active,omitempty"`
	JudgeConfig *EvalJudgeLimits              `json:"judgeConfig,omitempty"`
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
	ExpectedUpdatedAt         *string  `json:"expectedUpdatedAt,omitempty" extensions:"x-nullable"`
	ScopeType                 string   `json:"scopeType" binding:"required" enums:"global,project,session"`
	ScopeID                   string   `json:"scopeId" binding:"required"`
	Mode                      string   `json:"mode" binding:"required" enums:"strict,balanced,autonomous"`
	RequirePlanReviewMinSteps float64  `json:"requirePlanReviewMinSteps" binding:"required"`
	AutoApproveToolNames      []string `json:"autoApproveToolNames" binding:"required"`
	ForceInterruptToolNames   []string `json:"forceInterruptToolNames" binding:"required"`
	InterruptTimeoutSec       float64  `json:"interruptTimeoutSec" binding:"required"`
}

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
// @Param projectId query string false "项目 ID"
// @Tags agent-governance
// @Produce json
// @Success 200 {object} HitlMetricsView
// @Router /api/platform/agent-governance/hitl/metrics [get]

// @Summary 查询人工介入记录
// @ID listHitlInterrupts
// @Param projectId query string false "项目 ID"
// @Param runId query string false "运行 ID"
// @Tags agent-governance
// @Produce json
// @Param status query string false "status"
// @Param kind query string false "kind"
// @Param limit query integer false "limit"
// @Success 200 {object} ListHitlInterruptsResult
// @Router /api/platform/agent-governance/hitl/interrupts [get]

// @Summary 查询当前生效的全局或项目策略
// @ID getEffectiveHitlPolicy
// @Tags agent-governance
// @Produce json
// @Param projectId query string false "项目 ID"
// @Success 200 {object} HitlPolicyView
// @Router /api/platform/agent-governance/hitl/effective-policy [get]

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

// CaptureEvalSampleInput identifies the target dataset. Only the original authority supplies context.
type CaptureEvalSampleInput struct {
	DatasetID string `json:"datasetId" binding:"required"`
}

// UpdateEvalDatasetInput patches mutable dataset metadata at the displayed revision.
type UpdateEvalDatasetInput struct {
	Version     int    `json:"version" binding:"required"`
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	Active      *bool  `json:"active,omitempty"`
}

// UpdateEvalCaseInput patches a reviewed case and guards against stale edits.
type UpdateEvalCaseInput struct {
	Version      int            `json:"version" binding:"required"`
	Title        string         `json:"title,omitempty"`
	Tags         []string       `json:"tags,omitempty"`
	Input        map[string]any `json:"input,omitempty"`
	Expectations map[string]any `json:"expectations,omitempty"`
	Rubric       map[string]any `json:"rubric,omitempty"`
	Active       *bool          `json:"active,omitempty"`
}

// EvalJudgeLimits configures maximum usage for an admitted evaluator.
type EvalJudgeLimits struct {
	ModelKey        string  `json:"modelKey,omitempty"`
	Temperature     float64 `json:"temperature" binding:"required"`
	MaxTokensBudget int     `json:"maxTokensBudget" binding:"required"`
	Concurrency     int     `json:"concurrency" binding:"required"`
}

// UpdateEvalSuiteInput retains the prior configuration on omitted fields.
type UpdateEvalSuiteInput struct {
	UpdatedAt     string                        `json:"updatedAt" binding:"required"`
	Name          string                        `json:"name,omitempty"`
	Description   string                        `json:"description,omitempty"`
	Graders       []CreateEvalSuiteInputGraders `json:"graders,omitempty"`
	Thresholds    map[string]float64            `json:"thresholds,omitempty"`
	JudgeConfig   *EvalJudgeLimits              `json:"judgeConfig,omitempty"`
	BaselineRunID *string                       `json:"baselineRunId,omitempty" extensions:"x-nullable"`
	Active        *bool                         `json:"active,omitempty"`
}

// DeleteEvalItemResult is false for referenced or missing definitions.
type DeleteEvalItemResult struct {
	Deleted bool `json:"deleted" binding:"required"`
}

// EvalRunCaseScore omits captured outputs, traces and free-text verdicts.
type EvalRunCaseScore struct {
	CaseID       string             `json:"caseId" binding:"required"`
	CaseVersion  int                `json:"caseVersion" binding:"required"`
	Passed       bool               `json:"passed" binding:"required"`
	OverallScore float64            `json:"overallScore" binding:"required"`
	LatencyMs    int                `json:"latencyMs" binding:"required"`
	TotalTokens  int                `json:"totalTokens" binding:"required"`
	Scores       map[string]float64 `json:"scores" binding:"required"`
}

// EvalRunDetail combines the immutable overall outcome and case scores.
type EvalRunDetail struct {
	Run     EvalRunView        `json:"run" binding:"required"`
	Results []EvalRunCaseScore `json:"results" binding:"required"`
}

// @Summary 更新评测数据集
// @ID updateEvalDataset
// @Tags agent-governance
// @Produce json
// @Param id path string true "ID"
// @Accept json
// @Param input body UpdateEvalDatasetInput true "请求参数"
// @Success 200 {object} EvalDatasetView
// @Router /api/platform/agent-governance/evals/datasets/{id} [patch]

// @Summary 删除未引用评测数据集
// @ID deleteEvalDataset
// @Tags agent-governance
// @Produce json
// @Param id path string true "ID"
// @Success 200 {object} DeleteEvalItemResult
// @Router /api/platform/agent-governance/evals/datasets/{id} [delete]

// @Summary 更新评测用例
// @ID updateEvalCase
// @Tags agent-governance
// @Produce json
// @Param id path string true "ID"
// @Accept json
// @Param input body UpdateEvalCaseInput true "请求参数"
// @Success 200 {object} EvalCaseView
// @Router /api/platform/agent-governance/evals/cases/{id} [patch]

// @Summary 删除未引用评测用例
// @ID deleteEvalCase
// @Tags agent-governance
// @Produce json
// @Param id path string true "ID"
// @Success 200 {object} DeleteEvalItemResult
// @Router /api/platform/agent-governance/evals/cases/{id} [delete]

// @Summary 更新评测套件
// @ID updateEvalSuite
// @Tags agent-governance
// @Produce json
// @Param id path string true "ID"
// @Accept json
// @Param input body UpdateEvalSuiteInput true "请求参数"
// @Success 200 {object} EvalSuiteView
// @Router /api/platform/agent-governance/evals/suites/{id} [patch]

// @Summary 删除未引用评测套件
// @ID deleteEvalSuite
// @Tags agent-governance
// @Produce json
// @Param id path string true "ID"
// @Success 200 {object} DeleteEvalItemResult
// @Router /api/platform/agent-governance/evals/suites/{id} [delete]

// @Summary 从失败或取消的运行采集脱敏样本
// @ID captureEvalRun
// @Tags agent-governance
// @Produce json
// @Param runId path string true "原运行 ID"
// @Param projectId query string true "项目 ID"
// @Accept json
// @Param input body CaptureEvalSampleInput true "请求参数"
// @Success 200 {object} EvalCaseView
// @Router /api/platform/agent-governance/evals/capture-run/{runId} [post]

// @Summary 查询评测记录与用例得分
// @ID getEvalRun
// @Tags agent-governance
// @Produce json
// @Param id path string true "评测 ID"
// @Success 200 {object} EvalRunDetail
// @Router /api/platform/agent-governance/evals/runs/{id} [get]
