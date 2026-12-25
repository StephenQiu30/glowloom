package agent

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
	evidencepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence/adapter/postgres"
)

func evidenceTools() []toolBinding {
	searchKinds, _ := json.Marshal(evidence.SearchableKinds())
	readKinds, _ := json.Marshal(evidence.ReadableKinds())
	return []toolBinding{
		tool(productReadTool, "仅读取作者本轮选定且在本项目获准的商品版本、品牌色、包装和已核准卖点。无须参数。", "read", `{"type":"object","properties":{},"additionalProperties":false}`, nil),
		tool(evidence.SearchTool, "在当前项目的可读资料中按稳定 ID、名称、别名或原词查找证据。用已核实的 shot_id 单独读取该镜已确认的局部约定。已知已采用的集 ID 时，可用 episode_id 限定该集的原文、场景和剧本行。逐页通读时将 query 和 episode_id 均设为该集 ID，kinds 仅选 episode_passage；有 next_after_part 时将它作为下一次的 after_part。跨集出场只传 occurrences，查询人物关系和状态变化时设 timeline=true，previous 是前次记录，automatic=true 只作待核对线索，禁止计入确认结果。按 subject_id 或 episode_id 查询，按 next_cursor 续读。通过 through_episode 和 through_scene 限定剧情截止处。声音、提及、否定和闪回分别核对，coverage.complete 为假时只报告已确认的记录。带回来源 ID、版本及定位。遇到歧义让用户选择。", "read",
			`{"type":"object","properties":{"occurrences":`+occurrenceSchema+`,"query":{"type":"string","maxLength":160},"episode_id":{"type":"string","format":"uuid"},"after_part":{"type":"integer","minimum":0,"maximum":10000},"shot_id":{"type":"string","format":"uuid"},"kinds":{"type":"array","items":{"type":"string","enum":`+string(searchKinds)+`}},"limit":{"type":"integer","minimum":1,"maximum":12}},"oneOf":[{"required":["query"]},{"required":["shot_id"]},{"required":["occurrences"]}],"additionalProperties":false}`,
			func(ctx context.Context, tx *gorm.DB, s domain.Scope, _ uuid.UUID, raw json.RawMessage) (any, error) {
				var q evidenceLookup
				if err := decode(raw, &q); err != nil {
					return nil, err
				}
				if err := authorizeEvidence(ctx, tx, s); err != nil {
					return nil, err
				}
				if q.Occurrences != nil {
					return searchOccurrences(ctx, tx, s, q)
				}
				return lexicalEvidence(ctx, tx, s, q.Query)
			}),
		tool(evidence.ReadTool, "按 kind、id 和 part 打开项目证据。引用之前搜索结果时提供其 version。只会返回当前可读的同版内容。", "read",
			`{"type":"object","properties":{"kind":{"type":"string","enum":`+string(readKinds)+`},"id":{"type":"string","format":"uuid"},"part":{"type":"integer","minimum":1,"maximum":10000},"version":{"type":"string","pattern":"^[a-f0-9]{64}$"}},"required":["kind","id"],"additionalProperties":false}`,
			func(ctx context.Context, tx *gorm.DB, s domain.Scope, _ uuid.UUID, raw json.RawMessage) (any, error) {
				var input evidence.Reference
				if err := decode(raw, &input); err != nil {
					return nil, err
				}
				if err := authorizeEvidence(ctx, tx, s); err != nil {
					return nil, err
				}
				result, err := evidencepg.Read(tx, s.ProjectID, input)
				if errors.Is(err, evidence.ErrInvalid) {
					return nil, domain.ErrInvalid
				}
				return result, err
			}),
	}
}

func authorizeEvidence(ctx context.Context, tx *gorm.DB, scope domain.Scope) error {
	project, err := scopewire.ProvideWorkerProjectContentAccess(tx).Authorize(ctx, app.Principal(scope), scope.ProjectID, false)
	if err != nil {
		return err
	}
	if project.OwnerScopeID != scope.ScopeID {
		return domain.ErrNotFound
	}
	return nil
}

func lexicalEvidence(ctx context.Context, tx *gorm.DB, s domain.Scope, q evidence.Query) (evidence.Result, error) {
	result, err := evidencepg.SearchWithScriptIndex(ctx, tx, s.ActorID, s.OrgID, s.ProjectID, q)
	if errors.Is(err, evidence.ErrInvalid) {
		return evidence.Result{}, domain.ErrInvalid
	}
	return result, err
}
