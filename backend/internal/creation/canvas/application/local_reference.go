package application

import (
	"strconv"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/canvas/domain"
	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// LocalReference projects a validated saved input into a prompt reference.
func LocalReference(node domain.Node) (promptdomain.ReferenceSource, error) {
	out := promptdomain.ReferenceSource{Kind: "canvas_subject", SourceID: node.ID.String(), SourceVersion: strconv.FormatInt(node.InputRevision, 10), Media: []promptdomain.SourceMedia{}}
	if node.Config.Subject == nil || node.Config.Subject.Local == nil {
		return out, promptdomain.ErrReferenceUnavailable
	}
	local := node.Config.Subject.Local
	out.Description = node.Title
	if local.Description != "" {
		out.Description += "：" + local.Description
	}
	for _, media := range local.Media() {
		source := promptdomain.SourceMedia{SourceID: media.AssetID.String(), SourceVersion: strconv.FormatInt(media.AssetRevision, 10), MediaKind: media.Kind}
		if media.BindingID != nil {
			source.BindingID = media.BindingID.String()
		}
		out.Media = append(out.Media, source)
	}
	return out, nil
}
