// Package httpapi provides the public JSON transport protocol and request security.
package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

// Problem is the public RFC 9457 error contract; internal errors never become detail.
type Problem struct {
	Type      string         `json:"type"`
	Title     string         `json:"title"`
	Status    int            `json:"status"`
	Code      string         `json:"code"`
	Detail    string         `json:"detail"`
	RequestID string         `json:"request_id"`
	Meta      map[string]any `json:"meta,omitempty"`
}

// WriteProblem aborts a request with the stable error and request identifier.
func WriteProblem(c *gin.Context, status int, code string, meta map[string]any) {
	problem := Problem{Type: "https://glowloom.local/errors/" + code, Title: http.StatusText(status), Status: status, Code: code, Detail: http.StatusText(status), RequestID: c.GetString("request_id"), Meta: meta}
	c.Header("Content-Type", "application/problem+json")
	c.AbortWithStatusJSON(status, problem)
}

// PathUUID parses a nonzero route identity or writes the public invalid-request error.
func PathUUID(c *gin.Context, name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param(name))
	if err != nil || id == uuid.Nil {
		WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
		return uuid.Nil, false
	}
	return id, true
}

// SingleValueQuery reports whether every supplied query key is declared and has one value.
func SingleValueQuery(query url.Values, allowed ...string) bool {
	for key, values := range query {
		if len(values) != 1 || !slices.Contains(allowed, key) {
			return false
		}
	}
	return true
}

// Middleware owns request IDs, public panic recovery and write Origin/key checks.
func Middleware(origin string) gin.HandlerFunc {
	return func(c *gin.Context) {
		id := c.GetHeader("X-Request-Id")
		if _, err := uuid.Parse(id); err != nil {
			id = uuid.NewString()
		}
		c.Set("request_id", id)
		c.Header("X-Request-Id", id)
		defer func() {
			if recover() != nil {
				c.Set("request_panic", true)
				if !c.Writer.Written() {
					WriteProblem(c, http.StatusInternalServerError, "internal_error", nil)
				}
				c.Abort()
			}
		}()
		if c.FullPath() == "" {
			c.Next()
			return
		}
		// Internal service routes enforce their own directional identity and replay
		// contracts. Browser Origin and idempotency headers do not identify them.
		if strings.HasPrefix(c.FullPath(), "/internal/") {
			c.Next()
			return
		}
		if c.Request.Method == http.MethodPost || c.Request.Method == http.MethodPut || c.Request.Method == http.MethodPatch || c.Request.Method == http.MethodDelete {
			if c.GetHeader("Origin") != origin || origin == "" {
				WriteProblem(c, 403, "origin_forbidden", nil)
				return
			}
			key, err := uuid.Parse(c.GetHeader("Idempotency-Key"))
			if err != nil || key == uuid.Nil {
				WriteProblem(c, 422, "invalid_idempotency_key", nil)
				return
			}
		}
		c.Next()
	}
}

// Decode reads a single JSON value under the default request limit.
func Decode(c *gin.Context, out any) bool {
	return DecodeLimit(c, out, 1<<20)
}

// DecodeLimit uses the public JSON contract with an endpoint-specific body limit.
func DecodeLimit(c *gin.Context, out any, maxBytes int64) bool {
	contentType, _, err := mime.ParseMediaType(c.GetHeader("Content-Type"))
	if err != nil || contentType != "application/json" {
		WriteProblem(c, http.StatusUnsupportedMediaType, "unsupported_media_type", nil)
		return false
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, maxBytes)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		writeDecodeProblem(c, err)
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		writeDecodeProblem(c, err)
		return false
	}
	return true
}

func writeDecodeProblem(c *gin.Context, err error) {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		WriteProblem(c, http.StatusRequestEntityTooLarge, "request_too_large", nil)
		return
	}
	WriteProblem(c, http.StatusUnprocessableEntity, "invalid_request", nil)
}
