package postgres

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

func copyDocumentValue(document domain.Document) (any, error) {
	document.Nodes = slices.Clone(document.Nodes)
	document.Edges = slices.Clone(document.Edges)
	slices.SortFunc(document.Nodes, func(a, b domain.Node) int { return strings.Compare(a.ID.String(), b.ID.String()) })
	slices.SortFunc(document.Edges, func(a, b domain.Edge) int { return strings.Compare(a.ID.String(), b.ID.String()) })
	body, err := json.Marshal(document)
	if err != nil {
		return nil, err
	}
	var value any
	err = json.Unmarshal(body, &value)
	return value, err
}
func verifyCopiedDocuments(tx *gorm.DB, copied []domain.ProjectDocumentCopy, targetID uuid.UUID) error {
	var count int64
	if err := tx.Table("canvas.document").Where("project_id = ? AND NOT is_delete", targetID).Count(&count).Error; err != nil {
		return err
	}
	if int(count) != len(copied) {
		return domain.ErrInvalidProjectCopy
	}
	for _, item := range copied {
		var row documentRow
		read := tx.Table("canvas.document").
			Select("id, project_id, name, kind, asset_collection, scope, revision, viewport, schema_version").
			Where("id = ? AND project_id = ? AND NOT is_delete", item.Document.ID, targetID).
			Clauses(clause.Locking{Strength: "SHARE"}).
			Scan(&row)
		if read.Error != nil {
			return read.Error
		}
		if read.RowsAffected != 1 {
			return domain.ErrInvalidProjectCopy
		}
		actual, err := loadCopyDocument(tx, row)
		if err != nil {
			return err
		}
		want, err := copyDocumentValue(item.Document)
		if err != nil {
			return err
		}
		got, err := copyDocumentValue(actual)
		if err != nil {
			return err
		}
		if !reflect.DeepEqual(want, got) {
			return domain.ErrInvalidProjectCopy
		}
	}
	return nil
}
