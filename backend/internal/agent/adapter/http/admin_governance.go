package http

import (
	"bytes"
	"io"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"

	app "github.com/StephenQiu30/glowloom-server/backend/internal/agent/application"

	identityhttp "github.com/StephenQiu30/glowloom-server/backend/internal/identity/adapter/http"
	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/httpapi"
)

const maxGovernanceBodyBytes = 2 << 20 // 2 MiB

func normalizeAgentHTTPOrigin(raw string) string {
	if override := strings.TrimSpace(os.Getenv("GLOWLOOM_AGENT_HTTP_ORIGIN")); override != "" {
		return strings.TrimRight(override, "/")
	}
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return ""
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return trimmed
	}
	switch strings.ToLower(parsed.Scheme) {
	case "grpc":
		parsed.Scheme = "http"
		if parsed.Port() == "4402" {
			parsed.Host = parsed.Hostname() + ":4401"
		}
	case "grpcs":
		parsed.Scheme = "https"
		if parsed.Port() == "4402" {
			parsed.Host = parsed.Hostname() + ":4401"
		}
	}
	return strings.TrimRight(parsed.String(), "/")
}

// AdminGovernanceProxy provides a minimal platform_admin-authenticated forwarder
// from Go's `/api/platform/agent-governance/*` to Agent's autonomous governance API
// (`/internal/admin/governance/*`), keeping all memory, HITL, and Evals
// business logic completely decoupled inside Agent (Design 58 §4.4).
type AdminGovernanceProxy struct {
	source       app.GovernanceReader
	agentOrigin  string
	serviceToken string
	client       *http.Client
}

// RegisterAdminGovernance mounts the thin platform_admin governance proxy on the
// authenticated API group.
func RegisterAdminGovernance(group *gin.RouterGroup, agentOrigin, serviceToken string, source app.GovernanceReader) {
	proxy := &AdminGovernanceProxy{
		source:       source,
		agentOrigin:  normalizeAgentHTTPOrigin(agentOrigin),
		serviceToken: strings.TrimSpace(serviceToken),
		client: &http.Client{
			Timeout: 60 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
	routes := group.Group("/platform/agent-governance")
	routes.Any("/*path", proxy.handle)
}

func (p *AdminGovernanceProxy) handle(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	principal := identityhttp.Principal(c)
	if principal.PlatformRole != "platform_admin" {
		httpapi.WriteProblem(c, http.StatusForbidden, "forbidden", nil)
		return
	}
	if key, ok := strings.CutPrefix(c.Param("path"), "/hitl/reviews/"); ok {
		if c.Request.Method != http.MethodGet {
			httpapi.WriteProblem(c, http.StatusMethodNotAllowed, "method_not_allowed", nil)
			return
		}
		rid, runErr := uuid.Parse(key)
		pid, projectErr := uuid.Parse(c.Query("projectId"))
		if runErr != nil || projectErr != nil || rid == uuid.Nil || pid == uuid.Nil {
			httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_request", nil)
			return
		}
		if p.source == nil {
			httpapi.WriteProblem(c, http.StatusServiceUnavailable, "agent_unavailable", nil)
			return
		}
		review, err := p.source.ReviewRun(c.Request.Context(), principal, pid, rid)
		send(c, review, err)
		return
	}
	if p.agentOrigin == "" || p.serviceToken == "" {
		httpapi.WriteProblem(c, http.StatusServiceUnavailable, "agent_unavailable", nil)
		return
	}
	switch c.Request.Method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		httpapi.WriteProblem(c, http.StatusMethodNotAllowed, "method_not_allowed", nil)
		return
	}

	rawPath := c.Param("path")
	decodedPath, unescapeErr := url.PathUnescape(rawPath)
	if unescapeErr != nil || rawPath == "" || rawPath == "/" ||
		strings.Contains(rawPath, "..") || strings.Contains(decodedPath, "..") ||
		strings.ContainsAny(rawPath, "\\#\x00") || strings.ContainsAny(decodedPath, "\\#\x00") {
		httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_request", nil)
		return
	}
	cleaned := path.Clean("/internal/admin/governance" + decodedPath)
	if !strings.HasPrefix(cleaned, "/internal/admin/governance/") {
		httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_request", nil)
		return
	}
	targetURL, err := url.Parse(p.agentOrigin + cleaned)
	if err != nil {
		httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_request", nil)
		return
	}
	targetURL.RawQuery = c.Request.URL.RawQuery

	var bodyReader io.Reader
	if c.Request.Body != nil {
		limited := io.LimitReader(c.Request.Body, maxGovernanceBodyBytes+1)
		payload, readErr := io.ReadAll(limited)
		if readErr != nil {
			httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_request", nil)
			return
		}
		if len(payload) > maxGovernanceBodyBytes {
			httpapi.WriteProblem(c, http.StatusRequestEntityTooLarge, "payload_too_large", nil)
			return
		}
		if len(payload) > 0 {
			bodyReader = bytes.NewReader(payload)
		}
	}

	req, err := http.NewRequestWithContext(c.Request.Context(), c.Request.Method, targetURL.String(), bodyReader)
	if err != nil {
		httpapi.WriteProblem(c, http.StatusBadGateway, "agent_unavailable", nil)
		return
	}
	req.Header.Set("Authorization", "Bearer "+p.serviceToken)
	req.Header.Set("X-Glowloom-Admin-Actor", principal.ID.String())
	// Administrative access alone grants no access to a creator's runs.
	if key, ok := strings.CutPrefix(cleaned, "/internal/admin/governance/evals/capture-run/"); ok {
		run, runErr := uuid.Parse(key)
		pid, projectErr := uuid.Parse(c.Query("projectId"))
		if runErr != nil || projectErr != nil || pid == uuid.Nil || run == uuid.Nil {
			httpapi.WriteProblem(c, http.StatusBadRequest, "invalid_request", nil)
			return
		}
		if p.source == nil || req.Method != http.MethodPost {
			httpapi.WriteProblem(c, http.StatusForbidden, "forbidden", nil)
			return
		}
		auth, err := p.source.ReadAuthority(c.Request.Context(), principal, pid, run)
		if err != nil || auth.RootRunID != run || auth.Scope.ActorID != principal.ID || auth.Scope.OrgID != principal.OrgID || auth.Scope.ScopeID != principal.ScopeID || auth.Scope.ProjectID != pid {
			httpapi.WriteProblem(c, http.StatusNotFound, "agent_not_found", nil)
			return
		}
		req.Header.Set("X-Glowloom-Eval-Project", pid.String())
		req.Header.Set("X-Glowloom-Eval-Run", run.String())
		req.Header.Set("X-Glowloom-Eval-Scope", principal.ScopeID.String())
		req.Header.Set("X-Glowloom-Eval-Org", principal.OrgID.String())
	}

	if ct := c.GetHeader("Content-Type"); ct != "" {
		req.Header.Set("Content-Type", ct)
	} else if bodyReader != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := p.client.Do(req)
	if err != nil {
		httpapi.WriteProblem(c, http.StatusBadGateway, "agent_unavailable", nil)
		return
	}
	defer func() { _ = resp.Body.Close() }()

	const maxGovernanceResponseBytes = 8 << 20
	respBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxGovernanceResponseBytes+1))
	if err != nil || len(respBytes) > maxGovernanceResponseBytes {
		httpapi.WriteProblem(c, http.StatusBadGateway, "agent_unavailable", nil)
		return
	}
	contentType := resp.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/json; charset=utf-8"
	}
	c.Data(resp.StatusCode, contentType, respBytes)
}

// @Summary 核对运行决定、执行与费用
// @ID reviewAgentRun
// @Tags agent-governance
// @Produce json
// @Param runId path string true "原运行 ID"
// @Param projectId query string true "项目 ID"
// @Success 200 {object} app.RunReview
// @Router /api/platform/agent-governance/hitl/reviews/{runId} [get]
