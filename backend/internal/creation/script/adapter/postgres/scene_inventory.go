package postgres

import (
	"context"
	"slices"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/script/domain"
)

// EditionImpact checks the downstream owner in the caller's locked transaction.
// No missing reader, failed dependency or stale review can imply approval.
type EditionImpact func(context.Context, *gorm.DB, uuid.UUID) (bool, error)

// WithEditionImpact installs the production owner at the composition root.
func (s *SourceStore) WithEditionImpact(read EditionImpact) *SourceStore { s.impact = read; return s }

func inventoryConfirm(p uuid.UUID, c app.InventoryCommand, hash string) app.StructureCommand {
	return app.StructureCommand{ProjectID: p, EpisodeID: c.EpisodeID, Key: uuid.NewSHA1(c.Key, []byte("inventory-confirm/"+hash)), RequestID: c.Key,
		ExpectedRevision: c.Revision + 1, ExpectedEpisodeRevision: c.EpisodeRevision + 1, BaseStructureVersionNo: c.BaseVersion + 1, AckInvalidate: c.AckInvalidate}
}

func inventoryReplay(tx *gorm.DB, actor app.Actor, p uuid.UUID, c app.InventoryCommand, hash string) (*app.StructureReceipt, error) {
	if err := checkRequestScope(tx, actor, p, c.Key, "scene_inventory", hash); err != nil {
		return nil, err
	}
	confirm := inventoryConfirm(p, c, hash)
	confirm.RequestID = uuid.Nil
	proof, err := reviewHash("confirm_structure", confirm)
	if err != nil {
		return nil, err
	}
	var receipt app.StructureReceipt
	ok, err := replayReview(tx, actor, p, confirm.Key, "confirm_structure", proof, &receipt)
	if err != nil || !ok {
		return nil, err
	}
	return &receipt, nil
}

// ReplayInventory reauthorizes the actor before reading the command receipt.
func (s *SourceStore) ReplayInventory(ctx context.Context, actor app.Actor, p uuid.UUID, c app.InventoryCommand, hash string) (*app.StructureReceipt, error) {
	var out *app.StructureReceipt
	err := s.transaction(ctx, actor, p, true, func(tx *gorm.DB, _ app.ProjectAccess, _ app.ProjectFacts) error {
		var e error
		out, e = inventoryReplay(tx, actor, p, c, hash)
		return e
	})
	return out, err
}

// InventoryCharacters exposes the same confirmed identities as scene review.
func (s *SourceStore) InventoryCharacters(ctx context.Context, actor app.Actor, p uuid.UUID) ([]domain.SceneSubject, error) {
	var out []domain.SceneSubject
	err := s.transaction(ctx, actor, p, false, func(tx *gorm.DB, _ app.ProjectAccess, _ app.ProjectFacts) error {
		subjects, err := sceneLabels(tx, actor.OrgID, p)
		if err != nil {
			return err
		}
		out = slices.DeleteFunc(subjects, func(v domain.SceneSubject) bool { return v.Kind != "character" })
		return nil
	})
	return out, err
}

// Recheck explicit selections inside the same transaction as publication.
// Unchanged historical pins are validated separately by SaveStructure.
func checkSpeakerChoices(tx *gorm.DB, org, p uuid.UUID, choices []domain.LineChoice) error {
	if !slices.ContainsFunc(choices, func(c domain.LineChoice) bool { return c.SpeakerBinding != nil }) {
		return nil
	}
	subjects, err := sceneLabels(tx, org, p)
	if err != nil {
		return err
	}
	live := make(map[uuid.UUID]uuid.UUID)
	for _, v := range subjects {
		if v.Kind == "character" {
			live[v.ID] = v.VersionID
		}
	}
	for _, c := range choices {
		if b := c.SpeakerBinding; b != nil && (b.VersionID == uuid.Nil || live[b.CharacterID] != b.VersionID) {
			return app.ErrConflict
		}
	}
	return nil
}

// PublishInventory publishes classification and approval as one transaction.
func (s *SourceStore) PublishInventory(ctx context.Context, actor app.Actor, p uuid.UUID, c app.InventoryCommand, hash string, doc domain.StructureDocument, now time.Time) (app.StructureReceipt, error) {
	var out app.StructureReceipt
	err := s.transaction(ctx, actor, p, true, func(tx *gorm.DB, _ app.ProjectAccess, _ app.ProjectFacts) error {
		if err := registerCommand(tx, actor, p, c.Key, "scene_inventory", hash, now); err != nil {
			return err
		}
		prior, e := inventoryReplay(tx, actor, p, c, hash)
		if e != nil {
			return e
		}
		if prior != nil {
			out = *prior
			return nil
		}
		head, e := readState(tx, actor.OrgID, p, true)
		if e != nil {
			return e
		}
		if head.AdoptedVersionID == nil || *head.AdoptedVersionID != c.VersionID || head.Revision != c.Revision {
			return app.ErrConflict
		}
		if err := checkSpeakerChoices(tx, actor.OrgID, p, c.Choices); err != nil {
			return err
		}
		save := app.StructureCommand{ProjectID: p, EpisodeID: c.EpisodeID, Key: uuid.NewSHA1(c.Key, []byte("inventory-save/"+hash)), RequestID: c.Key, ExpectedRevision: c.Revision, ExpectedEpisodeRevision: c.EpisodeRevision, BaseStructureVersionNo: c.BaseVersion, Document: doc}
		bound := *s
		bound.db = tx
		if _, e = bound.SaveStructure(ctx, actor, save, now); e != nil {
			return e
		}
		out, e = bound.ConfirmStructure(ctx, actor, inventoryConfirm(p, c, hash), now)
		return e
	})
	if err != nil {
		return app.StructureReceipt{}, err
	}
	return out, nil
}
