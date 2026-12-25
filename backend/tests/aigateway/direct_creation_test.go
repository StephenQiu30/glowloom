package aigateway_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/StephenQiu30/glowloom-server/backend/internal/app/aigateway"
	operationhttp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/http"
	operation "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	agentpb "github.com/StephenQiu30/glowloom-server/backend/internal/platform/agentcontract"
)

type directAdmissionFunc func(context.Context, *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error)

func (admit directAdmissionFunc) AdmitDirectCreation(ctx context.Context, command *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error) {
	return admit(ctx, command)
}

func TestOrdinaryCreationRequiresAgentAdmission(t *testing.T) {
	router := gin.New()
	(aigateway.Creation{}).RegisterCreation(router.Group("/api"))
	id := uuid.NewString()
	for _, route := range []struct{ path, body string }{
		{"/projects/" + id + "/free-operations", `{"capability":"image.generate"}`},
		{"/projects/" + id + "/quotes", `{"items":[{"capability":"video.generate"}]}`},
		{"/operations/" + id + "/confirm", `{"project_id":"` + id + `"}`},
		{"/batches/" + id + "/confirm", `{"project_id":"` + id + `"}`},
	} {
		t.Run(route.path, func(t *testing.T) {
			request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api"+route.path, bytes.NewBufferString(route.body))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Idempotency-Key", id)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			require.Equal(t, http.StatusServiceUnavailable, response.Code, response.Body.String())
			require.Contains(t, response.Body.String(), "dependency_unavailable")
		})
	}
}

func TestDirectCreationAdmissionSeparatesAgentQuotesAndPreservesReplay(t *testing.T) {
	db, store, _, actor := fixture(t)
	project := entrypointProject(t, db, actor)
	entrypointSession(t, db, actor)
	model := mediaModel(t, store, "image.generate", "provider_success_v1")
	creation := aigateway.Creation{Runtime: &aigateway.Runtime{DB: db, Objects: fixtureMediaStorage(t, db), Provider: providerFunc(textProvider)}}
	var actions []agentpb.DirectCreationAction
	agentUnavailable := false
	creation.DirectAdmission = directAdmissionFunc(func(ctx context.Context, request *agentpb.DirectCreationRequest) (*agentpb.DirectCreationResponse, error) {
		actions = append(actions, request.GetAction())
		require.Equal(t, actor.SessionID.String(), request.GetActor().GetSessionId())
		if agentUnavailable {
			return nil, errors.New("unavailable")
		}
		return creation.ExecuteDirectCreation(ctx, request)
	})
	router := creationRouter(creation, actor)
	post := func(path, key string, payload any, status int, out any) {
		t.Helper()
		body, err := json.Marshal(payload)
		require.NoError(t, err)
		req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api"+path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", key)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		require.Equal(t, status, response.Code, response.Body.String())
		if out != nil {
			require.NoError(t, json.Unmarshal(response.Body.Bytes(), out))
		}
	}
	input := operationhttp.QuoteItemRequest{
		ModelKey: model.Name, Capability: model.Capability, Mode: "text2image",
		Prompt: "fixed ordinary form prompt", Params: json.RawMessage(`{}`), OutputCount: 1,
	}
	quotePath := "/projects/" + project.String() + "/free-operations"
	confirmBody := map[string]uuid.UUID{"project_id": project}
	agentUnavailable = true
	post(quotePath, "direct-unavailable", input, http.StatusServiceUnavailable, nil)
	agentUnavailable = false
	var quote, replay operationhttp.QuoteResponse
	post(quotePath, "direct-quote", input, http.StatusCreated, &quote)
	post(quotePath, "direct-quote", input, http.StatusCreated, &replay)
	require.Equal(t, quote.OperationID, replay.OperationID)
	var count int
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold h JOIN ai.request r ON r.id=h.request_id WHERE r.scope_id=?", actor.ScopeID).Scan(&count).Error)
	require.Zero(t, count)
	confirmPath := "/operations/" + quote.OperationID.String() + "/confirm"
	agentUnavailable = true
	post(confirmPath, "direct-confirm", confirmBody, http.StatusServiceUnavailable, nil)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold WHERE request_id=?", quote.OperationID).Scan(&count).Error)
	require.Zero(t, count)
	agentUnavailable = false
	for range 2 {
		post(confirmPath, "direct-confirm", confirmBody, http.StatusOK, nil)
	}
	var batch operation.CreateBatchFreeQuoteResult
	post("/projects/"+project.String()+"/quotes", "direct-batch", map[string]any{"items": []operationhttp.QuoteItemRequest{input, input}}, http.StatusCreated, &batch)
	require.NotNil(t, batch.BatchID)
	post("/batches/"+batch.BatchID.String()+"/confirm", "direct-batch-confirm", map[string]any{
		"project_id": project, "exclude_operation_ids": []uuid.UUID{*batch.Items[1].OperationID},
	}, http.StatusOK, nil)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold h JOIN ai.request r ON r.id=h.request_id WHERE r.scope_id=?", actor.ScopeID).Scan(&count).Error)
	require.Equal(t, 2, count, "one single confirmation and one included batch item")
	require.NoError(t, db.Raw("SELECT count(*) FROM agent_business.run_authorization WHERE scope->>'actor_id'=?", actor.ID.String()).Scan(&count).Error)
	require.Zero(t, count)

	agentCreation := creation
	agentCreation.Run, agentCreation.Origin = uuid.New(), "agent"
	owned, err := agentCreation.Quote(t.Context(), actor, project, "agent-owned", input)
	require.NoError(t, err)
	post(quotePath, "agent-owned", input, http.StatusForbidden, nil)
	post("/operations/"+owned.OperationID.String()+"/confirm", "direct-with-agent-quote", confirmBody, http.StatusForbidden, nil)
	require.NoError(t, db.Raw("SELECT count(*) FROM ai.hold WHERE request_id=?", owned.OperationID).Scan(&count).Error)
	require.Zero(t, count)
	require.Contains(t, actions, agentpb.DirectCreationAction_DIRECT_CREATION_ACTION_BATCH_QUOTE)
	require.Contains(t, actions, agentpb.DirectCreationAction_DIRECT_CREATION_ACTION_BATCH_CONFIRM)
}
