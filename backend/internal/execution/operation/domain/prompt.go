package domain

import (
	"encoding/hex"
	"errors"
	"math"
	"strings"

	"github.com/google/uuid"

	promptdomain "github.com/StephenQiu30/glowloom-server/backend/internal/creation/prompt/domain"
)

// ErrInvalidPromptPreparation means immutable template evidence is inconsistent.
var ErrInvalidPromptPreparation = errors.New("invalid prompt preparation")

// PromptPreparation records why a quote used its one frozen prompt input.
// Text belongs only to OperationInput; this value carries selection and hashes.
type PromptPreparation struct {
	Version               int        `json:"version"`
	Operation             string     `json:"operation"`
	Policy                string     `json:"policy"`
	TemplateID            *uuid.UUID `json:"template_id,omitempty"`
	TemplateVersion       int        `json:"template_version,omitempty"`
	CustomizationID       *uuid.UUID `json:"customization_id,omitempty"`
	CustomizationRevision int64      `json:"customization_revision,omitempty"`
	RequestSHA256         string     `json:"request_sha256"`
	UserPromptSHA256      string     `json:"user_prompt_sha256"`
	ContentSHA256         string     `json:"content_sha256"`
}

// Validate checks the closed policy and complete digest facts without reading preferences.
func (p PromptPreparation) Validate() error {
	_, err := p.validate()
	return err
}

func (p PromptPreparation) validate() (promptdomain.TemplateContract, error) {
	contract, ok := promptdomain.TemplateContractV1(p.Operation)
	if p.Version != 1 || !ok || p.Policy != contract.Policy ||
		!validPromptDigest(p.RequestSHA256) || !validPromptDigest(p.UserPromptSHA256) || !validPromptDigest(p.ContentSHA256) {
		return promptdomain.TemplateContract{}, ErrInvalidPromptPreparation
	}
	if p.Policy == promptdomain.TemplateBypassVideo {
		if p.TemplateID != nil || p.TemplateVersion != 0 ||
			p.CustomizationID != nil || p.CustomizationRevision != 0 || p.ContentSHA256 != p.UserPromptSHA256 {
			return promptdomain.TemplateContract{}, ErrInvalidPromptPreparation
		}
		return contract, nil
	}
	if p.TemplateID == nil || *p.TemplateID == uuid.Nil ||
		p.TemplateVersion != 1 || p.CustomizationRevision < 0 || p.CustomizationRevision > math.MaxInt32 ||
		(p.CustomizationID == nil) != (p.CustomizationRevision == 0) ||
		(p.CustomizationID != nil && *p.CustomizationID == uuid.Nil) {
		return promptdomain.TemplateContract{}, ErrInvalidPromptPreparation
	}
	return contract, nil
}

// ValidateFor binds immutable evidence to the operation's generation capability.
func (p PromptPreparation) ValidateFor(capability string) error {
	contract, err := p.validate()
	if err != nil || capability != contract.Capability {
		return ErrInvalidPromptPreparation
	}
	return nil
}

func validPromptDigest(value string) bool {
	if len(value) != 64 || value != strings.ToLower(value) {
		return false
	}
	decoded, err := hex.DecodeString(value)
	return err == nil && len(decoded) == 32
}
