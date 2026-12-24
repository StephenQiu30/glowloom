package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"

	"github.com/google/uuid"
	"gorm.io/gorm"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

// lockEditorMigrationTables uses PostgreSQL-only SET LOCAL and LOCK TABLE primitives that cannot be expressed with GORM query builders.
func lockEditorMigrationTables(tx *gorm.DB) error {
	if err := tx.Exec("SET LOCAL lock_timeout = '5s'").Error; err != nil {
		return err
	}
	return tx.Exec("LOCK TABLE canvas.document, canvas.node, canvas.collab_document, canvas.collab_version, canvas.director_recovery, canvas.project_copy_snapshot, canvas.project_copy_receipt IN SHARE ROW EXCLUSIVE MODE").Error
}

// EditorMigrationCounts counts changed records, including deleted nodes that
// can still be restored. An offline dry run performs the same checks and rolls back.
type EditorMigrationCounts struct {
	Nodes, Versions, RecoveryDrafts, Checkpoints int
}

type editorMigrationRuntime interface {
	Initialize(context.Context, application.YjsState) (application.YjsCandidate, error)
}

const legacyNodePath = `$[*] ? (!exists(@.width) || @.width == null || !exists(@.height) || @.height == null || @.config.director.version == 1)`

// MigrateEditorData converts stored documents during stopped writes. It keeps
// historical revisions, command receipts and draft ancestry intact.
func MigrateEditorData(ctx context.Context, db *gorm.DB, runtime editorMigrationRuntime, apply bool) (EditorMigrationCounts, error) {
	var counts EditorMigrationCounts
	dryRun := errors.New("editor migration dry run")
	err := db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := lockEditorMigrationTables(tx); err != nil {
			return err
		}

		var pending int64
		if err := tx.Table("canvas.project_copy_snapshot AS snapshot").
			Where("NOT EXISTS (SELECT 1 FROM canvas.project_copy_receipt receipt WHERE receipt.snapshot_id = snapshot.id)").
			Where("EXISTS (SELECT 1 FROM jsonb_array_elements(snapshot.documents) d WHERE jsonb_path_exists(d->'nodes', ?::jsonpath))", legacyNodePath).
			Count(&pending).Error; err != nil {
			return err
		}
		if pending != 0 {
			return fmt.Errorf("%d unfinished project copies still contain old canvas data", pending)
		}

		var ids []uuid.UUID
		if err := tx.Table("canvas.node").
			Distinct("document_id").
			Where("width IS NULL OR height IS NULL OR config->'director'->'version' = '1'::jsonb").
			Order("document_id").
			Scan(&ids).Error; err != nil {
			return err
		}
		for _, id := range ids {
			if err := migrateEditorNodes(ctx, tx, runtime, id, &counts); err != nil {
				return fmt.Errorf("canvas %s: %w", id, err)
			}
		}
		if err := migrateEditorVersions(tx, &counts); err != nil {
			return err
		}
		if err := migrateDirectorDrafts(tx, &counts); err != nil {
			return err
		}
		if !apply {
			return dryRun
		}
		return nil
	})
	if errors.Is(err, dryRun) {
		err = nil
	}
	return counts, err
}

func migrateEditorNodes(ctx context.Context, tx *gorm.DB, runtime editorMigrationRuntime, id uuid.UUID, counts *EditorMigrationCounts) error {
	var rows []struct {
		ID            uuid.UUID
		NodeType      string
		Width, Height *float64
		Config        []byte
		IsDelete      bool
	}
	if err := tx.Table("canvas.node").
		Select("id, node_type, width, height, config, is_delete").
		Where("document_id = ? AND (width IS NULL OR height IS NULL OR config->'director'->'version' = '1'::jsonb)", id).
		Order("id").
		Scan(&rows).Error; err != nil {
		return err
	}
	if err := setYjsDocumentID(tx, id); err != nil {
		return err
	}
	active := false
	for _, row := range rows {
		width, height := migrateDimensions(row.NodeType, row.Width, row.Height)
		config := row.Config
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(config, &fields); err != nil {
			return err
		}
		if upgraded, err := migrateDirectorJSON(fields["director"]); err != nil {
			return fmt.Errorf("node %s: %w", row.ID, err)
		} else if upgraded != nil {
			fields["director"] = upgraded
			config, err = json.Marshal(fields)
			if err != nil {
				return err
			}
		}
		if err := tx.Table("canvas.node").
			Where("document_id = ? AND id = ?", id, row.ID).
			Updates(map[string]any{"width": width, "height": height, "config": platformdb.JSONB(config)}).Error; err != nil {
			return err
		}
		counts.Nodes++
		active = active || !row.IsDelete
	}
	if !active {
		return nil
	}
	head, err := loadYjsRow(tx, id, false)
	if err != nil || head.DocumentID == uuid.Nil {
		return err
	}
	doc, err := load(tx, id, true)
	if err != nil {
		return err
	}
	if head.ContentRevision != doc.Revision || head.WriterTerm == math.MaxInt64 {
		return fmt.Errorf("invalid collaboration head")
	}
	state := application.YjsState{
		YjsBinding: application.YjsBinding{DocumentID: id, Epoch: uuid.New(), WriterTerm: application.Revision(head.WriterTerm + 1)},
		Document:   application.Snapshot(doc), CommandDocument: doc,
	}
	candidate, err := runtime.Initialize(ctx, state)
	if err != nil {
		return err
	}
	if candidate.YjsBinding != state.YjsBinding || len(candidate.State) == 0 ||
		candidate.Projection.ID != id || candidate.Projection.Nodes == nil || candidate.Projection.Edges == nil || !yjsEditableProjectionEqual(state.Document, candidate.Projection) {
		return fmt.Errorf("runtime did not preserve the migrated canvas graph")
	}
	if err := setYjsConflictDocumentID(tx, id); err != nil {
		return err
	}
	checkpointID := uuid.New()
	if err := tx.Create(&collabCheckpointRow{
		ID:         checkpointID,
		DocumentID: id,
		State:      candidate.State,
	}).Error; err != nil {
		return err
	}
	if err := tx.Table("canvas.collab_document").
		Where("document_id = ?", id).
		Updates(map[string]any{
			"epoch":       state.Epoch,
			"writer_term": state.WriterTerm,
			"commit_seq":  0,
			"guard_since": 0,
			"state_id":    checkpointID,
			"graph_hash":  candidate.GraphHash,
			"updated_at":  gorm.Expr("clock_timestamp()"),
		}).Error; err != nil {
		return err
	}
	if err := pruneYjsCheckpoint(tx, id, head.StateID); err != nil {
		return err
	}
	counts.Checkpoints++
	return nil
}

func migrateDimensions(kind string, width, height *float64) (float64, float64) {
	w, h := domain.DefaultNodeSize(kind)
	if kind == domain.NodeTypeTimeline && width == nil && height == nil {
		w, h = 640, 360
	}
	if width != nil {
		w = *width
	}
	if height != nil {
		h = *height
	}
	return w, h
}

func migrateDirectorJSON(raw json.RawMessage) ([]byte, error) {
	var header struct{ Version int }
	if len(raw) == 0 || string(raw) == "null" {
		return nil, nil
	}
	if err := json.Unmarshal(raw, &header); err != nil || header.Version != 1 {
		return nil, err
	}
	var scene domain.DirectorConfig
	if err := decodeReferenceJSON(raw, &scene); err != nil {
		return nil, err
	}
	converted, err := domain.UpgradeDirectorDocument(scene)
	if err != nil {
		return nil, err
	}
	return json.Marshal(converted)
}

func migrateEditorVersions(tx *gorm.DB, counts *EditorMigrationCounts) error {
	// Compact position/text versions replay against a full version. Only the
	// base snapshots carry node dimensions or director documents.
	var ids []uuid.UUID
	if err := tx.Table("canvas.collab_version").
		Select("id").
		Where("jsonb_path_exists(document_json->'nodes', ?::jsonpath)", legacyNodePath).
		Order("id").
		Scan(&ids).Error; err != nil {
		return err
	}
	for _, id := range ids {
		var row struct{ DocumentJSON []byte }
		if err := tx.Table("canvas.collab_version").
			Select("document_json").
			Where("id = ?", id).
			Scan(&row).Error; err != nil {
			return err
		}
		var doc map[string]json.RawMessage
		if err := json.Unmarshal(row.DocumentJSON, &doc); err != nil {
			return err
		}
		var nodes []map[string]json.RawMessage
		if err := json.Unmarshal(doc["nodes"], &nodes); err != nil {
			return err
		}
		for _, node := range nodes {
			if err := migrateVersionNode(node); err != nil {
				return fmt.Errorf("version %s: %w", id, err)
			}
		}
		rawNodes, err := json.Marshal(nodes)
		if err != nil {
			return err
		}
		doc["nodes"] = rawNodes
		body, err := json.Marshal(doc)
		if err != nil {
			return err
		}
		if err := tx.Table("canvas.collab_version").
			Where("id = ?", id).
			Update("document_json", platformdb.JSONB(body)).Error; err != nil {
			return err
		}
		counts.Versions++
	}
	return nil
}

func migrateVersionNode(node map[string]json.RawMessage) error {
	if node == nil {
		return domain.ErrInvalidCommand
	}
	type layout struct {
		Kind          string `json:"node_type"`
		Width, Height *float64
		Config        map[string]json.RawMessage
	}
	raw, err := json.Marshal(node)
	if err != nil {
		return err
	}
	var old layout
	if err := json.Unmarshal(raw, &old); err != nil {
		return err
	}
	w, h := migrateDimensions(old.Kind, old.Width, old.Height)
	if node["width"], err = json.Marshal(w); err != nil {
		return err
	}
	if node["height"], err = json.Marshal(h); err != nil {
		return err
	}
	upgraded, err := migrateDirectorJSON(old.Config["director"])
	if err != nil || upgraded == nil {
		return err
	}
	old.Config["director"] = upgraded
	node["config"], err = json.Marshal(old.Config)
	return err
}

func migrateDirectorDrafts(tx *gorm.DB, counts *EditorMigrationCounts) error {
	var rows []struct {
		ActorID, DocumentID, NodeID uuid.UUID
		Director                    []byte
	}
	if err := tx.Table("canvas.director_recovery").
		Select("actor_id, document_id, node_id, director").
		Where("director->'version' = '1'::jsonb").
		Scan(&rows).Error; err != nil {
		return err
	}
	for _, row := range rows {
		raw, err := migrateDirectorJSON(row.Director)
		if err != nil {
			return fmt.Errorf("director recovery for canvas %s node %s: %w", row.DocumentID, row.NodeID, err)
		}
		if err := tx.Table("canvas.director_recovery").
			Where("actor_id = ? AND document_id = ? AND node_id = ?", row.ActorID, row.DocumentID, row.NodeID).
			Update("director", platformdb.JSONB(raw)).Error; err != nil {
			return err
		}
		counts.RecoveryDrafts++
	}
	return nil
}
