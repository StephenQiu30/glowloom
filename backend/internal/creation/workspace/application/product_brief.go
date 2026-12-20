package application

import (
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

var (
	// ErrBriefInvalid indicates that a required field or revision is missing or invalid.
	ErrBriefInvalid = errors.New("invalid product brief")
	// ErrBriefUnavailable hides briefs outside the caller's authorized project.
	ErrBriefUnavailable = errors.New("product brief not available")
	// ErrBriefConflict rejects conflicting commands and changed packaging.
	ErrBriefConflict = errors.New("product brief or packaging changed")
)
var brandColor = regexp.MustCompile(`^#[0-9A-F]{6}$`)

// ProductBrief is the entire public projection within an authorized project.
// ID is a placement pin, not an identifier accepted in other projects.
type ProductBrief struct {
	ID             uuid.UUID `json:"id" binding:"required"`
	SKU            string    `json:"sku" binding:"required"`
	Name           string    `json:"name" binding:"required"`
	BrandColor     string    `json:"brand_color" binding:"required"`
	Packaging      string    `json:"packaging" binding:"required"`
	ApprovedClaims []string  `json:"approved_claims" binding:"required"`
	ImageID        uuid.UUID `json:"image_id" binding:"required"`
	ImageRevision  int64     `json:"image_revision" binding:"required"`
	Shared         bool      `json:"shared"`
	CanManage      bool      `json:"can_manage,omitempty"`
	Unavailable    bool      `json:"unavailable,omitempty"`
}

// ProductBriefInput registers an explicit set of claims and a versioned package image.
type ProductBriefInput struct {
	RequestID      uuid.UUID `json:"request_id" binding:"required"`
	SKU            string    `json:"sku" binding:"required"`
	Name           string    `json:"name" binding:"required"`
	BrandColor     string    `json:"brand_color" binding:"required"`
	Packaging      string    `json:"packaging" binding:"required"`
	ApprovedClaims []string  `json:"approved_claims" binding:"required"`
	ImageID        uuid.UUID `json:"image_id" binding:"required"`
	ImageRevision  int64     `json:"image_revision" binding:"required"`
}

// ProductShare selects the recipient project and its verified copy of the packaging.
type ProductShare struct {
	RequestID       uuid.UUID `json:"request_id" binding:"required"`
	TargetProjectID uuid.UUID `json:"target_project_id" binding:"required"`
	ImageID         uuid.UUID `json:"image_id" binding:"required"`
	ImageRevision   int64     `json:"image_revision" binding:"required"`
}

// ProductPlacement identifies the recipient's local binding.
type ProductPlacement struct {
	ID        uuid.UUID `json:"id" binding:"required"`
	ProjectID uuid.UUID `json:"project_id" binding:"required"`
}

func briefLine(text string, limit int) bool {
	return text != "" && !strings.ContainsAny(text, "\x00\r\n") && utf8.RuneCountInString(text) <= limit
}

// Normalize accepts only claims expressly supplied for this version.
func (in ProductBriefInput) Normalize() (ProductBriefInput, error) {
	in.SKU = strings.TrimSpace(in.SKU)
	in.Name = strings.TrimSpace(in.Name)
	in.BrandColor = strings.ToUpper(strings.TrimSpace(in.BrandColor))
	in.Packaging = strings.TrimSpace(in.Packaging)
	if in.RequestID == uuid.Nil || in.ImageID == uuid.Nil || in.ImageRevision < 1 || !briefLine(in.SKU, 80) || !briefLine(in.Name, 120) || !briefLine(in.Packaging, 300) || !brandColor.MatchString(in.BrandColor) || len(in.ApprovedClaims) < 1 || len(in.ApprovedClaims) > 12 {
		return in, ErrBriefInvalid
	}
	seen := map[string]bool{}
	var claims []string
	for _, line := range in.ApprovedClaims {
		line = strings.TrimSpace(line)
		if !briefLine(line, 180) || seen[line] {
			return in, ErrBriefInvalid
		}
		seen[line] = true
		claims = append(claims, line)
	}
	in.ApprovedClaims = claims
	return in, nil
}
