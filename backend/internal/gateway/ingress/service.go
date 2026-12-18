// Package ingress exposes Glowloom's single OpenRouter-style unified AI Gateway
// inference entry point (/api/ai/*) and BeefTV-aligned admin configuration APIs.
package ingress

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/adapter"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/catalog"
	"github.com/StephenQiu30/glowloom-server/backend/internal/gateway/model"
)

const maxSafeAttempts = 2

// CallContext captures caller identity and telemetry metadata for one gateway invocation.
type CallContext struct {
	ScopeID        *uuid.UUID
	ActorID        *uuid.UUID
	ProjectID      *uuid.UUID
	RunID          *uuid.UUID
	Origin         string
	IdempotencyKey string
}

// Service is the single unified orchestration engine for all AI calls in Glowloom.
type Service struct {
	Store      *catalog.Store
	Router     *catalog.Router
	Discoverer *catalog.Discoverer
	Text       *adapter.TextAdapter
	Media      *adapter.MediaAdapter
	AllowLocal bool
}

// NewService constructs a unified gateway Service.
func NewService(store *catalog.Store, router *catalog.Router, allowPrivate bool) *Service {
	client := adapter.NewFencedClient(allowPrivate)
	return &Service{
		Store:      store,
		Router:     router,
		Discoverer: catalog.NewDiscoverer(client),
		Text:       adapter.NewTextAdapter(client),
		Media:      adapter.NewMediaAdapter(client),
		AllowLocal: allowPrivate,
	}
}

// ExecuteChat routes a unary chat request with safe pre-send failover (max 2 attempts).
func (s *Service) ExecuteChat(ctx context.Context, meta CallContext, req model.CanonicalChatRequest) (model.CanonicalChatResponse, uuid.UUID, error) {
	started := time.Now()
	reqID := uuid.New()
	lm, candidates, err := s.Store.LoadModelCandidates(ctx, req.Model)
	if err != nil {
		return model.CanonicalChatResponse{}, reqID, err
	}
	origin := meta.Origin
	if origin == "" {
		origin = "sdk"
	}
	_ = s.Store.RecordRequestStart(ctx, reqID, meta.ScopeID, meta.ActorID, meta.ProjectID, meta.RunID, origin, meta.IdempotencyKey, lm.Code, lm.ActiveRevisionID, lm.Capability, false)

	intent := model.RouteIntent{
		Capability: model.CapabilityChat,
		Stream:     false,
		NeedTools:  len(req.Tools) > 0,
	}
	excludedRoutes := map[uuid.UUID]bool{}
	excludedCreds := map[uuid.UUID]bool{}
	var lastErr error

	for attemptNo := 1; attemptNo <= maxSafeAttempts; attemptNo++ {
		cand, leaseID, quotaGroup, selErr := s.Router.Select(ctx, candidates, intent, excludedRoutes, excludedCreds, 5*time.Minute)
		if selErr != nil {
			lastErr = selErr
			break
		}
		target, unsealErr := s.buildTarget(lm, cand, intent, leaseID, quotaGroup)
		if unsealErr != nil {
			s.Router.Release(ctx, quotaGroup, leaseID)
			excludedCreds[cand.Credential.ID] = true
			lastErr = unsealErr
			continue
		}

		attemptStart := time.Now()
		attemptID := uuid.New()
		resp, callErr := s.Text.Chat(ctx, target, req)
		s.Router.Release(ctx, quotaGroup, leaseID)
		finished := time.Now()
		latMS := int(finished.Sub(attemptStart).Milliseconds())

		if callErr == nil {
			u := resp.Usage
			_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
				ID:                    attemptID,
				RequestID:             reqID,
				AttemptNo:             attemptNo,
				ChannelID:             &cand.Route.ChannelID,
				ChannelName:           cand.Route.ChannelName,
				RouteID:               &cand.Route.ID,
				CredentialID:          &cand.Credential.ID,
				ResolvedUpstreamModel: target.UpstreamModel,
				Protocol:              string(cand.Route.Protocol),
				UpstreamRequestID:     resp.ProviderRequestID,
				State:                 "succeeded",
				LatencyMS:             latMS,
				Usage:                 &u,
				StartedAt:             attemptStart,
				FinishedAt:            &finished,
			})
			_ = s.Store.FinalizeRequest(ctx, reqID, "settled", "", "", int(time.Since(started).Milliseconds()), 0)
			return resp, reqID, nil
		}

		lastErr = callErr
		upErr, isUp := asUpstreamError(callErr)
		state := "failed"
		failCode := "upstream_error"
		canFailover := false
		if isUp {
			failCode = upErr.FailureCode
			s.Router.RecordFailure(ctx, cand.Route, cand.Credential, upErr.StatusCode, upErr.RetryAfter)
			if upErr.DefinitelyPreSend {
				state = "failed_pre_send"
				canFailover = true
			} else {
				state = "unknown"
			}
		}
		_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
			ID:                    attemptID,
			RequestID:             reqID,
			AttemptNo:             attemptNo,
			ChannelID:             &cand.Route.ChannelID,
			ChannelName:           cand.Route.ChannelName,
			RouteID:               &cand.Route.ID,
			CredentialID:          &cand.Credential.ID,
			ResolvedUpstreamModel: target.UpstreamModel,
			Protocol:              string(cand.Route.Protocol),
			State:                 state,
			FailureCode:           failCode,
			FailureMessage:        truncateErr(callErr.Error()),
			LatencyMS:             latMS,
			StartedAt:             attemptStart,
			FinishedAt:            &finished,
		})
		if !canFailover {
			break
		}
		excludedRoutes[cand.Route.ID] = true
		excludedCreds[cand.Credential.ID] = true
	}

	termState := "failed"
	errCode := "gateway_error"
	if upErr, ok := asUpstreamError(lastErr); ok {
		errCode = upErr.FailureCode
		if !upErr.DefinitelyPreSend {
			termState = "unknown"
		}
	} else if errors.Is(lastErr, model.ErrUnavailable) {
		errCode = "no_healthy_route"
	}
	_ = s.Store.FinalizeRequest(ctx, reqID, termState, errCode, truncateErr(errString(lastErr)), int(time.Since(started).Milliseconds()), 0)
	return model.CanonicalChatResponse{}, reqID, lastErr
}

// StreamChat routes a streaming chat request with pre-first-byte failover and a strict
// post-settlement terminal frame barrier (caller emits [DONE] only after StreamChat returns nil).
func (s *Service) StreamChat(ctx context.Context, meta CallContext, req model.CanonicalChatRequest, onChunk func(model.CanonicalStreamChunk) error) (model.CanonicalChatResponse, uuid.UUID, error) {
	started := time.Now()
	reqID := uuid.New()
	lm, candidates, err := s.Store.LoadModelCandidates(ctx, req.Model)
	if err != nil {
		return model.CanonicalChatResponse{}, reqID, err
	}
	origin := meta.Origin
	if origin == "" {
		origin = "sdk"
	}
	_ = s.Store.RecordRequestStart(ctx, reqID, meta.ScopeID, meta.ActorID, meta.ProjectID, meta.RunID, origin, meta.IdempotencyKey, lm.Code, lm.ActiveRevisionID, lm.Capability, true)

	intent := model.RouteIntent{
		Capability: model.CapabilityChat,
		Stream:     true,
		NeedTools:  len(req.Tools) > 0,
	}
	excludedRoutes := map[uuid.UUID]bool{}
	excludedCreds := map[uuid.UUID]bool{}
	var lastErr error

	for attemptNo := 1; attemptNo <= maxSafeAttempts; attemptNo++ {
		cand, leaseID, quotaGroup, selErr := s.Router.Select(ctx, candidates, intent, excludedRoutes, excludedCreds, 5*time.Minute)
		if selErr != nil {
			lastErr = selErr
			break
		}
		target, unsealErr := s.buildTarget(lm, cand, intent, leaseID, quotaGroup)
		if unsealErr != nil {
			s.Router.Release(ctx, quotaGroup, leaseID)
			excludedCreds[cand.Credential.ID] = true
			lastErr = unsealErr
			continue
		}

		attemptStart := time.Now()
		attemptID := uuid.New()
		emittedAny := false
		var ttftMS int
		wrappedChunk := func(ch model.CanonicalStreamChunk) error {
			if !emittedAny {
				emittedAny = true
				ttftMS = int(time.Since(attemptStart).Milliseconds())
			}
			if onChunk != nil {
				return onChunk(ch)
			}
			return nil
		}

		resp, callErr := s.Text.StreamChat(ctx, target, req, wrappedChunk)
		s.Router.Release(ctx, quotaGroup, leaseID)
		finished := time.Now()
		latMS := int(finished.Sub(attemptStart).Milliseconds())

		if callErr == nil {
			u := resp.Usage
			_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
				ID:                    attemptID,
				RequestID:             reqID,
				AttemptNo:             attemptNo,
				ChannelID:             &cand.Route.ChannelID,
				ChannelName:           cand.Route.ChannelName,
				RouteID:               &cand.Route.ID,
				CredentialID:          &cand.Credential.ID,
				ResolvedUpstreamModel: target.UpstreamModel,
				Protocol:              string(cand.Route.Protocol),
				UpstreamRequestID:     resp.ProviderRequestID,
				State:                 "succeeded",
				LatencyMS:             latMS,
				TTFTMS:                ttftMS,
				Usage:                 &u,
				StartedAt:             attemptStart,
				FinishedAt:            &finished,
			})
			_ = s.Store.FinalizeRequest(ctx, reqID, "settled", "", "", int(time.Since(started).Milliseconds()), 0)
			return resp, reqID, nil
		}

		lastErr = callErr
		upErr, isUp := asUpstreamError(callErr)
		state := "failed"
		failCode := "stream_error"
		canFailover := false
		if isUp {
			failCode = upErr.FailureCode
			s.Router.RecordFailure(ctx, cand.Route, cand.Credential, upErr.StatusCode, upErr.RetryAfter)
			if upErr.DefinitelyPreSend && !emittedAny {
				state = "failed_pre_send"
				canFailover = true
			} else {
				state = "unknown"
			}
		}
		_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
			ID:                    attemptID,
			RequestID:             reqID,
			AttemptNo:             attemptNo,
			ChannelID:             &cand.Route.ChannelID,
			ChannelName:           cand.Route.ChannelName,
			RouteID:               &cand.Route.ID,
			CredentialID:          &cand.Credential.ID,
			ResolvedUpstreamModel: target.UpstreamModel,
			Protocol:              string(cand.Route.Protocol),
			State:                 state,
			FailureCode:           failCode,
			FailureMessage:        truncateErr(callErr.Error()),
			LatencyMS:             latMS,
			TTFTMS:                ttftMS,
			StartedAt:             attemptStart,
			FinishedAt:            &finished,
		})
		if !canFailover {
			break
		}
		excludedRoutes[cand.Route.ID] = true
		excludedCreds[cand.Credential.ID] = true
	}

	_ = s.Store.FinalizeRequest(ctx, reqID, "failed", "stream_failed", truncateErr(errString(lastErr)), int(time.Since(started).Milliseconds()), 0)
	return model.CanonicalChatResponse{}, reqID, lastErr
}

// ExecuteEmbedding routes an embedding request with safe pre-send failover.
func (s *Service) ExecuteEmbedding(ctx context.Context, meta CallContext, req model.CanonicalEmbeddingRequest) (model.CanonicalEmbeddingResponse, uuid.UUID, error) {
	started := time.Now()
	reqID := uuid.New()
	lm, candidates, err := s.Store.LoadModelCandidates(ctx, req.Model)
	if err != nil {
		return model.CanonicalEmbeddingResponse{}, reqID, err
	}
	origin := meta.Origin
	if origin == "" {
		origin = "sdk"
	}
	_ = s.Store.RecordRequestStart(ctx, reqID, meta.ScopeID, meta.ActorID, meta.ProjectID, meta.RunID, origin, meta.IdempotencyKey, lm.Code, lm.ActiveRevisionID, model.CapabilityEmbedding, false)

	intent := model.RouteIntent{Capability: model.CapabilityEmbedding}
	excludedRoutes := map[uuid.UUID]bool{}
	excludedCreds := map[uuid.UUID]bool{}
	var lastErr error

	for attemptNo := 1; attemptNo <= maxSafeAttempts; attemptNo++ {
		cand, leaseID, quotaGroup, selErr := s.Router.Select(ctx, candidates, intent, excludedRoutes, excludedCreds, 2*time.Minute)
		if selErr != nil {
			lastErr = selErr
			break
		}
		target, unsealErr := s.buildTarget(lm, cand, intent, leaseID, quotaGroup)
		if unsealErr != nil {
			s.Router.Release(ctx, quotaGroup, leaseID)
			excludedCreds[cand.Credential.ID] = true
			lastErr = unsealErr
			continue
		}
		attemptStart := time.Now()
		attemptID := uuid.New()
		resp, callErr := s.Text.Embed(ctx, target, req)
		s.Router.Release(ctx, quotaGroup, leaseID)
		finished := time.Now()
		latMS := int(finished.Sub(attemptStart).Milliseconds())

		if callErr == nil {
			u := resp.Usage
			_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
				ID:                    attemptID,
				RequestID:             reqID,
				AttemptNo:             attemptNo,
				ChannelID:             &cand.Route.ChannelID,
				ChannelName:           cand.Route.ChannelName,
				RouteID:               &cand.Route.ID,
				CredentialID:          &cand.Credential.ID,
				ResolvedUpstreamModel: target.UpstreamModel,
				Protocol:              string(cand.Route.Protocol),
				UpstreamRequestID:     resp.ProviderRequestID,
				State:                 "succeeded",
				LatencyMS:             latMS,
				Usage:                 &u,
				StartedAt:             attemptStart,
				FinishedAt:            &finished,
			})
			_ = s.Store.FinalizeRequest(ctx, reqID, "settled", "", "", int(time.Since(started).Milliseconds()), 0)
			return resp, reqID, nil
		}
		lastErr = callErr
		upErr, isUp := asUpstreamError(callErr)
		canFailover := false
		failCode := "embedding_error"
		if isUp {
			failCode = upErr.FailureCode
			s.Router.RecordFailure(ctx, cand.Route, cand.Credential, upErr.StatusCode, upErr.RetryAfter)
			canFailover = upErr.DefinitelyPreSend
		}
		_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
			ID:                    attemptID,
			RequestID:             reqID,
			AttemptNo:             attemptNo,
			ChannelID:             &cand.Route.ChannelID,
			ChannelName:           cand.Route.ChannelName,
			RouteID:               &cand.Route.ID,
			CredentialID:          &cand.Credential.ID,
			ResolvedUpstreamModel: target.UpstreamModel,
			Protocol:              string(cand.Route.Protocol),
			State:                 "failed",
			FailureCode:           failCode,
			FailureMessage:        truncateErr(callErr.Error()),
			LatencyMS:             latMS,
			StartedAt:             attemptStart,
			FinishedAt:            &finished,
		})
		if !canFailover {
			break
		}
		excludedRoutes[cand.Route.ID] = true
		excludedCreds[cand.Credential.ID] = true
	}

	_ = s.Store.FinalizeRequest(ctx, reqID, "failed", "embedding_failed", truncateErr(errString(lastErr)), int(time.Since(started).Milliseconds()), 0)
	return model.CanonicalEmbeddingResponse{}, reqID, lastErr
}

// ExecuteMedia routes an image/video/audio submit or poll with SKU variant resolution and health tracking.
func (s *Service) ExecuteMedia(ctx context.Context, meta CallContext, req model.MediaRequest) (model.MediaResponse, uuid.UUID, error) {
	started := time.Now()
	reqID := uuid.New()
	lm, candidates, err := s.Store.LoadModelCandidates(ctx, req.Model)
	if err != nil {
		return model.MediaResponse{}, reqID, err
	}
	origin := meta.Origin
	if origin == "" {
		origin = "studio"
	}
	_ = s.Store.RecordRequestStart(ctx, reqID, meta.ScopeID, meta.ActorID, meta.ProjectID, meta.RunID, origin, meta.IdempotencyKey, lm.Code, lm.ActiveRevisionID, lm.Capability, false)

	intent := model.RouteIntent{Capability: lm.Capability, Options: req.Options}
	excludedRoutes := map[uuid.UUID]bool{}
	excludedCreds := map[uuid.UUID]bool{}
	var lastErr error

	for attemptNo := 1; attemptNo <= maxSafeAttempts; attemptNo++ {
		cand, leaseID, quotaGroup, selErr := s.Router.Select(ctx, candidates, intent, excludedRoutes, excludedCreds, 12*time.Minute)
		if selErr != nil {
			lastErr = selErr
			break
		}
		target, unsealErr := s.buildTarget(lm, cand, intent, leaseID, quotaGroup)
		if unsealErr != nil {
			s.Router.Release(ctx, quotaGroup, leaseID)
			excludedCreds[cand.Credential.ID] = true
			lastErr = unsealErr
			continue
		}
		attemptStart := time.Now()
		attemptID := uuid.New()
		resp, callErr := s.Media.Dispatch(ctx, target, req)
		s.Router.Release(ctx, quotaGroup, leaseID)
		finished := time.Now()
		latMS := int(finished.Sub(attemptStart).Milliseconds())

		if callErr == nil {
			aState := "succeeded"
			rState := "settled"
			if resp.Pending {
				aState = "pending"
				rState = "pending"
			}
			_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
				ID:                    attemptID,
				RequestID:             reqID,
				AttemptNo:             attemptNo,
				ChannelID:             &cand.Route.ChannelID,
				ChannelName:           cand.Route.ChannelName,
				RouteID:               &cand.Route.ID,
				CredentialID:          &cand.Credential.ID,
				ResolvedUpstreamModel: target.UpstreamModel,
				Protocol:              string(cand.Route.Protocol),
				UpstreamRequestID:     resp.ProviderRequestID,
				UpstreamTaskID:        resp.TaskID,
				State:                 aState,
				LatencyMS:             latMS,
				StartedAt:             attemptStart,
				FinishedAt:            &finished,
			})
			_ = s.Store.FinalizeRequest(ctx, reqID, rState, "", "", int(time.Since(started).Milliseconds()), 0)
			return resp, reqID, nil
		}

		lastErr = callErr
		upErr, isUp := asUpstreamError(callErr)
		canFailover := false
		failCode := "media_error"
		aState := "unknown"
		if isUp {
			failCode = upErr.FailureCode
			s.Router.RecordFailure(ctx, cand.Route, cand.Credential, upErr.StatusCode, upErr.RetryAfter)
			if upErr.DefinitelyPreSend && req.TaskID == "" {
				aState = "failed_pre_send"
				canFailover = true
			}
		}
		_ = s.Store.RecordAttempt(ctx, model.AttemptRecord{
			ID:                    attemptID,
			RequestID:             reqID,
			AttemptNo:             attemptNo,
			ChannelID:             &cand.Route.ChannelID,
			ChannelName:           cand.Route.ChannelName,
			RouteID:               &cand.Route.ID,
			CredentialID:          &cand.Credential.ID,
			ResolvedUpstreamModel: target.UpstreamModel,
			Protocol:              string(cand.Route.Protocol),
			State:                 aState,
			FailureCode:           failCode,
			FailureMessage:        truncateErr(callErr.Error()),
			LatencyMS:             latMS,
			StartedAt:             attemptStart,
			FinishedAt:            &finished,
		})
		if !canFailover {
			break
		}
		excludedRoutes[cand.Route.ID] = true
		excludedCreds[cand.Credential.ID] = true
	}

	_ = s.Store.FinalizeRequest(ctx, reqID, "failed", "media_failed", truncateErr(errString(lastErr)), int(time.Since(started).Milliseconds()), 0)
	return model.MediaResponse{}, reqID, lastErr
}

func (s *Service) buildTarget(lm model.LogicalModel, cand catalog.Candidate, intent model.RouteIntent, leaseID, quotaGroup string) (model.ResolvedTarget, error) {
	secret, err := s.Store.UnsealCredential(cand.Credential)
	if err != nil {
		return model.ResolvedTarget{}, err
	}
	upstreamModel := catalog.ResolveVariant(cand.Route, intent.Options)
	if upstreamModel == "" {
		return model.ResolvedTarget{}, fmt.Errorf("%w: no matching variant for %s", model.ErrUnsupportedFeature, lm.Code)
	}
	allowPrivate := s.AllowLocal
	if v, ok := cand.Route.ChannelExtra["allow_private_network"].(bool); ok && v {
		allowPrivate = true
	}
	return model.ResolvedTarget{
		Model:         lm,
		Route:         cand.Route,
		Credential:    cand.Credential,
		Secret:        secret,
		UpstreamModel: upstreamModel,
		BaseURL:       cand.Route.ChannelBaseURL,
		Headers:       cand.Route.ChannelHeaders,
		AllowPrivate:  allowPrivate,
		LeaseID:       leaseID,
		QuotaGroup:    quotaGroup,
	}, nil
}

func asUpstreamError(err error) (*adapter.UpstreamError, bool) {
	var up *adapter.UpstreamError
	if errors.As(err, &up) {
		return up, true
	}
	return nil, false
}

func truncateErr(s string) string {
	if len(s) > 500 {
		return s[:500]
	}
	return s
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}
