package application

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strings"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
)

// DraftOrigin is derived from a verified Canvas delivery. The original key
// spans retries of that delivery, even if a different run reopened it.
type DraftOrigin struct {
	CanvasID  uuid.UUID `json:"canvas_id"`
	CommandID uuid.UUID `json:"command_id"`
	NodeID    uuid.UUID `json:"node_id"`
	Digest    string    `json:"digest"`
}

// Key identifies the one adoption of this delivered canvas card.
func (o DraftOrigin) Key() uuid.UUID {
	return uuid.NewSHA1(o.CommandID, []byte("adopt-setting:"+o.CanvasID.String()+":"+o.NodeID.String()))
}

// DraftCandidate holds the verified text and optional merge target.
type DraftCandidate struct {
	Source                    DraftOrigin
	ProjectID                 uuid.UUID
	Kind                      domain.Kind
	Name, Description, Prompt string
	EntryID                   uuid.UUID
	ExpectedRevision          int64
	Looks                     []LookInput
}

// AdoptDraft is available only to the owner bridge after an explicit creator
// decision. It is deliberately absent from the general model command schema.
func (s *Service) AdoptDraft(ctx context.Context, actor Actor, d DraftCandidate) (Receipt, error) {
	source := d.Source
	if _, err := hex.DecodeString(source.Digest); err != nil || len(source.Digest) != 64 || source.CanvasID == uuid.Nil || source.CommandID == uuid.Nil || source.NodeID == uuid.Nil || strings.TrimSpace(d.Description) == "" {
		return Receipt{}, domain.ErrInvalidContent
	}
	c := Command{Action: "create", ProjectID: d.ProjectID, Kind: d.Kind, EntryID: d.EntryID, ExpectedRevision: d.ExpectedRevision, Key: source.Key(), RequestID: source.Key()}
	if d.EntryID != uuid.Nil {
		c.Action = "update"
	}
	switch d.Kind {
	case domain.KindCharacter:
		c.Character = &CharacterInput{Name: d.Name, Description: d.Description, Definition: domain.CharacterDefinition{MultiViewPrompt: d.Prompt}}
	case domain.KindLocation:
		c.Location = &domain.LocationContent{Name: d.Name, Description: d.Description, Prompt: d.Prompt}
	case domain.KindProp:
		c.Prop = &domain.PropContent{Name: d.Name, Description: d.Description, Prompt: d.Prompt}
	default:
		return Receipt{}, domain.ErrInvalidContent
	}
	return s.change(ctx, actor, c, &d, nil)
}

// Include the actual scope and text in the adoption identity. Existing cards
// without wardrobe evidence retain their original replay fingerprint.
func (d DraftCandidate) fingerprint(hash string) (string, error) {
	hash = domain.ContentSHA([]byte(hash + d.Source.Digest))
	if len(d.Looks) == 0 {
		return hash, nil
	}
	if d.Kind != domain.KindCharacter || d.EntryID != uuid.Nil || len(d.Looks) >= domain.MaxLooks {
		return "", domain.ErrInvalidContent
	}
	names := map[string]bool{"默认造型": true}
	for _, look := range d.Looks {
		name := strings.ToLower(strings.TrimSpace(look.Name))
		if name == "" || names[name] || look.Default || len(look.AppliesTo) == 0 || strings.TrimSpace(look.Description) == "" {
			return "", domain.ErrInvalidContent
		}
		names[name] = true
		for _, scope := range look.AppliesTo {
			if scope.EpisodeID == uuid.Nil || scope.SceneKey != nil {
				return "", domain.ErrInvalidContent
			}
		}
	}
	b, err := json.Marshal(d.Looks)
	if err != nil || len(b) > 1<<20 {
		return "", domain.ErrInvalidContent
	}
	return domain.ContentSHA(append([]byte(hash), b...)), nil
}

// Merge adds the candidate text and an alias to a confirmed version. Do not
// silently confirm pending edits, change the canonical name or replace looks.
func mergeDraft(c *Command, h domain.Head, v domain.Version) (bool, error) {
	if h.ConfirmedVersionID == nil || *h.ConfirmedVersionID != v.ID {
		return false, ErrConflict
	}
	changed := false
	merge := func(name string, aliases []string, text, candidate, body string) ([]string, string) {
		matches := func(label string) bool {
			return strings.EqualFold(strings.TrimSpace(label), strings.TrimSpace(candidate))
		}
		if !matches(name) && !slices.ContainsFunc(aliases, matches) {
			changed = true
			aliases = append(slices.Clone(aliases), candidate)
		}
		// Descriptions are appended in blocks. A repeated block from another
		// card should neither duplicate the text nor advance the version.
		if !strings.Contains("\n"+text+"\n", "\n"+body+"\n") {
			changed = true
			if text != "" {
				text += "\n"
			}
			text += body
		}
		return aliases, text
	}
	switch c.Kind {
	case domain.KindCharacter:
		cur := v.Character
		aliases, desc := merge(cur.Name, cur.Aliases, cur.Description, c.Character.Name, c.Character.Description)
		c.Character = &CharacterInput{Name: cur.Name, Definition: cur.Definition, Aliases: aliases, Description: desc}
	case domain.KindLocation:
		cur := *v.Location
		cur.Aliases, cur.Description = merge(cur.Name, cur.Aliases, cur.Description, c.Location.Name, c.Location.Description)
		c.Location = &cur
	case domain.KindProp:
		cur := *v.Prop
		cur.Aliases, cur.Description = merge(cur.Name, cur.Aliases, cur.Description, c.Prop.Name, c.Prop.Description)
		c.Prop = &cur
	}
	return changed, nil
}
