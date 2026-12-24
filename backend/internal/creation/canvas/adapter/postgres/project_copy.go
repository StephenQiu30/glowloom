package postgres

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type projectCopySnapshotRow struct {
	ID              uuid.UUID        `gorm:"column:id"`
	JobID           uuid.UUID        `gorm:"column:job_id"`
	OrgID           uuid.UUID        `gorm:"column:org_id"`
	SourceProjectID uuid.UUID        `gorm:"column:source_project_id"`
	TargetProjectID uuid.UUID        `gorm:"column:target_project_id"`
	ManifestSHA256  string           `gorm:"column:manifest_sha256"`
	DocumentCount   int              `gorm:"column:document_count"`
	Documents       platformdb.JSONB `gorm:"column:documents"`
	AssetMapping    platformdb.JSONB `gorm:"column:asset_mapping"`
}

func (projectCopySnapshotRow) TableName() string { return "canvas.project_copy_snapshot" }

type projectCopyReceiptRow struct {
	SnapshotID               uuid.UUID `gorm:"column:snapshot_id"`
	ContentSHA256            string    `gorm:"column:content_sha256"`
	DocumentCount            int       `gorm:"column:document_count"`
	ClearedOperationBindings int       `gorm:"column:cleared_operation_bindings"`
}

func (projectCopyReceiptRow) TableName() string { return "canvas.project_copy_receipt" }

type copyDocumentInsertRow struct {
	ID        uuid.UUID        `gorm:"column:id"`
	ProjectID uuid.UUID        `gorm:"column:project_id"`
	Name      string           `gorm:"column:name"`
	Kind      string           `gorm:"column:kind"`
	Scope     platformdb.JSONB `gorm:"column:scope"`
	Revision  int64            `gorm:"column:revision"`
	Viewport  platformdb.JSONB `gorm:"column:viewport"`
}

func (copyDocumentInsertRow) TableName() string { return "canvas.document" }

// CopyMediaReaderFactory authorizes copied assets inside their unpublished target.
// The composition root supplies a media-owned reader bound to this immutable job.
type CopyMediaReaderFactory func(*gorm.DB, application.ProjectCopyBinding) application.MediaReader

// ProjectCopyStore owns frozen canvas content and internal unpublished graph writes.
// Each method runs on the workspace coordinator's injected transaction; it never
// starts an independent transaction or inspects workspace's job/finance tables.
type ProjectCopyStore struct {
	owner CopyOwner
	projectAuthority
	db          *gorm.DB
	sourceMedia MediaReaderFactory
	targetMedia CopyMediaReaderFactory
	subjects    CopySubjectSourcesFactory
}

// NewProjectCopyStore injects the admission transaction and media owner readers.
func NewProjectCopyStore(tx *gorm.DB, source MediaReaderFactory, target CopyMediaReaderFactory) *ProjectCopyStore {
	return &ProjectCopyStore{db: tx, sourceMedia: source, targetMedia: target}
}

func strictCopyJSON(body []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("%w: frozen canvas JSON", domain.ErrUnsupportedProjectCopy)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return domain.ErrUnsupportedProjectCopy
	}
	return nil
}

func loadCopyDocument(tx *gorm.DB, row documentRow) (domain.Document, error) {
	if row.SchemaVersion != application.SchemaVersion {
		return domain.Document{}, domain.ErrUnsupportedProjectCopy
	}
	// The existing immutable copy payload predates public schema metadata. Check
	// admission first, then preserve its hash representation for receipt replay.
	row.SchemaVersion = 0
	doc, err := row.document()
	if err != nil {
		return domain.Document{}, err
	}
	if err := strictCopyJSON(row.Viewport, &doc.Viewport); err != nil {
		return domain.Document{}, err
	}
	var nodes []nodeRow
	if err := tx.Table("canvas.node").
		Select("id, title, node_type, node_action, ref_type, ref_id, config, x, y, width, height, parent_id, z_index, last_operation_id, COALESCE(input_revision, 0) AS input_revision").
		Where("document_id = ? AND NOT is_delete", row.ID).
		Order("id").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&nodes).Error; err != nil {
		return domain.Document{}, err
	}
	for _, node := range nodes {
		n := domain.Node{ID: node.ID, Title: node.Title, NodeType: node.NodeType, NodeAction: node.NodeAction, RefType: node.RefType, RefID: node.RefID, X: node.X, Y: node.Y, Width: node.Width, Height: node.Height, ParentID: node.ParentID, ZIndex: node.ZIndex, LastOperationID: node.LastOperationID}
		if node.NodeType == domain.NodeTypeSubject {
			n.InputRevision = node.InputRevision
		}
		if err := strictCopyJSON(node.Config, &n.Config); err != nil {
			return domain.Document{}, err
		}
		if domain.IsDraft(n) {
			n.InputRevision = node.InputRevision
		}
		doc.Nodes = append(doc.Nodes, n)
	}
	if err := tx.Table("canvas.edge").
		Select("id, edge_type, source_node_id, target_node_id, role, binding").
		Where("document_id = ? AND NOT is_delete", row.ID).
		Order("id").
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&doc.Edges).Error; err != nil {
		return domain.Document{}, err
	}
	return doc, nil
}

// Freeze snapshots every live canvas under the coordinator's source project lock.
// Unknown persisted config is rejected before any private target content is written.
func (s *ProjectCopyStore) Freeze(ctx context.Context, actor identityapp.Principal, binding application.ProjectCopyBinding, assets map[uuid.UUID]uuid.UUID) (application.ProjectCopySnapshot, error) {
	if s == nil || s.db == nil || binding.Validate() != nil || binding.OrgID != actor.OrgID {
		return application.ProjectCopySnapshot{}, domain.ErrInvalidProjectCopy
	}
	tx := s.db.WithContext(ctx)
	if err := s.authorize(tx, actor, binding.SourceProjectID, false); err != nil {
		return application.ProjectCopySnapshot{}, err
	}
	if err := s.authorizeCopy(tx, actor, binding.TargetProjectID); err != nil {
		return application.ProjectCopySnapshot{}, err
	}
	var documents []domain.Document
	var err error
	intent := CopyIntent{Binding: binding, ActorID: actor.ID, ScopeID: actor.ScopeID, Assets: assets}
	if s.owner != nil {
		reply, e := s.owner.CopyCall(ctx, "preview", intent)
		if e != nil {
			return application.ProjectCopySnapshot{}, e
		}
		documents = reply.Documents
	} else {
		documents, err = readCopyDocuments(tx, binding)
		if err != nil {
			return application.ProjectCopySnapshot{}, err
		}
	}
	for _, doc := range documents {
		if err := application.ValidateSubjectNodes(ctx, actor, binding.SourceProjectID, doc.Nodes, s.copySubjectSources(tx, binding)); err != nil {
			return application.ProjectCopySnapshot{}, err
		}
		if err := (&Store{db: tx, media: s.sourceMedia}).checkMediaReferences(ctx, tx, actor, binding.SourceProjectID, []domain.Command{{Type: "AddNodes", Nodes: doc.Nodes}}, doc); err != nil {
			return application.ProjectCopySnapshot{}, err
		}
	}
	copied, _, err := application.PrepareProjectCopy(binding, documents, assets)
	if err != nil {
		return application.ProjectCopySnapshot{}, err
	}
	body, err := json.Marshal(documents)
	if err != nil || len(body) > 32<<20 {
		return application.ProjectCopySnapshot{}, domain.ErrUnsupportedProjectCopy
	}
	mapping, err := json.Marshal(assets)
	if err != nil {
		return application.ProjectCopySnapshot{}, err
	}
	hash := sha256.Sum256(append(append(body, '\n'), mapping...))
	snapshot := application.ProjectCopySnapshot{ID: uuid.NewSHA1(binding.JobID, []byte("canvas-snapshot")), ManifestSHA256: hex.EncodeToString(hash[:]), Documents: len(documents)}
	snapshot.DocumentMapping = make(map[uuid.UUID]uuid.UUID, len(documents))
	for i, document := range documents {
		snapshot.DocumentMapping[document.ID] = copied[i].Document.ID
	}
	if s.owner != nil {
		intent.Snapshot = snapshot
		reply, err := s.owner.CopyCall(ctx, "freeze", intent)
		if err != nil {
			return application.ProjectCopySnapshot{}, err
		}
		if reply.Snapshot.ID != snapshot.ID || reply.Snapshot.ManifestSHA256 != snapshot.ManifestSHA256 {
			return application.ProjectCopySnapshot{}, domain.ErrInvalidProjectCopy
		}
		return snapshot, nil
	}
	return saveCopySnapshot(tx, binding, snapshot, body, mapping)
}
func readCopyDocuments(tx *gorm.DB, binding application.ProjectCopyBinding) ([]domain.Document, error) {
	var rows []documentRow
	if err := tx.Table("canvas.document").
		Select("id, project_id, name, kind, asset_collection, scope, revision, viewport, schema_version").
		Where("project_id = ? AND NOT is_delete", binding.SourceProjectID).
		Order("id").
		Limit(257).
		Clauses(clause.Locking{Strength: "SHARE"}).
		Scan(&rows).Error; err != nil {
		return nil, fmt.Errorf("freeze project canvases: %w", err)
	}
	if len(rows) > 256 {
		return nil, domain.ErrUnsupportedProjectCopy
	}
	documents := make([]domain.Document, 0, len(rows))
	for _, row := range rows {
		doc, err := loadCopyDocument(tx, row)
		if err != nil {
			return nil, err
		}
		documents = append(documents, doc)
	}

	return documents, nil
}
func saveCopySnapshot(tx *gorm.DB, binding application.ProjectCopyBinding, snapshot application.ProjectCopySnapshot, body, mapping []byte) (application.ProjectCopySnapshot, error) {
	if err := tx.Create(&projectCopySnapshotRow{
		ID:              snapshot.ID,
		JobID:           binding.JobID,
		OrgID:           binding.OrgID,
		SourceProjectID: binding.SourceProjectID,
		TargetProjectID: binding.TargetProjectID,
		ManifestSHA256:  snapshot.ManifestSHA256,
		DocumentCount:   snapshot.Documents,
		Documents:       platformdb.JSONB(body),
		AssetMapping:    platformdb.JSONB(mapping),
	}).Error; err != nil {
		return application.ProjectCopySnapshot{}, fmt.Errorf("persist frozen project canvases: %w", err)
	}
	return snapshot, nil
}

// Copy writes all private target graphs and their exact receipt in one transaction.
// The coordinator must first claim and lock its worker fence in this transaction.
func (s *ProjectCopyStore) Copy(ctx context.Context, actor identityapp.Principal, binding application.ProjectCopyBinding, expected application.ProjectCopySnapshot) (application.ProjectCopyReceipt, error) {
	if s == nil || s.db == nil || binding.Validate() != nil || binding.OrgID != actor.OrgID || expected.ID == uuid.Nil {
		return application.ProjectCopyReceipt{}, domain.ErrInvalidProjectCopy
	}
	tx := s.db.WithContext(ctx)
	if err := s.authorizeCopy(tx, actor, binding.TargetProjectID); err != nil {
		return application.ProjectCopyReceipt{}, err
	}
	intent := CopyIntent{Binding: binding, Snapshot: expected, ActorID: actor.ID, ScopeID: actor.ScopeID}
	var data CopyData
	var err error
	if s.owner != nil {
		data, err = s.owner.CopyCall(ctx, "read_frozen", intent)
	} else {
		data, err = readFrozenCanvases(tx, binding, expected)
	}
	if err != nil {
		return application.ProjectCopyReceipt{}, err
	}
	copied, contentHash, err := application.PrepareProjectCopy(binding, data.Documents, data.Assets)
	if err != nil || contentHash != data.ContentHash {
		return application.ProjectCopyReceipt{}, domain.ErrInvalidProjectCopy
	}
	for _, item := range copied {
		if err := application.ValidateSubjectNodes(ctx, actor, binding.TargetProjectID, item.Document.Nodes, s.copySubjectSources(tx, binding)); err != nil {
			return application.ProjectCopyReceipt{}, err
		}
	}
	if s.targetMedia == nil && len(copied) > 0 {
		return application.ProjectCopyReceipt{}, fmt.Errorf("copy media authorization unavailable")
	}
	for _, item := range copied {
		doc := item.Document
		reader := &Store{db: tx, media: func(database *gorm.DB) application.MediaReader { return s.targetMedia(database, binding) }}
		if err := reader.checkMediaReferences(ctx, tx, actor, binding.TargetProjectID, []domain.Command{{Type: "AddNodes", Nodes: doc.Nodes}}, doc); err != nil {
			return application.ProjectCopyReceipt{}, err
		}
	}
	if s.owner != nil {
		reply, err := s.owner.CopyCall(ctx, "copy", intent)
		if err != nil {
			return application.ProjectCopyReceipt{}, err
		}
		if reply.Receipt.ContentSHA256 != contentHash || reply.Receipt.ManifestSHA256 != expected.ManifestSHA256 || reply.Receipt.Documents != len(copied) {
			return application.ProjectCopyReceipt{}, domain.ErrInvalidProjectCopy
		}
		return reply.Receipt, nil
	}
	return persistCopiedDocuments(tx, actor, binding, expected, copied, contentHash)
}
func readFrozenCanvases(tx *gorm.DB, binding application.ProjectCopyBinding, expected application.ProjectCopySnapshot) (CopyData, error) {
	var row struct {
		ManifestSHA256 string
		DocumentCount  int
		Documents      []byte
		AssetMapping   []byte
	}
	read := tx.Table("canvas.project_copy_snapshot").
		Select("manifest_sha256, document_count, documents, asset_mapping").
		Where("id = ? AND job_id = ? AND org_id = ? AND source_project_id = ? AND target_project_id = ?",
			expected.ID, binding.JobID, binding.OrgID, binding.SourceProjectID, binding.TargetProjectID).
		Scan(&row)
	if read.Error != nil {
		return CopyData{}, fmt.Errorf("read frozen project canvases: %w", read.Error)
	}
	if read.RowsAffected != 1 || row.ManifestSHA256 != expected.ManifestSHA256 || row.DocumentCount != expected.Documents {
		return CopyData{}, domain.ErrInvalidProjectCopy
	}
	var documents []domain.Document
	var assets map[uuid.UUID]uuid.UUID
	if strictCopyJSON(row.Documents, &documents) != nil || strictCopyJSON(row.AssetMapping, &assets) != nil || len(documents) != expected.Documents {
		return CopyData{}, domain.ErrInvalidProjectCopy
	}
	body, err := json.Marshal(documents)
	if err != nil {
		return CopyData{}, err
	}
	mapping, err := json.Marshal(assets)
	if err != nil {
		return CopyData{}, err
	}
	hash := sha256.Sum256(append(append(body, '\n'), mapping...))
	if hex.EncodeToString(hash[:]) != expected.ManifestSHA256 {
		return CopyData{}, domain.ErrInvalidProjectCopy
	}
	_, contentHash, err := application.PrepareProjectCopy(binding, documents, assets)
	if err != nil {
		return CopyData{}, err
	}

	return CopyData{Documents: documents, Assets: assets, ContentHash: contentHash}, nil
}
func persistCopiedDocuments(tx *gorm.DB, actor identityapp.Principal, binding application.ProjectCopyBinding, expected application.ProjectCopySnapshot, copied []domain.ProjectDocumentCopy, contentHash string) (application.ProjectCopyReceipt, error) {
	result := application.ProjectCopyReceipt{ManifestSHA256: expected.ManifestSHA256, ContentSHA256: contentHash, Documents: len(copied)}
	for _, item := range copied {
		result.ClearedOperationBindings += item.ClearedOperationBindings
	}
	var previous struct {
		ContentSHA256            string
		DocumentCount            int
		ClearedOperationBindings int
	}
	replayed := tx.Table("canvas.project_copy_receipt").
		Select("content_sha256, document_count, cleared_operation_bindings").
		Where("snapshot_id = ?", expected.ID).
		Scan(&previous)
	if replayed.Error != nil {
		return application.ProjectCopyReceipt{}, replayed.Error
	}
	if replayed.RowsAffected == 1 {
		if previous.ContentSHA256 != contentHash || previous.DocumentCount != result.Documents || previous.ClearedOperationBindings != result.ClearedOperationBindings {
			return application.ProjectCopyReceipt{}, domain.ErrInvalidProjectCopy
		}
		if err := verifyCopiedDocuments(tx, copied, binding.TargetProjectID); err != nil {
			return application.ProjectCopyReceipt{}, err
		}
		return result, nil
	}

	for _, item := range copied {
		doc := item.Document
		viewport, err := json.Marshal(doc.Viewport)
		if err != nil {
			return application.ProjectCopyReceipt{}, err
		}
		kind, err := domain.ParseDocumentKind(doc.Kind)
		if err != nil {
			return application.ProjectCopyReceipt{}, err
		}
		if err := tx.Create(&copyDocumentInsertRow{
			ID:        doc.ID,
			ProjectID: doc.ProjectID,
			Name:      doc.Name,
			Kind:      kind,
			Scope:     platformdb.JSONB(doc.Scope),
			Revision:  1,
			Viewport:  platformdb.JSONB(viewport),
		}).Error; err != nil {
			return application.ProjectCopyReceipt{}, fmt.Errorf("insert unpublished canvas: %w", err)
		}
		if err := saveGraph(tx, domain.Document{}, doc); err != nil {
			return application.ProjectCopyReceipt{}, fmt.Errorf("insert unpublished graph: %w", err)
		}
		inputs := []domain.InputSnapshot{}
		for _, node := range doc.Nodes {
			if node.Config.Subject != nil {
				inputs = append(inputs, domain.InputSnapshot{NodeID: node.ID, Revision: node.InputRevision, Subject: node.Config.Subject, Title: node.Title})
			}
			if domain.IsDraft(node) {
				effective, err := domain.GenerationInput(doc, node)
				if err != nil {
					return application.ProjectCopyReceipt{}, err
				}
				inputs = append(inputs, domain.InputSnapshot{NodeID: node.ID, Revision: node.InputRevision, Draft: effective})
			}
		}
		if err := saveInputs(tx, actor.ID, inputs); err != nil {
			return application.ProjectCopyReceipt{}, err
		}
	}
	if err := tx.Create(&projectCopyReceiptRow{
		SnapshotID:               expected.ID,
		ContentSHA256:            result.ContentSHA256,
		DocumentCount:            result.Documents,
		ClearedOperationBindings: result.ClearedOperationBindings,
	}).Error; err != nil {
		return application.ProjectCopyReceipt{}, fmt.Errorf("persist copied canvas receipt: %w", err)
	}
	return result, nil
}

// Cleanup hides only graphs already bound to this immutable private snapshot.
// It does not remove media or alter source documents.
func (s *ProjectCopyStore) Cleanup(ctx context.Context, actor identityapp.Principal, binding application.ProjectCopyBinding, snapshot application.ProjectCopySnapshot) error {
	if s == nil || s.db == nil || binding.Validate() != nil || binding.OrgID != actor.OrgID {
		return domain.ErrInvalidProjectCopy
	}
	tx := s.db.WithContext(ctx)
	if err := s.authorizeCopy(tx, actor, binding.TargetProjectID); err != nil {
		return err
	}
	if s.owner != nil {
		_, err := s.owner.CopyCall(ctx, "cleanup", CopyIntent{Binding: binding, Snapshot: snapshot, ActorID: actor.ID, ScopeID: actor.ScopeID})
		return err
	}
	return cleanupFrozenCanvases(tx, binding, snapshot)
}
func cleanupFrozenCanvases(tx *gorm.DB, binding application.ProjectCopyBinding, snapshot application.ProjectCopySnapshot) error {
	var frozen struct{ Documents, AssetMapping []byte }
	read := tx.Table("canvas.project_copy_snapshot").
		Select("documents, asset_mapping").
		Where("id = ? AND job_id = ? AND org_id = ? AND source_project_id = ? AND target_project_id = ? AND manifest_sha256 = ? AND document_count = ?",
			snapshot.ID, binding.JobID, binding.OrgID, binding.SourceProjectID, binding.TargetProjectID, snapshot.ManifestSHA256, snapshot.Documents).
		Scan(&frozen)
	if read.Error != nil {
		return read.Error
	}
	if read.RowsAffected != 1 {
		return domain.ErrInvalidProjectCopy
	}
	var documents []domain.Document
	var assets map[uuid.UUID]uuid.UUID
	if strictCopyJSON(frozen.Documents, &documents) != nil || strictCopyJSON(frozen.AssetMapping, &assets) != nil || len(documents) != snapshot.Documents {
		return domain.ErrInvalidProjectCopy
	}
	body, err := json.Marshal(documents)
	if err != nil {
		return err
	}
	mapping, err := json.Marshal(assets)
	if err != nil {
		return err
	}
	hash := sha256.Sum256(append(append(body, '\n'), mapping...))
	if hex.EncodeToString(hash[:]) != snapshot.ManifestSHA256 {
		return domain.ErrInvalidProjectCopy
	}
	copied, _, err := application.PrepareProjectCopy(binding, documents, assets)
	if err != nil {
		return err
	}
	for _, document := range copied {
		if err := tx.Table("canvas.document").
			Where("id = ? AND project_id = ? AND NOT is_delete", document.Document.ID, binding.TargetProjectID).
			Updates(map[string]any{"is_delete": true, "update_time": gorm.Expr("statement_timestamp()")}).Error; err != nil {
			return err
		}
	}
	return nil
}

// NewScopedProjectCopyStore preserves the coordinator transaction and scope authority.
func NewScopedProjectCopyStore(tx *gorm.DB, source MediaReaderFactory, target CopyMediaReaderFactory, project ProjectAccessFactory) *ProjectCopyStore {
	return &ProjectCopyStore{db: tx, sourceMedia: source, targetMedia: target, projectAuthority: projectAuthority{project: project}}
}
