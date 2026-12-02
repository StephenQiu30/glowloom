package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
)

type scriptExcerptPin struct {
	VersionID uuid.UUID `json:"version_id"`
	LineageID uuid.UUID `json:"lineage_id"`
	SourceID  uuid.UUID `json:"source_id"`
	Start     int       `json:"start"`
	End       int       `json:"end"`
}

func (b *Boundary) scriptExcerpt(ctx context.Context, scope domain.Scope, pin scriptExcerptPin) (string, error) {
	if pin.VersionID == uuid.Nil || pin.LineageID == uuid.Nil || pin.SourceID == uuid.Nil || pin.Start < 0 || pin.End <= pin.Start || pin.End-pin.Start > 8000 {
		return "", domain.ErrInvalid
	}
	if b.sourceOwner == nil {
		return "", domain.ErrUnavailable
	}
	detail, err := b.sourceOwner.Source(ctx, scriptwire.Actor(app.Principal(scope)), scope.ProjectID, pin.LineageID, &pin.VersionID)
	if err != nil {
		return "", businessError(err)
	}
	chars := []rune(detail.PlainText)
	if detail.ID != pin.SourceID || pin.End > len(chars) {
		return "", domain.ErrConflict
	}
	excerpt := string(chars[pin.Start:pin.End])
	if strings.TrimSpace(excerpt) == "" {
		return "", domain.ErrInvalid
	}
	return excerpt, nil
}

func (b *Boundary) excerptTool() toolBinding {
	return tool("script_excerpt_read", "按项目当前权限读取冻结的剧本版本、来源及字符区间", "read", commandSchema(scriptExcerptPin{}), nil)
}

func (b *Boundary) readScriptExcerpt(ctx context.Context, in domain.CallInput) (domain.CallReceipt, error) {
	if in.Call.InputHash != domain.Hash(in.Input) {
		return domain.CallReceipt{}, domain.ErrInvalid
	}
	var pin scriptExcerptPin
	if err := decode(in.Input, &pin); err != nil {
		return domain.CallReceipt{}, err
	}
	grant, err := b.Store.ValidateGrant(ctx, in.Grant)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	// Private object I/O must finish before opening the fenced receipt transaction.
	text, err := b.scriptExcerpt(ctx, grant.Scope, pin)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	raw, err := json.Marshal(map[string]any{"source": pin, "text": text})
	if err != nil {
		return domain.CallReceipt{}, err
	}
	return b.Store.ExecuteAtomicTool(ctx, "script_excerpt_read", in, func(_ *gorm.DB, _ domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, nil
	})
}
