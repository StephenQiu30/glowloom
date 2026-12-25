package aigateway

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	billingdomain "github.com/StephenQiu30/glowloom-server/backend/internal/execution/billing/domain"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	identity "github.com/StephenQiu30/glowloom-server/backend/internal/identity/application"
	identitydomain "github.com/StephenQiu30/glowloom-server/backend/internal/identity/domain"
	contract "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

// DirectCreationAdmission submits an ordinary form command to Agent.
type DirectCreationAdmission interface {
	AdmitDirectCreation(context.Context, *contract.DirectCreationRequest) (*contract.DirectCreationResponse, error)
}

func (c Creation) directQuote(ctx *gin.Context, project uuid.UUID, action contract.DirectCreationAction, items []operationhttp.QuoteItemRequest) {
	payload, err := json.Marshal(items)
	if err != nil {
		creationProblem(ctx, domain.ErrInvalid)
		return
	}
	c.admitDirect(ctx, project, &contract.DirectCreationRequest{Action: action, QuoteItemsJSON: payload})
}

func (c Creation) admitDirect(ctx *gin.Context, project uuid.UUID, command *contract.DirectCreationRequest) {
	if c.DirectAdmission == nil {
		httpapi.WriteProblem(ctx, http.StatusServiceUnavailable, "dependency_unavailable", nil)
		return
	}
	actor := identityhttp.Principal(ctx)
	command.Actor = &contract.DirectCreationActor{
		Identity: &contract.Identity{
			ActorID: actor.ID.String(), OrgID: actor.OrgID.String(),
			ScopeID: actor.ScopeID.String(), ProjectID: project.String(),
		},
		SessionID: actor.SessionID.String(), CredentialEpoch: actor.CredentialEpoch,
		PlatformEpoch: actor.PlatformEpoch, PlatformRole: actor.PlatformRole, Role: string(actor.Role),
	}
	command.IdempotencyKey = ctx.GetHeader("Idempotency-Key")
	response, err := c.DirectAdmission.AdmitDirectCreation(ctx.Request.Context(), command)
	status := int(response.GetStatusCode())
	if err != nil || status < 200 || status > 599 {
		httpapi.WriteProblem(ctx, http.StatusServiceUnavailable, "dependency_unavailable", nil)
		return
	}
	if response.ProblemCode != "" {
		httpapi.WriteProblem(ctx, status, response.ProblemCode, nil)
		return
	}
	ctx.Data(status, "application/json", response.PayloadJSON)
}

// ExecuteDirectCreation runs the Agent callback against the same Go authority as
// the conversational tools. This command cannot claim a Run or approve one.
func (c Creation) ExecuteDirectCreation(ctx context.Context, in *contract.DirectCreationRequest) (*contract.DirectCreationResponse, error) {
	who := in.GetActor()
	ids := who.GetIdentity()
	actor := identity.Principal{CredentialEpoch: who.GetCredentialEpoch(), PlatformEpoch: who.GetPlatformEpoch(),
		PlatformRole: who.GetPlatformRole(), Role: identitydomain.Role(who.GetRole())}
	var project uuid.UUID
	for _, item := range []struct {
		raw string
		id  *uuid.UUID
	}{
		{ids.GetActorID(), &actor.ID}, {ids.GetOrgID(), &actor.OrgID},
		{ids.GetScopeID(), &actor.ScopeID}, {ids.GetProjectID(), &project},
		{who.GetSessionID(), &actor.SessionID},
	} {
		id, err := uuid.Parse(item.raw)
		if err != nil {
			return directCreationProblem(domain.ErrInvalid), nil
		}
		*item.id = id
	}
	if c.Run != uuid.Nil || c.Runtime == nil {
		return directCreationProblem(domain.ErrForbidden), nil
	}
	key := in.GetIdempotencyKey()
	var result any
	var err error
	status := http.StatusOK
	switch in.GetAction() {
	case contract.DirectCreationQuote, contract.DirectCreationBatchQuote:
		status = http.StatusCreated
		// These DTOs were already decoded by Go's public boundary. Decode the
		// normalized DTO fields without treating zero values as new browser input.
		type quoteItem operationhttp.QuoteItemRequest
		var decoded []quoteItem
		if json.Unmarshal(in.GetQuoteItemsJSON(), &decoded) != nil || len(decoded) == 0 {
			return directCreationProblem(domain.ErrInvalid), nil
		}
		if in.GetAction() == contract.DirectCreationQuote {
			if len(decoded) != 1 {
				return directCreationProblem(domain.ErrInvalid), nil
			}
			quote, quoteErr := c.Quote(ctx, actor, project, key, operationhttp.QuoteItemRequest(decoded[0]))
			result, err = operationhttp.NewQuoteResponse(quote), quoteErr
		} else {
			items := make([]operationhttp.QuoteItemRequest, len(decoded))
			for i, item := range decoded {
				items[i] = operationhttp.QuoteItemRequest(item)
			}
			result, err = c.BatchQuote(ctx, actor, project, key, items)
		}
	case contract.DirectCreationConfirm, contract.DirectCreationBatchConfirm:
		id, parseErr := uuid.Parse(in.GetOperationID())
		if parseErr != nil || id == uuid.Nil {
			return directCreationProblem(domain.ErrInvalid), nil
		}
		if in.GetAction() == contract.DirectCreationConfirm {
			result, err = c.confirmDirect(ctx, actor, project, id, key)
		} else {
			exclude := make([]uuid.UUID, 0, len(in.GetExcludedOperationIDs()))
			for _, raw := range in.GetExcludedOperationIDs() {
				item, parseErr := uuid.Parse(raw)
				if parseErr != nil || item == uuid.Nil {
					return directCreationProblem(domain.ErrInvalid), nil
				}
				exclude = append(exclude, item)
			}
			result, err = c.ConfirmBatch(ctx, actor, project, id, key, exclude)
		}
	default:
		err = domain.ErrInvalid
	}
	if err != nil {
		return directCreationProblem(err), nil
	}
	payload, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	return &contract.DirectCreationResponse{StatusCode: int32(status), PayloadJSON: payload}, nil
}

func (c Creation) confirmDirect(ctx context.Context, actor identity.Principal, project, id uuid.UUID, key string) (operationhttp.ConfirmResponse, error) {
	record, err := c.Confirm(ctx, actor, project, id, key)
	if err != nil {
		return operationhttp.ConfirmResponse{}, err
	}
	wallet, err := c.store(c.Runtime.DB, actor).Wallet(ctx, record.Scope)
	if err != nil {
		return operationhttp.ConfirmResponse{}, err
	}
	available, _ := wallet["available"].(int64)
	return operationhttp.ConfirmResponse{ReservationID: record.ID, AvailableMicros: available * billingdomain.MicrosPerCredit, BudgetRevision: 1}, nil
}

func directCreationProblem(err error) *contract.DirectCreationResponse {
	status, code := creationProblemCode(err)
	return &contract.DirectCreationResponse{StatusCode: int32(status), ProblemCode: code}
}
