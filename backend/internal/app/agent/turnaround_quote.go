package agent

import (
	"context"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"

	pgagent "github.com/StephenQiu30/glowloom-server/backend/internal/agent/adapter/postgres"
	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/agent/domain"
	biblewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/bible"
	pgbible "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/adapter/postgres"
	setting "github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

func turnaroundPrompt(ctx context.Context, tx *gorm.DB, s domain.Scope, t app.TurnaroundTarget) (string, string, error) {
	if err := pgbible.LockConfirmedCharacter(ctx, tx, s.OrgID, s.ProjectID, t.EntryID, t.VersionID, t.ExpectedRevision); err != nil {
		return "", "", businessError(err)
	}
	version, err := bibleService(tx).Version(ctx, biblewire.Actor(app.Principal(s)), s.ProjectID, setting.KindCharacter, t.EntryID, t.VersionID)
	if err != nil {
		return "", "", businessError(err)
	}
	return turnaroundText(version.Character, t.LookID)
}

func turnaroundText(c *setting.CharacterContent, lookID *uuid.UUID) (string, string, error) {
	if c == nil {
		return "", "", domain.ErrConflict
	}
	name := ""
	description := c.Description
	title := c.Name
	if lookID != nil {
		for _, l := range c.Looks {
			if l.ID == *lookID {
				detail := l.Description
				// Earlier imports stored a temporary UI status with the cue.
				// A scoped wardrobe quote takes precedence over the separate
				// action used to establish that the character appears.
				if len(l.AppliesTo) > 0 && strings.HasPrefix(detail, lookCuePrefix) && (strings.HasSuffix(detail, "”。") || strings.HasSuffix(detail, "”。待核对参考图。")) {
					detail = strings.TrimSuffix(detail, "待核对参考图。")
					description = ""
				}
				name = l.Name + " " + detail
				if l.Name != "" {
					title += " · " + l.Name
				}
				break
			}
		}
		if strings.TrimSpace(name) == "" {
			return "", "", domain.ErrConflict
		}
	} else if len(c.Looks) > 0 {
		return "", "", domain.ErrConflict
	}
	lines := []string{"角色三视图，同一角色的正面、侧面、背面并排在一张整图，服装、体态和比例一致。", c.Name, description, c.Definition.Appearance, c.Definition.Physique, c.Definition.Clothing, c.Definition.ConsistencyPrompt, c.Definition.MultiViewPrompt, name}
	var parts []string
	for _, line := range lines {
		if strings.TrimSpace(line) != "" {
			parts = append(parts, strings.TrimSpace(line))
		}
	}
	return strings.Join(parts, "\n"), title, nil
}

func checkTurnaround(ctx context.Context, tx *gorm.DB, s domain.Scope, t app.TurnaroundTarget) error {
	_, _, err := turnaroundPrompt(ctx, tx, s, t)
	return err
}
func validateTurnaroundQuotes(ctx context.Context, tx *gorm.DB, s domain.Scope, run uuid.UUID, quotes []quoteInput) error {
	targets, err := pgagent.ReadTurnarounds(ctx, tx, run)
	if err != nil || len(targets) == 0 {
		return err
	}
	if len(targets) != len(quotes) {
		return domain.ErrBlocked
	}
	for i, t := range targets {
		q := &quotes[i]
		if q.Capability != "image.generate" || q.Mode != "text2image" || q.OutputCount != 1 || len(q.MediaInputs) != 0 || q.hasResultReference() || q.Source != nil || strings.TrimSpace(q.Prompt) == "" {
			return domain.ErrBlocked
		}
		prompt, _, err := turnaroundPrompt(ctx, tx, s, t)
		if err != nil {
			return err
		}
		if len(targets) > 1 {
			// Batch membership, text and order all come from the locked character versions.
			// A model cannot use a free-form prompt to substitute a different subject.
			q.Prompt = prompt
		} else {
			q.Prompt = prompt + "\n" + q.Prompt
		}
	}
	return nil
}

func (v proposalValidator) bindTurnaroundSelection(ctx context.Context, s domain.Scope, run uuid.UUID, items []batchItem) error {
	targets, err := pgagent.ReadTurnarounds(ctx, v.tx, run)
	if err != nil || len(targets) == 0 {
		return err
	}
	if len(targets) < 2 || len(targets) != len(items) {
		return domain.ErrConflict
	}
	for i, t := range targets {
		prompt, title, err := turnaroundPrompt(ctx, v.tx, s, t)
		if err != nil {
			return err
		}
		if items[i].Mode != "text2image" || strings.TrimSpace(items[i].FinalPrompt) != prompt {
			return domain.ErrConflict
		}
		items[i].Character = &targets[i]
		items[i].CharacterTitle = title
	}
	return nil
}
