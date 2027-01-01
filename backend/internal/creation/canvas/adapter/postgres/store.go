// Package postgres persists project-authorized canvas documents and replay receipts.
package postgres

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"reflect"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgconn"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
	platformdb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/db"
)

type createDocumentRow struct {
	ID        uuid.UUID        `gorm:"column:id"`
	ProjectID uuid.UUID        `gorm:"column:project_id"`
	Name      string           `gorm:"column:name"`
	Kind      string           `gorm:"column:kind"`
	Scope     platformdb.JSONB `gorm:"column:scope"`
	Viewport  platformdb.JSONB `gorm:"column:viewport"`
}

func (createDocumentRow) TableName() string { return "canvas.document" }

type canvasNodeUpsertRow struct {
	ID             uuid.UUID        `gorm:"column:id"`
	DocumentID     uuid.UUID        `gorm:"column:document_id"`
	Title          string           `gorm:"column:title"`
	NodeType       string           `gorm:"column:node_type"`
	NodeAction     string           `gorm:"column:node_action"`
	RefType        *string          `gorm:"column:ref_type"`
	RefID          *uuid.UUID       `gorm:"column:ref_id"`
	Config         platformdb.JSONB `gorm:"column:config"`
	X              float64          `gorm:"column:x"`
	Y              float64          `gorm:"column:y"`
	Width          *float64         `gorm:"column:width"`
	Height         *float64         `gorm:"column:height"`
	ParentID       *uuid.UUID       `gorm:"column:parent_id"`
	ZIndex         int32            `gorm:"column:z_index"`
	InputRevision  *int64           `gorm:"column:input_revision"`
	ContentVersion int64            `gorm:"column:content_version"`
}

func (canvasNodeUpsertRow) TableName() string { return "canvas.node" }

type canvasEdgeUpsertRow struct {
	ID           uuid.UUID         `gorm:"column:id"`
	DocumentID   uuid.UUID         `gorm:"column:document_id"`
	EdgeType     string            `gorm:"column:edge_type"`
	SourceNodeID uuid.UUID         `gorm:"column:source_node_id"`
	TargetNodeID uuid.UUID         `gorm:"column:target_node_id"`
	Binding      *platformdb.JSONB `gorm:"column:binding"`
}

func (canvasEdgeUpsertRow) TableName() string { return "canvas.edge" }

// lockIdempotencyReplay uses PostgreSQL-only pg_advisory_xact_lock that cannot be expressed with GORM query builders.
func lockIdempotencyReplay(tx *gorm.DB, key string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(69360, hashtext(?))`, key).Error
}

func nullableStringPtr(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func nullableJSONBPtr(raw json.RawMessage) *platformdb.JSONB {
	if len(raw) == 0 {
		return nil
	}
	v := platformdb.JSONB(raw)
	return &v
}

// Store owns database transactions and current project access checks.
type Store struct {
	projection ProductionReader
	projectAuthority
	db           *gorm.DB
	media        MediaReaderFactory
	draftSources DraftSourcesFactory
	independent  bool
}

// MediaReaderFactory binds the media application query to the canvas transaction.
type MediaReaderFactory func(*gorm.DB) application.MediaReader

// NewStore injects an existing migration-managed database connection.
func NewStore(database *gorm.DB, media MediaReaderFactory) *Store {
	return &Store{db: database, media: media}
}

func documentProject(tx *gorm.DB, id uuid.UUID) (uuid.UUID, error) {
	if access, ok := application.ReadAccessAdmission(tx.Statement.Context); ok && access.DocumentID != id {
		return uuid.Nil, identityapp.ErrForbidden
	}
	var row struct{ ProjectID uuid.UUID }
	err := tx.Table("canvas.document").Select("project_id").Where("id = ? AND NOT is_delete", id).Take(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return uuid.Nil, application.ErrNotFound
	}
	return row.ProjectID, err
}

// List reads document summaries after rechecking organization and project access.
func (s *Store) List(ctx context.Context, a identityapp.Principal, p uuid.UUID) ([]domain.Document, error) {
	items := make([]domain.Document, 0)
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		writable, err := s.readAuthority(tx, a, p)
		if err != nil {
			return err
		}
		presentation, err := s.presentation(tx, a, p)
		if err != nil {
			return err
		}
		var rows []documentRow
		if err := tx.Table("canvas.document AS d").
			Select("id, project_id, name, kind, asset_collection, scope, revision, viewport, operation_version, schema_version").
			Where("project_id = ? AND NOT is_delete", p).
			Where("d.id <> ? OR "+hasCanvasContent, application.MediaContainerRootID(p)).
			Order("update_time DESC, id").
			Scan(&rows).Error; err != nil {
			return err
		}
		for _, row := range rows {
			d, err := row.document()
			if err != nil {
				return err
			}
			d.Writable = writable && d.SchemaVersion == application.SchemaVersion
			if d.SchemaVersion != application.SchemaVersion {
				d.ReadOnlyReason = "schema_unsupported"
			}
			if d.ID == presentation.MainCanvasID {
				d.Name = presentation.Name
			}
			items = append(items, d)
		}
		return nil
	})
	return items, err
}

// Hide only untouched registration placeholders. Keep older roots that users
// edited, as well as imported graphs whose initial revision already has nodes.
const hasCanvasContent = `d.revision>1 OR EXISTS (
 SELECT 1 FROM canvas.node n WHERE n.document_id=d.id AND NOT n.is_delete)`

// Get reads one complete live graph under a document lock.
func (s *Store) Get(ctx context.Context, a identityapp.Principal, id uuid.UUID) (domain.Document, error) {
	var doc domain.Document
	var err error
	// A save can commit after the first lookup establishes the snapshot.
	// Retry the entire authorized read, never only its final locking query.
	for range 3 {
		doc = domain.Document{}
		err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			p, err := documentProject(tx, id)
			if err != nil {
				return err
			}
			writable, accessErr := s.readAuthority(tx, a, p)
			if accessErr != nil {
				return accessErr
			}
			doc, err = load(tx, id, false)
			doc.Writable = writable && doc.ReadOnlyReason == ""
			if err != nil {
				return err
			}
			presentation, err := s.presentation(tx, a, p)
			if err != nil {
				return err
			}
			if !writable && doc.ReadOnlyReason == "" {
				doc.ReadOnlyReason = "scope_read_only"
				if presentation.Archived {
					doc.ReadOnlyReason = "project_archived"
				}
			}
			if id == presentation.MainCanvasID {
				doc.Name = presentation.Name
			}
			return err
		}, &sql.TxOptions{Isolation: sql.LevelRepeatableRead})
		var serialization *pgconn.PgError
		if !errors.As(err, &serialization) || serialization.Code != "40001" {
			if err == nil {
				err = application.ValidateSnapshotCapacity(doc)
			}
			return doc, err
		}
		if err := ctx.Err(); err != nil {
			return domain.Document{}, err
		}
	}
	return domain.Document{}, err
}

// Create commits a document and a durable actor/key response in the same transaction.
func (s *Store) Create(ctx context.Context, a identityapp.Principal, p uuid.UUID, key string, input application.CreateInput) (domain.Document, error) {
	var doc domain.Document
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := s.authorize(tx, a, p, true); err != nil {
			return err
		}
		body, err := json.Marshal(input)
		if err != nil {
			return err
		}
		hash := requestHash("create/"+p.String(), body)
		replayed, err := replay(tx, a.ID, key, hash, &doc)
		if err != nil || replayed {
			return err
		}
		doc = domain.Document{Kind: input.Kind, SchemaVersion: application.SchemaVersion, OperationVersion: application.OperationVersion, Writable: true, ID: uuid.New(), ProjectID: p, Name: input.Name, Scope: input.Scope, Revision: 1, Viewport: domain.Viewport{Zoom: 1}, Nodes: []domain.Node{}, Edges: []domain.Edge{}}
		viewport, _ := json.Marshal(doc.Viewport)
		kind, err := domain.ParseDocumentKind(doc.Kind)
		if err != nil {
			return err
		}
		if err := tx.Create(&createDocumentRow{
			ID:        doc.ID,
			ProjectID: p,
			Name:      doc.Name,
			Kind:      kind,
			Scope:     platformdb.JSONB(doc.Scope),
			Viewport:  platformdb.JSONB(viewport),
		}).Error; err != nil {
			return err
		}
		if err := changed(tx, a, doc.ID, p, 1); err != nil {
			return err
		}
		return receipt(tx, a.ID, key, hash, 201, doc)
	})
	if err == nil {
		doc.Writable = true
	}
	return doc, err
}

type documentRow struct {
	AssetCollection  string
	Kind             string
	SchemaVersion    int
	OperationVersion int
	ID               uuid.UUID
	ProjectID        uuid.UUID
	Name             string
	Scope            []byte
	Revision         int64
	Viewport         []byte
}

func (r documentRow) document() (domain.Document, error) {
	kind, err := domain.ParseDocumentKind(r.Kind)
	if err != nil {
		return domain.Document{}, err
	}
	// Ordinary canvases omit the legacy-internal field to preserve frozen hashes.
	if kind == "canvas" {
		kind = ""
	}
	collection := r.AssetCollection
	if collection == "current" {
		collection = ""
	}
	d := domain.Document{AssetCollection: collection, Kind: kind, SchemaVersion: r.SchemaVersion, OperationVersion: r.OperationVersion, ID: r.ID, ProjectID: r.ProjectID, Name: r.Name, Scope: json.RawMessage(r.Scope), Revision: r.Revision, Nodes: []domain.Node{}, Edges: []domain.Edge{}}
	if err := json.Unmarshal(r.Viewport, &d.Viewport); err != nil {
		return domain.Document{}, err
	}
	if d.Viewport.Zoom == 0 {
		d.Viewport.Zoom = 1
	}
	return d, nil
}
func loadHeader(tx *gorm.DB, id uuid.UUID, write bool) (domain.Document, error) {
	var row documentRow
	strength := "SHARE"
	if write {
		strength = "UPDATE"
	}
	r := tx.Table("canvas.document").
		Select("id, project_id, name, kind, asset_collection, scope, revision, viewport, operation_version, schema_version").
		Where("id = ? AND NOT is_delete", id).
		Clauses(clause.Locking{Strength: strength}).
		Scan(&row)
	if r.Error != nil {
		return domain.Document{}, r.Error
	}
	if r.RowsAffected != 1 {
		return domain.Document{}, application.ErrNotFound
	}
	return row.document()
}

func load(tx *gorm.DB, id uuid.UUID, write bool) (domain.Document, error) {
	doc, err := loadHeader(tx, id, write)
	if err != nil {
		return doc, err
	}
	if err := loadGraphRows(tx, &doc); err != nil {
		var configErr graphNodeConfigError
		if errors.As(err, &configErr) {
			return doc, configErr.error
		}
		return doc, err
	}
	if doc.SchemaVersion != application.SchemaVersion {
		doc.ReadOnlyReason = "schema_unsupported"
	} else if err := domain.ValidateGraph(doc); err != nil {
		doc.ReadOnlyReason = "graph_read_only"
	}
	return doc, nil
}

type graphNodeConfigError struct{ error }

func (e graphNodeConfigError) Unwrap() error { return e.error }

// loadGraphRows populates the live graph under the caller's document lock.
func loadGraphRows(tx *gorm.DB, doc *domain.Document) error {
	var nodes []nodeRow
	if err := tx.Table("canvas.node").
		Select("id, title, node_type, node_action, ref_type, ref_id, config, x, y, width, height, parent_id, z_index, last_operation_id, COALESCE(input_revision, 0) AS input_revision, content_version").
		Where("document_id = ? AND NOT is_delete", doc.ID).
		Order("id").
		Scan(&nodes).Error; err != nil {
		return err
	}
	if err := appendNodes(doc, nodes); err != nil {
		return err
	}
	if err := tx.Table("canvas.edge").
		Select("id, edge_type, source_node_id, target_node_id, role, binding").
		Where("document_id = ? AND NOT is_delete", doc.ID).
		Order("id").
		Scan(&doc.Edges).Error; err != nil {
		return err
	}
	return nil
}

func appendNodes(doc *domain.Document, nodes []nodeRow) error {
	for _, r := range nodes {
		n := domain.Node{ID: r.ID, ContentVersion: r.ContentVersion, InputRevision: r.InputRevision, Title: r.Title, NodeType: r.NodeType, NodeAction: r.NodeAction, X: r.X, Y: r.Y, Width: r.Width, Height: r.Height, RefType: r.RefType, RefID: r.RefID, ParentID: r.ParentID, LastOperationID: r.LastOperationID, ZIndex: r.ZIndex}
		if err := json.Unmarshal(r.Config, &n.Config); err != nil {
			return graphNodeConfigError{err}
		}
		doc.Nodes = append(doc.Nodes, n)
	}
	return nil
}

type nodeRow struct {
	ContentVersion  int64
	InputRevision   int64
	ID              uuid.UUID
	Title           string
	NodeType        string
	NodeAction      string
	RefType         string
	RefID           *uuid.UUID
	Config          []byte
	X               float64
	Y               float64
	Width           *float64
	Height          *float64
	ParentID        *uuid.UUID
	ZIndex          int32
	LastOperationID *uuid.UUID
}

func saveGraph(tx *gorm.DB, before, after domain.Document) error {
	return saveGraphWithRestoration(tx, before, after, false)
}

// A JSON round trip compacts RawMessage values such as rich text and port
// bindings. PostgreSQL returns them with whitespace. Compare the whole row
// after encoding so a layout edit cannot rewrite thousands of unchanged rows.
func sameStoredRow[T domain.Node | domain.Edge](before, after T) bool {
	if reflect.DeepEqual(before, after) {
		return true
	}
	left, err := json.Marshal(before)
	if err != nil {
		return false
	}
	right, err := json.Marshal(after)
	return err == nil && bytes.Equal(left, right)
}

// restore is allowed only after proving a server-owned inverse or historical
// snapshot. Ordinary creates may never reuse a tombstoned business identity.
func saveGraphWithRestoration(tx *gorm.DB, before, after domain.Document, restore bool) error {
	if err := application.ValidateSnapshotCapacity(after); err != nil {
		return err
	}
	if err := domain.ValidateDocumentCapacity(after); err != nil {
		return err
	}
	previousNodes := make(map[uuid.UUID]domain.Node, len(before.Nodes))
	for _, n := range before.Nodes {
		previousNodes[n.ID] = n
	}
	previousEdges := make(map[uuid.UUID]domain.Edge, len(before.Edges))
	for _, e := range before.Edges {
		previousEdges[e.ID] = e
	}
	keptNodes := make(map[uuid.UUID]struct{}, len(after.Nodes))
	for _, n := range after.Nodes {
		keptNodes[n.ID] = struct{}{}
	}
	for _, n := range before.Nodes {
		if _, found := keptNodes[n.ID]; !found {
			if err := tx.Table("canvas.node").
				Where("id = ? AND document_id = ?", n.ID, after.ID).
				Updates(map[string]any{"is_delete": true, "update_time": gorm.Expr("now()")}).Error; err != nil {
				return err
			}
		}
	}
	for _, n := range after.Nodes {
		if previous, exists := previousNodes[n.ID]; exists && sameStoredRow(previous, n) {
			continue
		}
		if (n.NodeAction != domain.NodeActionResource && n.NodeAction != domain.NodeActionTool && !domain.IsDraft(n)) || n.LastOperationID != nil {
			continue
		}
		config, err := json.Marshal(n.Config)
		if err != nil {
			return err
		}
		var inputRevision *int64
		if n.InputRevision > 0 {
			rev := n.InputRevision
			inputRevision = &rev
		}
		previous, existed := previousNodes[n.ID]
		r := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"title":           gorm.Expr("excluded.title"),
				"config":          gorm.Expr("excluded.config"),
				"ref_type":        gorm.Expr("excluded.ref_type"),
				"ref_id":          gorm.Expr("excluded.ref_id"),
				"content_version": gorm.Expr("excluded.content_version"),
				"x":               gorm.Expr("excluded.x"),
				"y":               gorm.Expr("excluded.y"),
				"width":           gorm.Expr("excluded.width"),
				"height":          gorm.Expr("excluded.height"),
				"parent_id":       gorm.Expr("excluded.parent_id"),
				"z_index":         gorm.Expr("excluded.z_index"),
				"input_revision":  gorm.Expr("excluded.input_revision"),
				"is_delete":       false,
				"update_time":     gorm.Expr("now()"),
			}),
			Where: clause.Where{Exprs: []clause.Expression{
				clause.Expr{
					SQL:  `canvas.node.document_id=excluded.document_id AND canvas.node.node_type=excluded.node_type AND canvas.node.node_action=excluded.node_action AND canvas.node.node_action IN ('resource','tool','generate') AND (canvas.node.ref_type IS NOT DISTINCT FROM excluded.ref_type AND canvas.node.ref_id IS NOT DISTINCT FROM excluded.ref_id OR (? AND canvas.node.ref_type IS NOT DISTINCT FROM ? AND canvas.node.ref_id IS NOT DISTINCT FROM ?) OR (? AND canvas.node.is_delete)) AND canvas.node.last_operation_id IS NULL`,
					Vars: []any{existed, nullableText(previous.RefType), previous.RefID, restore},
				},
			}},
		}).Create(&canvasNodeUpsertRow{
			ID:             n.ID,
			DocumentID:     after.ID,
			Title:          n.Title,
			NodeType:       n.NodeType,
			NodeAction:     n.NodeAction,
			RefType:        nullableStringPtr(n.RefType),
			RefID:          n.RefID,
			Config:         platformdb.JSONB(config),
			X:              n.X,
			Y:              n.Y,
			Width:          n.Width,
			Height:         n.Height,
			ParentID:       n.ParentID,
			ZIndex:         n.ZIndex,
			InputRevision:  inputRevision,
			ContentVersion: max(n.ContentVersion, 1),
		})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return &identityConflict{ID: n.ID}
		}
	}
	keptEdges := make(map[uuid.UUID]struct{}, len(after.Edges))
	for _, e := range after.Edges {
		keptEdges[e.ID] = struct{}{}
	}
	for _, e := range before.Edges {
		if _, found := keptEdges[e.ID]; !found {
			if err := tx.Table("canvas.edge").
				Where("id = ? AND document_id = ?", e.ID, after.ID).
				Updates(map[string]any{"is_delete": true, "update_time": gorm.Expr("now()")}).Error; err != nil {
				return err
			}
		}
	}
	for _, e := range after.Edges {
		if previous, exists := previousEdges[e.ID]; exists && sameStoredRow(previous, e) {
			continue
		}
		if e.EdgeType != "annotation" {
			continue
		}
		previous, existed := previousEdges[e.ID]
		r := tx.Clauses(clause.OnConflict{
			Columns: []clause.Column{{Name: "id"}},
			DoUpdates: clause.Assignments(map[string]any{
				"source_node_id": gorm.Expr("excluded.source_node_id"),
				"target_node_id": gorm.Expr("excluded.target_node_id"),
				"binding":        gorm.Expr("excluded.binding"),
				"is_delete":      false,
				"update_time":    gorm.Expr("now()"),
			}),
			Where: clause.Where{Exprs: []clause.Expression{
				clause.Expr{
					SQL:  `canvas.edge.document_id=excluded.document_id AND canvas.edge.edge_type='annotation' AND canvas.edge.role IS NULL AND (canvas.edge.binding IS NULL OR (? AND canvas.edge.binding IS NOT DISTINCT FROM ?::jsonb) OR (? AND canvas.edge.is_delete))`,
					Vars: []any{existed, nullableJSONBPtr(previous.Binding), restore},
				},
			}},
		}).Create(&canvasEdgeUpsertRow{
			ID:           e.ID,
			DocumentID:   after.ID,
			EdgeType:     e.EdgeType,
			SourceNodeID: e.SourceNodeID,
			TargetNodeID: e.TargetNodeID,
			Binding:      nullableJSONBPtr(e.Binding),
		})
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return &identityConflict{ID: e.ID, Edge: true}
		}
	}
	viewport, err := json.Marshal(after.Viewport)
	if err != nil {
		return err
	}
	return tx.Table("canvas.document").
		Where("id = ?", after.ID).
		Updates(map[string]any{
			"revision":    after.Revision,
			"viewport":    platformdb.JSONB(viewport),
			"update_time": gorm.Expr("now()"),
		}).Error
}
func requestHash(route string, body []byte) string {
	hash := sha256.Sum256(append([]byte(route+"\x00"), body...))
	return hex.EncodeToString(hash[:])
}
func replay(tx *gorm.DB, actor uuid.UUID, key, hash string, out any) (bool, error) {
	if err := lockIdempotencyReplay(tx, actor.String()+":"+key); err != nil {
		return false, err
	}
	var row struct {
		RequestHash  string
		ResponseBody []byte
	}
	r := tx.Table("infra.idempotency_record").
		Select("request_hash, response_body").
		Where("actor_id = ? AND idem_key = ? AND NOT is_delete AND expires_at > now()", actor, key).
		Scan(&row)
	if r.Error != nil {
		return false, r.Error
	}
	if r.RowsAffected == 0 {
		return false, nil
	}
	if row.RequestHash != hash {
		return false, application.ErrIdempotencyConflict
	}
	return true, json.Unmarshal(row.ResponseBody, out)
}
func receipt(tx *gorm.DB, actor uuid.UUID, key, hash string, status int, response any) error {
	body, err := json.Marshal(response)
	if err != nil {
		return err
	}
	return tx.Table("infra.idempotency_record").Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "service_owner"}, {Name: "actor_id"}, {Name: "idem_key"}},
		DoUpdates: clause.Assignments(map[string]any{
			"request_hash":  gorm.Expr("excluded.request_hash"),
			"status_code":   gorm.Expr("excluded.status_code"),
			"response_body": gorm.Expr("excluded.response_body"),
			"expires_at":    gorm.Expr("excluded.expires_at"),
			"is_delete":     false,
			"update_time":   gorm.Expr("now()"),
		}),
	}).Create(map[string]any{
		"id":            uuid.New(),
		"actor_id":      actor,
		"idem_key":      key,
		"request_hash":  hash,
		"status_code":   status,
		"response_body": platformdb.JSONB(body),
		"expires_at":    gorm.Expr("now() + interval '24 hours'"),
	}).Error
}
func changed(tx *gorm.DB, a identityapp.Principal, id, p uuid.UUID, revision int64) error {
	return documentChanged(tx, a, id, p, revision, false)
}

func documentChanged(tx *gorm.DB, a identityapp.Principal, id, p uuid.UUID, revision int64, projectContent bool) error {
	eventID, err := uuid.NewV7()
	if err != nil {
		return err
	}
	payload, err := json.Marshal(map[string]any{"event_id": eventID, "event_type": "glowloom.canvas.document_changed", "occurred_at": time.Now().UTC(), "org_id": a.OrgID, "project_id": p, "actor": map[string]any{"kind": "user", "id": a.ID}, "aggregate": map[string]any{"type": "canvas_document", "id": id, "revision": revision}, "data": map[string]any{"document_id": id, "revision": revision, "project_content_changed": projectContent}})
	if err != nil {
		return err
	}
	return tx.Create(&infraOutboxRow{
		ID:           eventID,
		Topic:        "glowloom.canvas.document_changed",
		PartitionKey: p.String(),
		Payload:      platformdb.JSONB(payload),
	}).Error
}

func nullableText(s string) any {
	if s == "" {
		return nil
	}
	return s
}

type identityConflict struct {
	ID   uuid.UUID
	Edge bool
}

func (e *identityConflict) Error() string { return "canvas identity unavailable" }
func (e *identityConflict) Unwrap() error { return application.ErrNotFound }
func (s *Store) checkMediaReferences(ctx context.Context, tx *gorm.DB, a identityapp.Principal, p uuid.UUID, commands []domain.Command, document domain.Document) error {
	checked := make(map[uuid.UUID]mediaapp.AssetSummary)
	mediaKindMatches := func(actual, expected string) bool {
		if expected != "" {
			return actual == expected
		}
		return actual == "image" || actual == "video" || actual == "audio"
	}
	check := func(id uuid.UUID, kind string, index int) error {
		if previous, ok := checked[id]; ok {
			if !mediaKindMatches(previous.Kind, kind) {
				return &domain.CommandError{Index: index, Cause: domain.ErrInvalidCommand}
			}
			return nil
		}
		if s.media == nil {
			return fmt.Errorf("media query not configured")
		}
		asset, err := s.media(tx).Reference(ctx, a, p, id)
		if err != nil {
			return &domain.CommandError{Index: index, Cause: err}
		}
		if !mediaKindMatches(asset.Kind, kind) {
			return &domain.CommandError{Index: index, Cause: domain.ErrInvalidCommand}
		}
		checked[id] = asset
		return nil
	}
	checkTimeline := func(config *domain.TimelineConfig, index int, targetID uuid.UUID) error {
		if config == nil {
			return nil
		}
		for _, id := range config.ImportedAssets {
			if err := check(id, "", index); err != nil {
				return err
			}
		}
		for _, clip := range config.Clips {
			assetID := clip.AssetID
			if assetID == nil && clip.NodeID != nil {
				for _, node := range document.Nodes {
					if node.ID == *clip.NodeID {
						assetID = node.RefID
						break
					}
				}
			}
			if assetID != nil {
				if err := check(*assetID, clip.Kind, index); err != nil {
					return err
				}
				if clip.NodeID != nil {
					for _, edge := range document.Edges {
						if edge.SourceNodeID == *clip.NodeID && edge.TargetNodeID == targetID && edge.EdgeType == "annotation" && edge.Role == "" && len(edge.Binding) == 0 {
							if err := domain.ValidateTimelineSourceDuration(clip, checked[*assetID].DurationMS); err != nil {
								return &domain.CommandError{Index: index, Cause: err}
							}
							break
						}
					}
				}
			}
		}
		return nil
	}
	checkDirector := func(config *domain.DirectorConfig, index int) error {
		if config == nil {
			return nil
		}
		for _, scene := range domain.DirectorScenes(*config) {
			config := &scene
			if config.Cover != nil {
				if err := check(config.Cover.AssetID, "image", index); err != nil {
					return err
				}
			}
			for _, shot := range config.Shots {
				for _, screenshot := range shot.Screenshots {
					kind := screenshot.Kind
					if kind == "" {
						kind = "image"
					}
					if err := check(screenshot.AssetID, kind, index); err != nil {
						return err
					}
				}
			}
			if config.Panorama != nil {
				if err := check(config.Panorama.AssetID, "image", index); err != nil {
					return err
				}
			}
			for _, object := range config.Objects {
				assetID := object.AssetID
				if assetID == nil && object.SourceNodeID != nil {
					for _, node := range document.Nodes {
						if node.ID == *object.SourceNodeID {
							assetID = node.RefID
							break
						}
					}
				}
				if assetID == nil {
					continue
				}
				kind := "model"
				if object.Kind == "billboard" {
					kind = "image"
				}
				if err := check(*assetID, kind, index); err != nil {
					return err
				}
			}
		}
		return nil
	}
	checkGeneration := func(config *domain.GenerationConfig, index int) error {
		if config == nil {
			return nil
		}
		for _, input := range config.Inputs {
			if s.media == nil {
				return fmt.Errorf("media query not configured")
			}
			asset, err := s.media(tx).Reference(ctx, a, p, input.MediaAssetID)
			if err != nil {
				return &domain.CommandError{Index: index, Cause: err}
			}
			if asset.Kind != "image" && asset.Kind != "video" && asset.Kind != "audio" {
				return &domain.CommandError{Index: index, Cause: domain.ErrInvalidCommand}
			}
		}
		return nil
	}
	checkSubject := func(config *domain.SubjectConfig, index int) error {
		if config == nil || config.Local == nil {
			return nil
		}
		for _, media := range config.Local.Media() {
			if media.BindingID != nil {
				continue
			}
			if err := check(media.AssetID, media.Kind, index); err != nil {
				return err
			}
			if checked[media.AssetID].Revision != media.AssetRevision {
				return &domain.CommandError{Index: index, Cause: domain.ErrInvalidCommand}
			}
			if media.SourceNodeID != nil {
				if err := domain.ValidateSubjectSourceDuration(media.Kind, checked[media.AssetID].DurationMS); err != nil {
					return &domain.CommandError{Index: index, Cause: err}
				}
			}
		}
		return nil
	}
	for index, c := range commands {
		if c.Config != nil {
			if err := checkSubject(c.Config.Subject, index); err != nil {
				return err
			}
			if err := checkGeneration(c.Config.Generation, index); err != nil {
				return err
			}
			if err := checkDirector(c.Config.Director, index); err != nil {
				return err
			}
			if err := checkTimeline(c.Config.Timeline, index, c.ID); err != nil {
				return err
			}
		}
		for _, n := range c.Nodes {
			if err := checkSubject(n.Config.Subject, index); err != nil {
				return err
			}
			if editor := n.Config.Editor; editor != nil {
				for _, ref := range editor.Files {
					kind := n.NodeType
					if kind == "image_generation" {
						kind = "image"
					}
					if kind == "video_generation" {
						kind = "video"
					}
					if ref.Purpose == "LAST_FRAME" || ref.Purpose == "REFERENCE" {
						kind = "image"
					}
					if err := check(ref.FileID, kind, index); err != nil {
						return err
					}
				}
			}
			if err := checkGeneration(n.Config.Generation, index); err != nil {
				return err
			}
			if err := checkDirector(n.Config.Director, index); err != nil {
				return err
			}
			if err := checkTimeline(n.Config.Timeline, index, n.ID); err != nil {
				return err
			}
			if n.RefType != domain.RefTypeMediaAsset || n.RefID == nil {
				continue
			}
			kind := n.NodeType
			if kind == "image_generation" {
				kind = "image"
			}
			if kind == "video_generation" {
				kind = "video"
			}
			if err := check(*n.RefID, kind, index); err != nil {
				return err
			}
		}
	}
	return nil
}

// Rename keeps document metadata in the same revision, log, event and receipt transaction.
func (s *Store) Rename(ctx context.Context, a identityapp.Principal, id uuid.UUID, key string, input application.RenameInput) (domain.Document, error) {
	var result domain.Document
	err := s.mutateDocument(ctx, a, id, key, input.ExpectedRevision, "rename", input, input.Name, false, &result)
	return result, err
}

// Delete retains rows for recovery while making the entire graph inaccessible.
func (s *Store) Delete(ctx context.Context, a identityapp.Principal, id uuid.UUID, key string, input application.DeleteInput) (application.DeleteResult, error) {
	var result application.DeleteResult
	err := s.mutateDocument(ctx, a, id, key, input.ExpectedRevision, "delete", input, "", true, &result)
	return result, err
}
func (s *Store) mutateDocument(ctx context.Context, a identityapp.Principal, id uuid.UUID, key string, expected int64, kind string, input any, name string, remove bool, result any) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var row struct{ ProjectID uuid.UUID }
		r := tx.Table("canvas.document").Select("project_id").Where("id = ?", id).Scan(&row)
		if r.Error != nil {
			return r.Error
		}
		if r.RowsAffected != 1 {
			return application.ErrNotFound
		}
		if err := s.authorize(tx, a, row.ProjectID, true); err != nil {
			return err
		}
		body, err := json.Marshal(input)
		if err != nil {
			return err
		}
		hash := requestHash(kind+"/"+id.String(), body)
		replayed, err := replay(tx, a.ID, key, hash, result)
		if err != nil || replayed {
			return err
		}
		presentation, err := s.presentation(tx, a, row.ProjectID)
		if err != nil {
			return err
		}
		if presentation.MainCanvasID == id {
			if remove {
				return application.ErrMainCanvasRequired
			}
			return application.ErrMainCanvasManagedByProject
		}
		doc, err := load(tx, id, true)
		if err != nil {
			return err
		}
		if doc.ReadOnlyReason != "" {
			return domain.ErrGraphReadOnly
		}
		if doc.Revision != expected {
			return &application.RevisionConflict{CurrentRevision: doc.Revision}
		}
		if !remove {
			collaboration, err := loadYjsRow(tx, id, false)
			if err != nil {
				return err
			}
			if collaboration.DocumentID != uuid.Nil {
				var admitted bool
				if err := tx.Table("(SELECT 1) AS _").
					Select("COALESCE(current_setting('glowloom.yjs_document_id', true), '') = ?", id.String()).
					Scan(&admitted).Error; err != nil {
					return err
				}
				if !admitted {
					return application.ErrYjsNotEnabled
				}
			}
		}
		if doc.Revision == math.MaxInt64 {
			return domain.ErrInvalidCommand
		}
		doc.Revision++
		if remove {
			// Lifecycle deletion is authorized under the same locked revision. It
			// makes the room inaccessible; it does not edit shared graph content.
			if err := setYjsDocumentID(tx, id); err != nil {
				return err
			}
			if err := tx.Table("canvas.document").
				Where("id = ?", id).
				Updates(map[string]any{"is_delete": true, "revision": doc.Revision, "update_time": gorm.Expr("now()")}).Error; err != nil {
				return err
			}
			*result.(*application.DeleteResult) = application.DeleteResult{ID: id, Revision: doc.Revision, Deleted: true}
		} else {
			doc.Name = name
			if err := setYjsDocumentID(tx, id); err != nil {
				return err
			}
			if err := tx.Table("canvas.document").
				Where("id = ?", id).
				Updates(map[string]any{"name": name, "revision": doc.Revision, "update_time": gorm.Expr("now()")}).Error; err != nil {
				return err
			}
			*result.(*domain.Document) = doc
		}
		log, err := json.Marshal(projectionLog{System: kind, Name: name, OriginalBase: doc.Revision - 1, Operations: []domain.Operation{}, Effects: []domain.Effect{}, Touches: []domain.FieldChange{}, MediaReferences: []uuid.UUID{}})
		if err != nil {
			return err
		}
		if err := tx.Create(&commandLogRow{
			ID:               uuid.New(),
			DocumentID:       id,
			Revision:         doc.Revision,
			Commands:         platformdb.JSONB(log),
			CreateBy:         a.ID,
			OperationVersion: 1,
			OpID:             uuid.New().String(),
			BaseRevision:     doc.Revision - 1,
		}).Error; err != nil {
			return err
		}
		if err := changed(tx, a, id, doc.ProjectID, doc.Revision); err != nil {
			return err
		}
		return receipt(tx, a.ID, key, hash, 200, result)
	})
}

// NewScopedStore injects transaction-bound project ownership checks.
func NewScopedStore(db *gorm.DB, media MediaReaderFactory, project ProjectAccessFactory) *Store {
	return &Store{db: db, media: media, projectAuthority: projectAuthority{project: project}}
}

// RoleDocuments finds active projections of the stable Bible role ID.
func (s *Store) RoleDocuments(ctx context.Context, project, node uuid.UUID) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := s.db.WithContext(ctx).Table("canvas.document AS d").
		Select("d.id").
		Joins("JOIN canvas.node AS n ON n.document_id = d.id").
		Where("d.project_id = ? AND NOT d.is_delete AND n.id = ? AND NOT n.is_delete", project, node).
		Where(`(n.node_type = ? OR (n.node_type = ? AND n.config #>> '{editor,parameters,values,libraryEntryId}' = n.id::text))`, "subject", "image").
		Order("d.id").
		Scan(&ids).Error
	return ids, err
}
