package domain

import "github.com/google/uuid"

// SkillInput contains one private skill version and its resource contents.
type SkillInput struct {
	RequestID   uuid.UUID         `json:"request_id"`
	SkillID     *uuid.UUID        `json:"skill_id,omitempty"`
	Name        string            `json:"name"`
	Version     string            `json:"version"`
	Description string            `json:"description"`
	Body        string            `json:"body"`
	Resources   map[string][]byte `json:"resources" swaggertype:"object,string"` // Base64 attachments by path
}

// SkillPublication binds a distribution decision to the exact reviewed package.
type SkillPublication struct {
	Audience            string `json:"audience"`
	ResourceHash        string `json:"resource_hash"`
	ExpectedCurrentHash string `json:"expected_current_hash,omitempty"`
}

// SkillVersion is the safe metadata projection of an immutable skill version.
type SkillVersion struct {
	SkillID         uuid.UUID `json:"skill_id"`
	Name            string    `json:"name"`
	Version         string    `json:"version"`
	Description     string    `json:"description"`
	ResourceHash    string    `json:"resource_hash"`
	Enabled         bool      `json:"enabled"`
	BuiltinName     string    `json:"builtin_name,omitempty"`
	GenerationKind  string    `json:"generation_kind,omitempty" gorm:"-"`
	PreviewImage    string    `json:"preview_image,omitempty" gorm:"-"`
	Scope           string    `json:"scope,omitempty" gorm:"-"`
	DeliveryKind    string    `json:"delivery_kind,omitempty" gorm:"-"`
	DeliveryKinds   []string  `json:"delivery_kinds,omitempty" gorm:"-"`
	DeliveryCount   uint32    `json:"delivery_count,omitempty" gorm:"-"`
	DeliveryShape   string    `json:"delivery_shape,omitempty" gorm:"-"`
	RequiredInput   string    `json:"required_input,omitempty" gorm:"-"`
	FlowEligible    bool      `json:"flow_eligible,omitempty" gorm:"-"`
	Entries         []string  `json:"entries,omitempty" gorm:"-"`
	Role            string    `json:"role,omitempty" gorm:"-"`
	ReasoningEffort string    `json:"reasoning_effort,omitempty" gorm:"-"`
	Owned           bool      `json:"owned,omitempty"`
	OtherProject    bool      `json:"other_project,omitempty"`
	Publication     string    `json:"publication,omitempty"`
	SourceKind      string    `json:"source_kind,omitempty"`
}

// PublishedSkillRecord is the complete immutable Skill version stored in PostgreSQL
// for serving AgentBusiness.ListProjectSkills over gRPC.
type PublishedSkillRecord struct {
	SkillID      uuid.UUID
	Name         string
	Version      string
	Description  string
	ResourceHash string
	SourceKind   string
	Enabled      bool
	Body         string
	Resources    map[string][]byte
	MetadataJSON []byte
}

// SkillContent contains a pinned skill resource and its version metadata.
type SkillContent struct {
	SkillVersion
	ResourcePath string            `json:"resource_path"`
	Content      []byte            `json:"content"`
	Resources    map[string][]byte `json:"resources,omitempty"`
}

// SkillPin binds execution to an exact skill version and resource hash.
type SkillPin struct {
	SkillID      uuid.UUID `json:"skill_id"`
	Version      string    `json:"version"`
	ResourceHash string    `json:"resource_hash"`
}
