package agent

import (
	"regexp"

	"github.com/google/uuid"

	canvasdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
)

const (
	canvasMCPMaxSceneNodes  = 60
	canvasMCPMaxSceneOps    = 100
	canvasMCPMaxInspectList = 200
)

var (
	canvasRefPattern      = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,48}$`)
	stickyNoteColors      = []string{"neutral", "cyan", "indigo", "purple", "orange", "yellow"}
	stickyNoteFontSizes   = []string{"auto", "small", "body", "title", "large"}
	sceneAllowedNodeKinds = []string{"text", "sticky_note", "group", "image", "video", "audio"}
)

type canvasValidationIssue struct {
	Path    string `json:"path"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type canvasValidationReport struct {
	OK       bool                    `json:"ok"`
	Code     string                  `json:"code"`
	Errors   []canvasValidationIssue `json:"errors,omitempty"`
	Warnings []canvasValidationIssue `json:"warnings,omitempty"`
}

type canvasBounds struct {
	MinX  float64 `json:"min_x"`
	MinY  float64 `json:"min_y"`
	MaxX  float64 `json:"max_x"`
	MaxY  float64 `json:"max_y"`
	Empty bool    `json:"empty"`
}

type canvasSceneNodeSpec struct {
	Ref          string   `json:"ref"`
	Kind         string   `json:"kind"`
	Title        string   `json:"title"`
	Text         string   `json:"text,omitempty"`
	Format       string   `json:"format,omitempty"`
	Color        string   `json:"color,omitempty"`
	FontSize     string   `json:"font_size,omitempty"`
	MediaAssetID string   `json:"media_asset_id,omitempty"`
	PromptRef    string   `json:"prompt_ref,omitempty"`
	ParentRef    string   `json:"parent_ref,omitempty"`
	X            *float64 `json:"x,omitempty"`
	Y            *float64 `json:"y,omitempty"`
	Width        *float64 `json:"width,omitempty"`
	Height       *float64 `json:"height,omitempty"`
}

type resolvedCanvasEdge struct {
	fromID uuid.UUID
	toID   uuid.UUID
	fromIx int
	toIx   int
}

type canvasSceneEdgeSpec struct {
	From string `json:"from"`
	To   string `json:"to"`
}

type canvasCreateSceneInput struct {
	CanvasID         *uuid.UUID            `json:"canvas_id,omitempty"`
	OperationID      string                `json:"operation_id,omitempty"`
	ExpectedRevision *int64                `json:"expected_revision,omitempty"`
	Placement        string                `json:"placement,omitempty"`
	Layout           string                `json:"layout,omitempty"`
	Columns          int                   `json:"columns,omitempty"`
	Nodes            []canvasSceneNodeSpec `json:"nodes"`
	Edges            []canvasSceneEdgeSpec `json:"edges,omitempty"`
}

type canvasCreatedNodeReceipt struct {
	PromptNodeID *uuid.UUID `json:"prompt_node_id,omitempty"`
	Ref          string     `json:"ref"`
	NodeID       uuid.UUID  `json:"node_id"`
	Kind         string     `json:"kind"`
	Title        string     `json:"title"`
	ParentID     *uuid.UUID `json:"parent_id,omitempty"`
	X            float64    `json:"x"`
	Y            float64    `json:"y"`
	Width        float64    `json:"width"`
	Height       float64    `json:"height"`
}

type canvasCreatedEdgeReceipt struct {
	EdgeID       uuid.UUID `json:"edge_id"`
	SourceNodeID uuid.UUID `json:"source_node_id"`
	TargetNodeID uuid.UUID `json:"target_node_id"`
}

type compiledCanvasScene struct {
	Operations   []canvasdomain.Operation
	CreatedNodes []canvasCreatedNodeReceipt
	CreatedEdges []canvasCreatedEdgeReceipt
	Bounds       canvasBounds
	Warnings     []canvasValidationIssue
}

type canvasPatchNodeSpec struct {
	NodeID        uuid.UUID `json:"node_id"`
	Title         *string   `json:"title,omitempty"`
	Text          *string   `json:"text,omitempty"`
	Format        *string   `json:"format,omitempty"`
	Color         *string   `json:"color,omitempty"`
	FontSize      *string   `json:"font_size,omitempty"`
	X             *float64  `json:"x,omitempty"`
	Y             *float64  `json:"y,omitempty"`
	Width         *float64  `json:"width,omitempty"`
	Height        *float64  `json:"height,omitempty"`
	ParentID      *string   `json:"parent_id,omitempty"`
	ClearParentID bool      `json:"clear_parent_id,omitempty"`
}

type canvasPatchNodesInput struct {
	CanvasID         *uuid.UUID            `json:"canvas_id,omitempty"`
	OperationID      string                `json:"operation_id,omitempty"`
	ExpectedRevision int64                 `json:"expected_revision"`
	Updates          []canvasPatchNodeSpec `json:"updates,omitempty"`
	AddEdges         []canvasSceneEdgeSpec `json:"add_edges,omitempty"`
	RemoveEdgeIDs    []uuid.UUID           `json:"remove_edge_ids,omitempty"`
}

type canvasDeleteElementsInput struct {
	CanvasID         *uuid.UUID  `json:"canvas_id,omitempty"`
	OperationID      string      `json:"operation_id,omitempty"`
	ExpectedRevision int64       `json:"expected_revision"`
	NodeIDs          []uuid.UUID `json:"node_ids,omitempty"`
	EdgeIDs          []uuid.UUID `json:"edge_ids,omitempty"`
}

type mediaAssetVerifier func(assetID uuid.UUID, expectedKind string) error

func canvasSceneNodeID(commandID uuid.UUID, ref string) uuid.UUID {
	return uuid.NewSHA1(commandID, []byte("node:"+ref))
}

func canvasSceneEdgeID(commandID, fromID, toID uuid.UUID) uuid.UUID {
	return uuid.NewSHA1(commandID, []byte("edge:"+fromID.String()+"->"+toID.String()))
}
