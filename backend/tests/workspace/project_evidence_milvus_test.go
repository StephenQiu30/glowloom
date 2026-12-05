package workspace_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	gateway "github.com/StephenQiu30/glowloom-server/backend/internal/execution/gateway/domain"
)

func provisionEvidenceCollection(ctx context.Context, t *testing.T, rawOrigin string) {
	t.Helper()
	origin, err := url.Parse(rawOrigin)
	require.NoError(t, err)
	require.True(t, origin.Scheme == "http" && origin.Hostname() == "127.0.0.1" && origin.User == nil &&
		(origin.Path == "" || origin.Path == "/") && origin.RawQuery == "" && origin.Fragment == "", "expected an isolated loopback Milvus origin")
	client := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	post := func(operation string, body any) json.RawMessage {
		t.Helper()
		data, err := json.Marshal(body)
		require.NoError(t, err)
		endpoint := *origin
		endpoint.Path = "/v2/vectordb/collections/" + operation
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewReader(data))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		require.NoError(t, err)
		defer func() { _ = res.Body.Close() }()
		require.Equal(t, http.StatusOK, res.StatusCode, operation)
		var result struct {
			Code    *int            `json:"code"`
			Message string          `json:"message"`
			Data    json.RawMessage `json:"data"`
		}
		require.NoError(t, json.NewDecoder(res.Body).Decode(&result), operation)
		require.NotNil(t, result.Code, operation)
		require.Zero(t, *result.Code, "%s: %s", operation, result.Message)
		return result.Data
	}

	const collection, field = "agent_project_evidence", "vector"
	target := map[string]string{"collectionName": collection}
	var status struct {
		Has *bool `json:"has"`
	}
	require.NoError(t, json.Unmarshal(post("has", target), &status))
	require.NotNil(t, status.Has)
	if !*status.Has {
		varchar := func(name, size string) map[string]any {
			return map[string]any{"fieldName": name, "dataType": "VarChar", "elementTypeParams": map[string]string{"max_length": size}}
		}
		id := varchar("id", "36")
		id["isPrimary"] = true
		fields := []map[string]any{
			id, varchar("org_id", "36"), varchar("project_id", "36"), varchar("generation", "36"),
			varchar("release_id", "36"), varchar("profile", "128"), varchar("kind", "48"),
			{"fieldName": field, "dataType": "FloatVector", "elementTypeParams": map[string]string{"dim": strconv.Itoa(gateway.EmbeddingDimensions)}},
		}
		fields = append(fields, varchar("source_id", "36"), varchar("source_version", "64"), map[string]any{"fieldName": "part", "dataType": "Int64"})
		post("create", map[string]any{
			"collectionName": collection,
			"schema": map[string]any{
				"autoId": false, "enableDynamicField": false, "fields": fields,
			},
			"indexParams": []map[string]string{{"fieldName": field, "indexName": "evidence_cosine", "metricType": "COSINE", "indexType": "FLAT"}},
			"params":      map[string]string{"consistencyLevel": "Strong"},
		})
	}
	post("load", target)
}
