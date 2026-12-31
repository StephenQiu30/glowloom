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
	script "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

type scriptExcerptPin = app.EpisodeSource

func (b *Boundary) scriptExcerpt(ctx context.Context, scope domain.Scope, pin scriptExcerptPin) (string, error) {
	_, excerpt, err := b.scriptSelection(ctx, scope, pin)
	return excerpt, err
}

// Keep the complete source inside the owner boundary. Only the authorized
// selection can be quoted to the caller or passed on to model tools.
func (b *Boundary) scriptSelection(ctx context.Context, scope domain.Scope, pin scriptExcerptPin) (string, string, error) {
	if pin.VersionID == uuid.Nil || pin.LineageID == uuid.Nil || pin.SourceID == uuid.Nil || pin.Start < 0 || pin.End <= pin.Start || pin.End-pin.Start > 8000 {
		return "", "", domain.ErrInvalid
	}
	if b.sourceOwner == nil {
		return "", "", domain.ErrUnavailable
	}
	actor := scriptwire.Actor(app.Principal(scope))
	var text string
	if pin.VersionSpan {
		if pin.EpisodeID == nil || pin.Continuity == "" {
			return "", "", domain.ErrInvalid
		}
		var err error
		text, err = b.sourceOwner.VersionText(ctx, actor, scope.ProjectID, pin.VersionID)
		if err != nil {
			return "", "", businessError(err)
		}
	} else {
		detail, err := b.sourceOwner.Source(ctx, actor, scope.ProjectID, pin.LineageID, &pin.VersionID)
		if err != nil {
			return "", "", businessError(err)
		}
		if detail.ID != pin.SourceID {
			return "", "", domain.ErrConflict
		}
		text = detail.PlainText
	}
	chars := []rune(text)
	if pin.End > len(chars) {
		return "", "", domain.ErrConflict
	}
	excerpt := string(chars[pin.Start:pin.End])
	if strings.TrimSpace(excerpt) == "" || script.IsEpisodeHeading(excerpt) {
		return "", "", domain.ErrInvalid
	}
	return text, excerpt, nil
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
	continuity, err := b.episodeDefinitions(ctx, b.db, grant.Scope, pin, false)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	result := map[string]any{"source": pin, "text": text, "continuity_text": continuityText(continuity)}
	if cues := script.ScreenplayAssetCues(text); len(cues) > 0 {
		result["asset_cues"] = cues
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return domain.CallReceipt{}, err
	}
	return b.Store.ExecuteAtomicTool(ctx, "script_excerpt_read", in, func(_ *gorm.DB, _ domain.Scope, _ uuid.UUID) (domain.CallResult, error) {
		return domain.CallResult{Status: domain.CallStatusCompleted, Result: raw}, nil
	})
}
