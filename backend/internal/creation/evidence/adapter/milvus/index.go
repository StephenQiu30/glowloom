// Package milvus implements the project evidence index using the Milvus v2 REST API.
package milvus

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/creation/evidence"
)

const collection = "project_evidence_v1"

// Index communicates only with the configured Milvus server.
type Index struct {
	origin, token string
	client        *http.Client
}

// New constructs a bounded client for a pre-provisioned collection.
func New(origin, token string) (*Index, error) {
	u, err := url.Parse(origin)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.Trim(u.Path, "/") != "" {
		return nil, errors.New("invalid Milvus origin")
	}
	return &Index{origin: strings.TrimRight(origin, "/"), token: token, client: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func (m *Index) call(ctx context.Context, op string, body map[string]any, out any) error {
	body["collectionName"] = collection
	raw, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.origin+"/v2/vectordb/entities/"+op, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if m.token != "" {
		req.Header.Set("Authorization", "Bearer "+m.token)
	}
	res, err := m.client.Do(req)
	if err != nil {
		return fmt.Errorf("milvus %s: %w", op, err)
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("milvus %s HTTP %d", op, res.StatusCode)
	}
	var reply struct {
		Code *int
		Data json.RawMessage
	}
	if err = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&reply); err != nil {
		return err
	}
	if reply.Code == nil {
		return errors.New("missing Milvus response code")
	}
	if *reply.Code != 0 {
		return fmt.Errorf("milvus %s code %d", op, *reply.Code)
	}
	if out != nil {
		return json.Unmarshal(reply.Data, out)
	}
	return nil
}

// Upsert reuses the same manifest ID on worker retries.
func (m *Index) Upsert(ctx context.Context, s evidence.VectorScope, id uuid.UUID, kind string, vector []float32) error {
	row := struct {
		evidence.VectorScope
		ID        uuid.UUID `json:"id"`
		Kind      string    `json:"kind"`
		Embedding []float32 `json:"embedding"`
	}{s, id, kind, vector}
	var ack struct{ UpsertCount int }
	if err := m.call(ctx, "upsert", map[string]any{"data": []any{row}}, &ack); err != nil {
		return err
	}
	if ack.UpsertCount != 1 {
		return errors.New("milvus did not acknowledge one vector")
	}
	return nil
}

// Search returns the ordered IDs of matching vectors. COSINE scores grow with similarity.
func (m *Index) Search(ctx context.Context, s evidence.VectorScope, kinds []string, vector []float32) ([]uuid.UUID, error) {
	filter := fmt.Sprintf("org_id == %q and project_id == %q and generation == %q and release_id == %q and profile == %q", s.OrgID.String(), s.ProjectID.String(), s.Generation.String(), s.ReleaseID.String(), s.Profile)
	if len(kinds) > 0 {
		encoded, err := json.Marshal(kinds)
		if err != nil {
			return nil, err
		}
		filter += " and kind in " + string(encoded)
	}
	var hits []struct {
		ID       uuid.UUID
		Distance float64
	}
	err := m.call(ctx, "search", map[string]any{"annsField": "embedding", "data": [][]float32{vector}, "filter": filter, "limit": 20, "consistencyLevel": "Strong", "outputFields": []string{"id"}}, &hits)
	if err != nil {
		return nil, err
	}
	ids := make([]uuid.UUID, 0, len(hits))
	for _, h := range hits {
		if h.ID != uuid.Nil && h.Distance >= 0.40 && !slices.Contains(ids, h.ID) {
			ids = append(ids, h.ID)
		}
	}
	return ids, nil
}

// Delete is idempotent even if a staged write never reached Milvus.
func (m *Index) Delete(ctx context.Context, id uuid.UUID) error {
	return m.call(ctx, "delete", map[string]any{"filter": fmt.Sprintf("id == %q", id.String())}, nil)
}
