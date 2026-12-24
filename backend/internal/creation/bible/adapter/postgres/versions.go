package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/bible/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type bibleLookRow struct {
	ID          uuid.UUID `gorm:"column:id"`
	OrgID       uuid.UUID `gorm:"column:org_id"`
	ProjectID   uuid.UUID `gorm:"column:project_id"`
	CharacterID uuid.UUID `gorm:"column:character_id"`
	CreatedAt   time.Time `gorm:"column:created_at"`
}

func (bibleLookRow) TableName() string { return "bible.look" }

type bibleLookVersionRow struct {
	ID                 uuid.UUID        `gorm:"column:id"`
	OrgID              uuid.UUID        `gorm:"column:org_id"`
	ProjectID          uuid.UUID        `gorm:"column:project_id"`
	LookID             uuid.UUID        `gorm:"column:look_id"`
	CharacterVersionID uuid.UUID        `gorm:"column:character_version_id"`
	Position           int              `gorm:"column:position"`
	Name               string           `gorm:"column:name"`
	Description        string           `gorm:"column:description"`
	IsDefault          bool             `gorm:"column:is_default"`
	AppliesTo          platformdb.JSONB `gorm:"column:applies_to"`
}

func (bibleLookVersionRow) TableName() string { return "bible.look_version" }

type bibleReferenceVersionRow struct {
	ID              uuid.UUID        `gorm:"column:id"`
	OrgID           uuid.UUID        `gorm:"column:org_id"`
	ProjectID       uuid.UUID        `gorm:"column:project_id"`
	LookVersionID   uuid.UUID        `gorm:"column:look_version_id"`
	Position        int              `gorm:"column:position"`
	Role            domain.ImageRole `gorm:"column:role"`
	MediaAssetID    uuid.UUID        `gorm:"column:media_asset_id"`
	MediaRevision   int64            `gorm:"column:media_revision"`
	MediaSHA256     string           `gorm:"column:media_sha256"`
	MediaBytes      int64            `gorm:"column:media_bytes"`
	RenditionID     uuid.UUID        `gorm:"column:rendition_id"`
	RenditionSHA256 string           `gorm:"column:rendition_sha256"`
}

func (bibleReferenceVersionRow) TableName() string { return "bible.reference_version" }

type bibleVoiceVersionRow struct {
	ID                 uuid.UUID        `gorm:"column:id"`
	OrgID              uuid.UUID        `gorm:"column:org_id"`
	ProjectID          uuid.UUID        `gorm:"column:project_id"`
	CharacterVersionID uuid.UUID        `gorm:"column:character_version_id"`
	SourceKind         domain.VoiceKind `gorm:"column:source_kind"`
	Content            platformdb.JSONB `gorm:"column:content"`
}

func (bibleVoiceVersionRow) TableName() string { return "bible.voice_version" }

func (b *bound) loadHead(ctx context.Context, kind domain.Kind, id uuid.UUID) (domain.Head, error) {
	table, _, _, err := tables(kind)
	if err != nil {
		return domain.Head{}, err
	}
	columns := "id,org_id,project_id,revision,current_version_id,confirmed_version_id,is_delete AS deleted,created_at,updated_at"
	if kind == domain.KindCharacter {
		columns += ",redirect_id"
	}
	var head domain.Head
	read := b.tx.WithContext(ctx).Table(table).
		Select(columns).
		Where("org_id = ? AND project_id = ? AND id = ?", b.actor.OrgID, b.project.ProjectID, id).
		Clauses(clause.Locking{Strength: clause.LockingStrengthShare}).
		Scan(&head)
	if read.Error != nil {
		return head, read.Error
	}
	if read.RowsAffected != 1 {
		return head, application.ErrNotFound
	}
	head.Kind = kind
	return head, nil
}

// Load returns the stable head and verified complete immutable current version.
func (b *bound) Load(ctx context.Context, kind domain.Kind, id uuid.UUID) (domain.Head, domain.Version, error) {
	h, err := b.loadHead(ctx, kind, id)
	if err != nil {
		return h, domain.Version{}, err
	}
	v, err := b.LoadVersion(ctx, kind, h.CurrentVersionID)
	if err == nil && v.EntryID != h.ID {
		return h, v, domain.ErrCorruptHistory
	}
	return h, v, err
}

type versionRow struct {
	ID, OrgID, ProjectID, EntryID, ActorID uuid.UUID
	VersionNo                              int64
	PreviousID                             *uuid.UUID
	CreatedAt                              time.Time
	Origin                                 domain.VersionOrigin
	ResultSource                           platformdb.JSONB
	Content                                platformdb.JSONB
	ContentSHA256                          string
}

// LoadVersion checks canonical content and all independently stored appearance/reference/voice facts.
func (b *bound) LoadVersion(ctx context.Context, kind domain.Kind, id uuid.UUID) (domain.Version, error) {
	_, table, _, err := tables(kind)
	if err != nil {
		return domain.Version{}, err
	}
	var row versionRow
	read := b.tx.WithContext(ctx).Table(table).
		Select("id, org_id, project_id, entry_id, version_no, previous_id, actor_id, created_at, origin, result_source, content, content_sha256").
		Where("org_id = ? AND project_id = ? AND id = ?", b.actor.OrgID, b.project.ProjectID, id).
		Scan(&row)
	if read.Error != nil {
		return domain.Version{}, read.Error
	}
	if read.RowsAffected != 1 {
		return domain.Version{}, application.ErrNotFound
	}
	v := domain.Version{ID: row.ID, OrgID: row.OrgID, ProjectID: row.ProjectID, EntryID: row.EntryID, Kind: kind, Number: row.VersionNo, PreviousID: row.PreviousID, ActorID: row.ActorID, CreatedAt: row.CreatedAt, Origin: row.Origin, ContentSHA256: row.ContentSHA256}
	if row.ResultSource != nil {
		var source domain.ResultSource
		if err := domain.DecodeClosedJSON(row.ResultSource, &source); err != nil {
			return v, domain.ErrCorruptHistory
		}
		v.Result = &source
	}
	switch kind {
	case domain.KindCharacter:
		content, e := domain.DecodeCharacter(row.Content)
		err = e
		v.Character = &content
	case domain.KindLocation:
		content, e := domain.DecodeLocation(row.Content)
		err = e
		v.Location = &content
	case domain.KindProp:
		content, e := domain.DecodeProp(row.Content)
		err = e
		v.Prop = &content
	}
	if err != nil || v.Validate() != nil {
		return v, domain.ErrCorruptHistory
	}
	if kind == domain.KindCharacter {
		if err := b.verifyCharacterRows(ctx, v); err != nil {
			return v, err
		}
	}
	return v, nil
}

// InsertVersion inserts complete canonical content and immutable materialized rows.
func (b *bound) InsertVersion(ctx context.Context, v domain.Version) error {
	if v.OrgID != b.actor.OrgID || v.ProjectID != b.project.ProjectID || v.Validate() != nil {
		return domain.ErrInvalidContent
	}
	_, table, _, err := tables(v.Kind)
	if err != nil {
		return err
	}
	content, _, err := v.Content()
	if err != nil {
		return err
	}
	var result any
	if v.Result != nil {
		encoded, err := json.Marshal(v.Result)
		if err != nil {
			return err
		}
		result = platformdb.JSONB(encoded)
	}
	if err := exactlyOne(b.tx.WithContext(ctx).Table(table).Create(map[string]any{
		"id":             v.ID,
		"org_id":         v.OrgID,
		"project_id":     v.ProjectID,
		"entry_id":       v.EntryID,
		"version_no":     v.Number,
		"previous_id":    v.PreviousID,
		"actor_id":       v.ActorID,
		"created_at":     v.CreatedAt,
		"origin":         v.Origin,
		"result_source":  result,
		"content":        platformdb.JSONB(content),
		"content_sha256": v.ContentSHA256,
	})); err != nil {
		return err
	}
	if v.Kind != domain.KindCharacter {
		return nil
	}
	for position, look := range v.Character.Looks {
		write := b.tx.Clauses(clause.OnConflict{
			Columns:   []clause.Column{{Name: "id"}},
			DoNothing: true,
		}).Create(&bibleLookRow{
			ID:          look.ID,
			OrgID:       v.OrgID,
			ProjectID:   v.ProjectID,
			CharacterID: v.EntryID,
			CreatedAt:   v.CreatedAt,
		})
		if write.Error != nil {
			return write.Error
		}
		if write.RowsAffected != 1 {
			var count int64
			if err := b.tx.Table("bible.look").
				Where("id = ? AND org_id = ? AND project_id = ? AND character_id = ?", look.ID, v.OrgID, v.ProjectID, v.EntryID).
				Count(&count).Error; err != nil {
				return err
			}
			if count != 1 {
				return application.ErrConflict
			}
		}
		lookVersionID := uuid.NewSHA1(v.ID, []byte("look/"+look.ID.String()))
		scopes, err := json.Marshal(look.AppliesTo)
		if err != nil {
			return err
		}
		if err := exactlyOne(b.tx.Create(&bibleLookVersionRow{
			ID:                 lookVersionID,
			OrgID:              v.OrgID,
			ProjectID:          v.ProjectID,
			LookID:             look.ID,
			CharacterVersionID: v.ID,
			Position:           position,
			Name:               look.Name,
			Description:        look.Description,
			IsDefault:          look.Default,
			AppliesTo:          platformdb.JSONB(scopes),
		})); err != nil {
			return err
		}
		for pos, ref := range look.References {
			id := uuid.NewSHA1(lookVersionID, []byte("reference/"+string(ref.Role)))
			m := ref.Media
			if err := exactlyOne(b.tx.Create(&bibleReferenceVersionRow{
				ID:              id,
				OrgID:           v.OrgID,
				ProjectID:       v.ProjectID,
				LookVersionID:   lookVersionID,
				Position:        pos,
				Role:            ref.Role,
				MediaAssetID:    m.AssetID,
				MediaRevision:   m.Revision,
				MediaSHA256:     m.SHA256,
				MediaBytes:      m.ByteSize,
				RenditionID:     m.RenditionID,
				RenditionSHA256: m.RenditionSHA256,
			})); err != nil {
				return err
			}
		}
	}
	if voice := v.Character.Voice; voice != nil {
		encoded, err := json.Marshal(voice)
		if err != nil {
			return err
		}
		if err := exactlyOne(b.tx.Create(&bibleVoiceVersionRow{
			ID:                 uuid.NewSHA1(v.ID, []byte("voice")),
			OrgID:              v.OrgID,
			ProjectID:          v.ProjectID,
			CharacterVersionID: v.ID,
			SourceKind:         voice.Kind,
			Content:            platformdb.JSONB(encoded),
		})); err != nil {
			return err
		}
	}
	return nil
}

type lookRow struct {
	ID, LookID, CharacterID uuid.UUID
	Position                int
	Name, Description       string
	IsDefault               bool
	AppliesTo               platformdb.JSONB
}
type refRow struct {
	ID              uuid.UUID
	Position        int
	Role            domain.ImageRole
	MediaAssetID    uuid.UUID
	MediaRevision   int64
	MediaSHA256     string
	MediaBytes      int64
	RenditionID     uuid.UUID
	RenditionSHA256 string
}

func (b *bound) verifyCharacterRows(ctx context.Context, v domain.Version) error {
	var looks []lookRow
	if err := b.tx.WithContext(ctx).Table("bible.look_version AS v").
		Select("v.id, v.look_id, l.character_id, v.position, v.name, v.description, v.is_default, v.applies_to").
		Joins("JOIN bible.look l ON l.id = v.look_id AND l.org_id = v.org_id AND l.project_id = v.project_id").
		Where("v.org_id = ? AND v.project_id = ? AND v.character_version_id = ?", v.OrgID, v.ProjectID, v.ID).
		Order("v.position").
		Scan(&looks).Error; err != nil {
		return err
	}
	if len(looks) != len(v.Character.Looks) {
		return domain.ErrCorruptHistory
	}
	for i, row := range looks {
		look := v.Character.Looks[i]
		expectedID := uuid.NewSHA1(v.ID, []byte("look/"+look.ID.String()))
		if row.ID != expectedID || row.LookID != look.ID || row.CharacterID != v.EntryID || row.Position != i || row.Name != look.Name || row.Description != look.Description || row.IsDefault != look.Default {
			return domain.ErrCorruptHistory
		}
		var scopes []domain.LookScope
		if row.AppliesTo != nil && domain.DecodeClosedJSON(row.AppliesTo, &scopes) != nil {
			return domain.ErrCorruptHistory
		}
		a, err := json.Marshal(scopes)
		if err != nil {
			return err
		}
		expected, err := json.Marshal(look.AppliesTo)
		if err != nil {
			return err
		}
		// Canonical LookContent omits both nil and empty applies_to slices. The
		// separately retained row may still contain the client's explicit [].
		// Preserve both immutable representations while comparing their meaning.
		if string(a) != string(expected) && (len(scopes) != 0 || len(look.AppliesTo) != 0) {
			return domain.ErrCorruptHistory
		}
		var refs []refRow
		if err := b.tx.Table("bible.reference_version").
			Select("id, position, role, media_asset_id, media_revision, media_sha256, media_bytes, rendition_id, rendition_sha256").
			Where("org_id = ? AND project_id = ? AND look_version_id = ?", v.OrgID, v.ProjectID, row.ID).
			Order("position").
			Scan(&refs).Error; err != nil {
			return err
		}
		if len(refs) != len(look.References) {
			return domain.ErrCorruptHistory
		}
		for j, r := range refs {
			expected := look.References[j]
			m := domain.MediaFact{AssetID: r.MediaAssetID, Revision: r.MediaRevision, SHA256: r.MediaSHA256, ByteSize: r.MediaBytes, Kind: "image", RenditionID: r.RenditionID, RenditionSHA256: r.RenditionSHA256}
			if r.Position != j || r.ID != uuid.NewSHA1(row.ID, []byte("reference/"+string(expected.Role))) || r.Role != expected.Role || m != expected.Media {
				return domain.ErrCorruptHistory
			}
		}
	}
	var voiceRows []struct {
		ID         uuid.UUID
		SourceKind domain.VoiceKind
		Content    platformdb.JSONB
	}
	if err := b.tx.Table("bible.voice_version").
		Select("id, source_kind, content").
		Where("org_id = ? AND project_id = ? AND character_version_id = ?", v.OrgID, v.ProjectID, v.ID).
		Scan(&voiceRows).Error; err != nil {
		return err
	}
	if v.Character.Voice == nil {
		if len(voiceRows) != 0 {
			return domain.ErrCorruptHistory
		}
		return nil
	}
	if len(voiceRows) != 1 || voiceRows[0].ID != uuid.NewSHA1(v.ID, []byte("voice")) || voiceRows[0].SourceKind != v.Character.Voice.Kind {
		return domain.ErrCorruptHistory
	}
	var actual domain.VoiceContent
	if domain.DecodeClosedJSON(voiceRows[0].Content, &actual) != nil || actual.Validate() != nil {
		return domain.ErrCorruptHistory
	}
	encoded, err := json.Marshal(actual)
	if err != nil {
		return err
	}
	expected, err := json.Marshal(v.Character.Voice)
	if err != nil {
		return err
	}
	if string(encoded) != string(expected) {
		return fmt.Errorf("materialized voice disagrees: %w", domain.ErrCorruptHistory)
	}
	return nil
}
