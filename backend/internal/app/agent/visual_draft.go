package agent

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	scriptwire "github.com/StephenQiu30/glowloom-server/backend/internal/app/script"
	scriptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
	workspacepg "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"

	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	graph "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

// Only evidence may be used for attribution. The entire original card,
// including the optional prompt, remains covered by its delivery digest.
func assetText(text string) (string, string) {
	const divider = "【生图建议】"
	evidence, body, _ := strings.Cut(text, divider)
	// Some cards include multiple alternatives. Only the first look belongs
	// in the default editor. Keep every alternative in the signed source.
	body, _, _ = strings.Cut(body, divider)
	return strings.TrimSpace(evidence), strings.TrimSpace(body)
}

func visualDraft(card draftCard, frame *canvasBox) graph.NodeConfig {
	evidence, body := assetText(card.Text)
	if evidence == "" {
		evidence = card.Title
	}
	config, w, h := biblewire.VisualDraft(card.Kind, card.Title, evidence, body)
	frame.w, frame.h = w, h
	return config
}

func draftContent(command uuid.UUID, n graph.Node) (string, string) {
	if n.NodeType != graph.NodeTypeImage {
		return "", episodeShotDigest(command, n)
	}
	c := n.Config
	if c.Editor == nil || c.Editor.Parameters == nil || c.Draft == nil || c.Draft.Composer == nil {
		return "", ""
	}
	var evidence string
	if json.Unmarshal(c.Editor.Parameters.Values["assetEvidence"], &evidence) != nil || strings.TrimSpace(evidence) == "" {
		return "", ""
	}
	return evidence, domain.ContentHash([]any{command, n.ID, evidence, c.Draft.Composer})
}

// Use the confirmed split rather than parsing episode labels out of LLM text.
func (b *Boundary) bindVisualContext(ctx context.Context, scope domain.Scope, pin *scriptExcerptPin, ops []graph.Operation) error {
	if pin == nil {
		return nil
	}
	var images []*graph.Node
	for _, op := range ops {
		if op.Node != nil && op.Node.NodeType == graph.NodeTypeImage {
			images = append(images, op.Node)
		}
	}
	if len(images) == 0 {
		return nil
	}
	ratio, err := workspacepg.ReadProjectAspectRatio(ctx, b.db, scope.ProjectID, false)
	if err != nil {
		return businessError(err)
	}
	style, err := workspacepg.ProjectImageStyle(ctx, b.db, app.Principal(scope), scope.ProjectID)
	if err != nil {
		return businessError(err)
	}
	view, err := sourceStore(b.db).Episodes(ctx, scriptwire.Actor(app.Principal(scope)), scope.ProjectID, pin.VersionID)
	if err != nil {
		return businessError(err)
	}
	var episodes []scriptdomain.Episode
	if split := view.Head.ConfirmedSetID; split != nil && view.VersionID == pin.VersionID {
		id := episodeForSpan(scope.ProjectID, *split, *pin, view.Episodes)
		for _, ep := range view.Episodes {
			if id != uuid.Nil && id == ep.ID {
				episodes = append(episodes, ep)
				break
			}
		}
	}
	for _, node := range images {
		biblewire.ApplyVisualContext(node.Config, ratio, episodes, style)
	}
	return nil
}
