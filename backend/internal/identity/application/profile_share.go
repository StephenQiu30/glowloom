package application

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
)

// ShareProfileFields contains only the account data selected for a visitor.
type ShareProfileFields struct {
	DisplayName   string
	Bio           string
	AvatarAssetID *uuid.UUID
}

// PublicProfile contains the current fields a visitor may see.
type PublicProfile struct {
	DisplayName string `json:"display_name" binding:"required"`
	Bio         string `json:"bio"`
	AvatarURL   string `json:"avatar_url,omitempty"`
}

// ProfileShares signs owner-issued links and resolves them against the current active account.
type ProfileShares struct {
	signer EventSigner
	read   func(context.Context, uuid.UUID) (ShareProfileFields, error)
	avatar func(context.Context, uuid.UUID, uuid.UUID) (string, error)
}

// NewProfileShares binds signed links to the active profile and its current avatar.
func NewProfileShares(signer EventSigner, read func(context.Context, uuid.UUID) (ShareProfileFields, error), avatar func(context.Context, uuid.UUID, uuid.UUID) (string, error)) *ProfileShares {
	return &ProfileShares{signer: signer, read: read, avatar: avatar}
}

// Token returns the share token for an owner.
func (s *ProfileShares) Token(owner uuid.UUID) string {
	proof := s.signer.Digest("public-profile-share-v1", owner, "")
	return base64.RawURLEncoding.EncodeToString(append(owner[:], proof...))
}

// Resolve reads the public fields after verifying the token.
func (s *ProfileShares) Resolve(ctx context.Context, token string) (PublicProfile, error) {
	if len(token) != base64.RawURLEncoding.EncodedLen(16+sha256.Size) {
		return PublicProfile{}, domain.ErrUserNotFound
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(data) != 16+sha256.Size {
		return PublicProfile{}, domain.ErrUserNotFound
	}
	owner := uuid.UUID(data[:16])
	if !hmac.Equal(data[16:], s.signer.Digest("public-profile-share-v1", owner, "")) {
		return PublicProfile{}, domain.ErrUserNotFound
	}
	profile, err := s.read(ctx, owner)
	if err != nil {
		return PublicProfile{}, err
	}
	out := PublicProfile{DisplayName: profile.DisplayName, Bio: profile.Bio}
	if profile.AvatarAssetID == nil {
		return out, nil
	}
	url, err := s.avatar(ctx, owner, *profile.AvatarAssetID)
	if errors.Is(err, ErrAvatarUnavailable) {
		return out, nil
	}
	if err != nil {
		return PublicProfile{}, err
	}
	current, err := s.read(ctx, owner)
	if err != nil {
		return PublicProfile{}, err
	}
	out = PublicProfile{DisplayName: current.DisplayName, Bio: current.Bio}
	if current.AvatarAssetID != nil && *current.AvatarAssetID == *profile.AvatarAssetID {
		out.AvatarURL = url
	}
	return out, nil
}
