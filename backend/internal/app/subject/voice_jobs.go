package subject

import (
	"context"

	"gorm.io/gorm"

	scopewire "github.com/StephenQiu30/glowloom-server/backend/internal/app/scope"
	subject "github.com/StephenQiu30/glowloom-server/backend/internal/creation/subject/application"
	pgworkspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/adapter/postgres"
	workspace "github.com/StephenQiu30/glowloom-server/backend/internal/creation/workspace/application"
	pgidentity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/postgres"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
)

type voiceAccess struct{ tx *gorm.DB }

// NewVoiceAccess composes current request and durable worker ownership.
func NewVoiceAccess(tx *gorm.DB) subject.VoiceAccess { return voiceAccess{tx: tx} }

func (v voiceAccess) Request(ctx context.Context, a identity.Principal, write bool) (subject.VoiceOwner, error) {
	current, err := (scopeAccess{tx: v.tx}).Resolve(ctx, a, write)
	if err != nil {
		return subject.VoiceOwner{}, err
	}
	store := pgworkspace.NewScopeStore(v.tx, func(tx *gorm.DB) workspace.ActorAccess { return pgidentity.NewStore(tx) })
	personalID, err := store.PersonalScopeID(ctx, a.ID)
	if err != nil {
		return subject.VoiceOwner{}, err
	}
	personal, err := scopewire.ProvideRequestScopeAccess(v.tx).Resolve(ctx, a, personalID, write)
	if err != nil {
		return subject.VoiceOwner{}, err
	}
	if personal.Kind != "personal" || personal.OwnerUserID == nil || *personal.OwnerUserID != a.ID {
		return subject.VoiceOwner{}, subject.ErrVoiceJobNotFound
	}
	return subject.VoiceOwner{ScopeID: current.ScopeID, PhysicalScopeID: current.PhysicalScopeID, PersonalScopeID: personal.ID, PersonalOrgID: personal.PhysicalScopeID}, nil
}

func (v voiceAccess) Worker(ctx context.Context, work subject.VoiceWork) (subject.VoiceOwner, error) {
	current, err := scopewire.ProvideScopeAccess(v.tx).Resolve(ctx, work.Job.CurrentActorID, work.Owner.ScopeID, true)
	if err != nil {
		return subject.VoiceOwner{}, err
	}
	personal, err := scopewire.ProvideScopeAccess(v.tx).Resolve(ctx, work.Job.CurrentActorID, work.Owner.PersonalScopeID, true)
	if err != nil {
		return subject.VoiceOwner{}, err
	}
	if current.PhysicalScopeID != work.Owner.PhysicalScopeID || personal.Kind != "personal" || personal.PhysicalScopeID != work.Owner.PersonalOrgID || personal.OwnerUserID == nil || *personal.OwnerUserID != work.Job.CurrentActorID {
		return subject.VoiceOwner{}, subject.ErrVoiceJobNotFound
	}
	return subject.VoiceOwner{ScopeID: current.ID, PhysicalScopeID: current.PhysicalScopeID, PersonalScopeID: personal.ID, PersonalOrgID: personal.PhysicalScopeID}, nil
}
