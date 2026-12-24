package postgres

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
	identityapp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

const (
	maxMediaReferenceFacts = 50000
	// A director scene is bounded at 512 KiB. Its atomic projection audit retains
	// before/after values in operations, effects and touches: roughly six scene
	// copies. Keep those semantics and allow a bounded 4 MiB stored JSONB record,
	// including formatting overhead; the aggregate history budget stays unchanged.
	maxMediaReferencePayloadBytes = 4 << 20
	maxMediaReferenceHistoryBytes = 64 << 20
)

// MediaReferenceGuard protects current and retained canvas facts in the caller's transaction.
type MediaReferenceGuard struct {
	tx *gorm.DB
	projectAuthority
}

// NewMediaReferenceGuard never acquires a media reader or an independent transaction.
func NewMediaReferenceGuard(tx *gorm.DB) *MediaReferenceGuard { return &MediaReferenceGuard{tx: tx} }

// HasMediaReferences includes soft removed graphs, nodes and all historical typed commands.
func (g *MediaReferenceGuard) HasMediaReferences(ctx context.Context, actor identityapp.Principal, project, asset uuid.UUID) (bool, error) {
	if g == nil || g.tx == nil || g.tx.Statement == nil || asset == uuid.Nil || project == uuid.Nil {
		return false, application.ErrNotFound
	}
	if _, ok := g.tx.Statement.ConnPool.(gorm.TxCommitter); !ok {
		return false, fmt.Errorf("canvas reference guard requires caller transaction")
	}
	tx := g.tx.WithContext(ctx)
	if err := g.authorize(tx, actor, project, false); err != nil {
		return false, err
	}
	// Current canvas writers take a shared project lock. Upgrade only after
	// current actor and project authorization, retaining the same caller
	// transaction and actor-before-project order throughout admission.
	var locked int
	lock := tx.Table("workspace.project").
		Select("1").
		Where("id = ? AND org_id = ?", project, actor.OrgID).
		Clauses(clause.Locking{Strength: "UPDATE"}).
		Scan(&locked)
	if lock.Error != nil {
		return false, fmt.Errorf("retain canvas history admission lock: %w", lock.Error)
	}
	if lock.RowsAffected != 1 {
		return false, application.ErrNotFound
	}
	return retainedGraphReference(tx, &project, asset)
}

// The shared-schema guard locks the project first. The independent service
// instead owns an exclusive asset lock and all of its reference writers take
// the matching shared lock. It must not lock document rows during the scan.
func retainedGraphReference(tx *gorm.DB, project *uuid.UUID, asset uuid.UUID) (bool, error) {
	var history struct{ Facts, Bytes, MaxBytes int64 }
	nodeBytes := tx.Session(&gorm.Session{NewDB: true}).Table("canvas.node AS n").
		Select("octet_length(n.config::text)::bigint AS payload_bytes").
		Joins("JOIN canvas.document AS d ON d.id = n.document_id").
		Where("?::uuid IS NULL OR d.project_id = ?", project, project)
	cmdBytes := tx.Session(&gorm.Session{NewDB: true}).Table("canvas.command_log AS c").
		Select("octet_length(c.commands::text)::bigint AS payload_bytes").
		Joins("JOIN canvas.document AS d ON d.id = c.document_id").
		Where("?::uuid IS NULL OR d.project_id = ?", project, project)
	budget := tx.Table("(? UNION ALL ? LIMIT ?) AS retained", nodeBytes, cmdBytes, maxMediaReferenceFacts+1).
		Select("count(*) AS facts, coalesce(sum(payload_bytes), 0) AS bytes, coalesce(max(payload_bytes), 0) AS max_bytes").
		Scan(&history)
	if budget.Error != nil {
		return false, fmt.Errorf("read retained canvas history budget: %w", budget.Error)
	}
	if budget.RowsAffected != 1 || history.Facts > maxMediaReferenceFacts || history.Bytes > maxMediaReferenceHistoryBytes || history.MaxBytes > maxMediaReferencePayloadBytes {
		return false, fmt.Errorf("retained canvas history exceeds reference read budget")
	}
	var nodes []struct {
		RefType string
		RefID   *uuid.UUID
		Config  []byte
	}
	nodeQuery := tx.Table("canvas.node AS n").
		Select("n.ref_type, n.ref_id, n.config").
		Joins("JOIN canvas.document AS d ON d.id = n.document_id").
		Where("?::uuid IS NULL OR d.project_id = ?", project, project).
		Order("d.id, n.id").
		Limit(maxMediaReferenceFacts + 1)
	if project != nil {
		nodeQuery = nodeQuery.Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "n, d", Raw: true}})
	}
	if err := nodeQuery.Scan(&nodes).Error; err != nil {
		return false, fmt.Errorf("read retained canvas nodes: %w", err)
	}
	if len(nodes) > maxMediaReferenceFacts {
		return false, fmt.Errorf("retained canvas nodes exceed reference read budget")
	}
	for _, node := range nodes {
		var config domain.NodeConfig
		if err := decodeReferenceJSON(node.Config, &config); err != nil {
			return false, err
		}
		found, err := nodeMediaReference(node.RefType, node.RefID, config, asset)
		if err != nil || found {
			return found, err
		}
	}
	var logs []struct {
		Commands         []byte
		OperationVersion int
	}
	logQuery := tx.Table("canvas.command_log AS c").
		Select("c.commands, c.operation_version").
		Joins("JOIN canvas.document AS d ON d.id = c.document_id").
		Where("?::uuid IS NULL OR d.project_id = ?", project, project).
		Order("d.id, c.revision").
		Limit(maxMediaReferenceFacts + 1)
	if project != nil {
		logQuery = logQuery.Clauses(clause.Locking{Strength: "SHARE", Table: clause.Table{Name: "c, d", Raw: true}})
	}
	if err := logQuery.Scan(&logs).Error; err != nil {
		return false, fmt.Errorf("read retained canvas commands: %w", err)
	}
	if len(nodes)+len(logs) > maxMediaReferenceFacts {
		return false, fmt.Errorf("retained canvas facts exceed reference read budget")
	}
	for _, log := range logs {
		if log.OperationVersion == 1 {
			var entry projectionLog
			if err := decodeReferenceJSON(log.Commands, &entry); err != nil || entry.MediaReferences == nil {
				return false, domain.ErrInvalidCommand
			}
			for _, id := range entry.MediaReferences {
				if id == uuid.Nil {
					return false, domain.ErrInvalidCommand
				}
				if id == asset {
					return true, nil
				}
			}
			continue
		}
		if log.OperationVersion != 0 {
			return false, domain.ErrUnsupportedCommand
		}
		var commands []json.RawMessage
		if err := decodeReferenceJSON(log.Commands, &commands); err != nil || commands == nil {
			return false, domain.ErrInvalidCommand
		}
		for _, raw := range commands {
			var header struct {
				Type string `json:"type"`
			}
			if err := json.Unmarshal(raw, &header); err != nil {
				return false, domain.ErrInvalidCommand
			}
			if header.Type == "rename" || header.Type == "delete" {
				var metadata struct {
					Type string `json:"type"`
					Name string `json:"name"`
				}
				if err := decodeReferenceJSON(raw, &metadata); err != nil {
					return false, err
				}
				continue
			}
			var command domain.Command
			if err := decodeReferenceJSON(raw, &command); err != nil {
				return false, err
			}
			switch command.Type {
			case "AddNodes", "MoveNodes", "ResizeNodes", "RenameNodes", "SetNodeParents", "SetNodeZIndex", "UpdateNodeConfig", "DeleteNodes", "Connect", "Disconnect", "SetViewport":
			default:
				return false, domain.ErrUnsupportedCommand
			}
			if command.Type == "UpdateNodeConfig" && command.Config == nil {
				return false, domain.ErrInvalidCommand
			}
			if command.Config != nil {
				found, err := configMediaReference(*command.Config, asset)
				if err != nil || found {
					return found, err
				}
			}
			for _, node := range command.Nodes {
				found, err := nodeMediaReference(node.RefType, node.RefID, node.Config, asset)
				if err != nil || found {
					return found, err
				}
			}
		}
	}
	return false, nil
}
func decodeReferenceJSON(raw []byte, target any) error {
	if len(raw) == 0 || bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		return domain.ErrInvalidCommand
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(target) != nil || decoder.Decode(new(any)) != io.EOF {
		return domain.ErrInvalidCommand
	}
	return nil
}
func nodeMediaReference(kind string, id *uuid.UUID, config domain.NodeConfig, asset uuid.UUID) (bool, error) {
	if kind != "" && kind != "media_asset" {
		return false, domain.ErrUnsupportedCommand
	}
	if kind == "media_asset" {
		if id == nil || *id == uuid.Nil {
			return false, domain.ErrInvalidCommand
		}
		if *id == asset {
			return true, nil
		}
	}
	return configMediaReference(config, asset)
}
func configMediaReference(config domain.NodeConfig, asset uuid.UUID) (bool, error) {
	ids, err := configMediaReferences(config)
	if err != nil {
		return false, err
	}
	for _, id := range ids {
		if id == asset {
			return true, nil
		}
	}
	return false, nil
}
func configMediaReferences(config domain.NodeConfig) ([]uuid.UUID, error) {
	if config.IsOpaque() {
		return nil, domain.ErrUnsupportedCommand
	}
	var ids []uuid.UUID
	if board := config.Storyboard; board != nil {
		for _, shot := range board.Shots {
			if shot.Adopted != nil {
				ids = append(ids, shot.Adopted.AssetID)
			}
		}
	}
	if config.Subject != nil && config.Subject.Local != nil {
		for _, media := range config.Subject.Local.Media() {
			ids = append(ids, media.AssetID)
		}
	}
	if config.Editor != nil {
		for _, ref := range config.Editor.Files {
			ids = append(ids, ref.FileID)
		}
	}
	composers := []*promptdomain.Draft{config.Composer}
	if config.Draft != nil {
		composers = append(composers, config.Draft.Composer)
	}
	for _, composer := range composers {
		if composer == nil {
			continue
		}
		for _, ref := range composer.References {
			sources := ref.Source.Media
			if ref.Source.Kind == "media" {
				id, err := uuid.Parse(ref.Source.SourceID)
				if err != nil {
					return nil, domain.ErrInvalidCommand
				}
				ids = append(ids, id)
			}
			for _, source := range sources {
				id, err := uuid.Parse(source.SourceID)
				if err != nil {
					return nil, domain.ErrInvalidCommand
				}
				ids = append(ids, id)
			}
		}
	}
	if c := config.Generation; c != nil {
		for _, input := range c.Inputs {
			ids = append(ids, input.MediaAssetID)
		}
	}
	if c := config.Timeline; c != nil {
		ids = append(ids, c.ImportedAssets...)
		for _, clip := range c.Clips {
			if clip.AssetID != nil {
				ids = append(ids, *clip.AssetID)
			}
		}
	}
	if director := config.Director; director != nil {
		for _, c := range domain.DirectorScenes(*director) {
			if c.Cover != nil {
				ids = append(ids, c.Cover.AssetID)
			}
			if c.Panorama != nil {
				ids = append(ids, c.Panorama.AssetID)
			}
			for _, object := range c.Objects {
				if object.AssetID != nil {
					ids = append(ids, *object.AssetID)
				}
			}
			for _, shot := range c.Shots {
				for _, screenshot := range shot.Screenshots {
					ids = append(ids, screenshot.AssetID)
				}
			}
		}
	}
	for _, id := range ids {
		if id == uuid.Nil {
			return nil, domain.ErrInvalidCommand
		}
	}
	return ids, nil
}

// NewScopedMediaReferenceGuard uses the caller request or worker authority.
func NewScopedMediaReferenceGuard(tx *gorm.DB, project ProjectAccessFactory) *MediaReferenceGuard {
	return &MediaReferenceGuard{tx: tx, projectAuthority: projectAuthority{project: project}}
}
