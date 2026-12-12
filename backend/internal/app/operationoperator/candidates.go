package operationoperator

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
)

type tlsExport struct {
	CredentialID uuid.UUID      `json:"credential_binding_id"`
	Requests     []tlsCandidate `json:"requests"`
}

// TLS rows help locate original requests. They never establish usage, cost, or
// ownership over a legacy submission by themselves.
type tlsCandidate struct {
	RequestID        string    `json:"request_id"`
	Model            string    `json:"model_name"`
	RequestStartedAt time.Time `json:"request_started_at"`
	ResultReference  string    `json:"result_reference"`
	HTTPStatus       int       `json:"http_status,omitempty"`
}

func readTLSExport(path string) (tlsExport, error) {
	var result tlsExport
	if path == "" {
		return result, nil
	}
	file, err := os.Open(path)
	if err != nil {
		return result, fmt.Errorf("open original-account TLS export: %w", err)
	}
	defer func() { _ = file.Close() }()
	const limit = 2 << 20
	reader := &io.LimitedReader{R: file, N: limit + 1}
	decoder := json.NewDecoder(reader)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&result); err != nil {
		return result, fmt.Errorf("decode original-account TLS export: %w", err)
	}
	if decoder.Decode(new(any)) != io.EOF || reader.N <= 0 || result.CredentialID == uuid.Nil ||
		len(result.Requests) == 0 || len(result.Requests) > 5000 {
		return result, errors.New("invalid or oversized original-account TLS export")
	}
	seen := make(map[string]bool, len(result.Requests))
	for _, request := range result.Requests {
		if request.RequestStartedAt.IsZero() || seen[request.RequestID] ||
			!validTLSField(request.RequestID) || !validTLSField(request.Model) || !validTLSField(request.ResultReference) ||
			(request.HTTPStatus != 0 && (request.HTTPStatus < 100 || request.HTTPStatus > 599)) {
			return result, errors.New("invalid or duplicate request in original-account TLS export")
		}
		seen[request.RequestID] = true
	}
	return result, nil
}

func validTLSField(s string) bool {
	return s != "" && len(s) <= 256 && strings.TrimSpace(s) == s && !strings.ContainsAny(s, "\x00\r\n")
}

func addTLSCandidates(rows []report, export tlsExport) error {
	if len(export.Requests) == 0 {
		return nil
	}
	const searchWindow = 30 * time.Second
	matchingAccount := false
	for i := range rows {
		row := &rows[i]
		if row.CredentialID != export.CredentialID {
			continue
		}
		matchingAccount = true
		if len(row.Calls) != 1 || row.Calls[0].Action != "submit" {
			continue
		}
		call := row.Calls[0]
		for _, request := range export.Requests {
			if request.Model != row.ProviderModel {
				continue
			}
			if call.ProviderRequestID != "" {
				if request.RequestID == call.ProviderRequestID {
					row.TLSCandidates = append(row.TLSCandidates, request)
				}
				continue
			}
			if call.DispatchStartedAt != nil && request.RequestStartedAt.Sub(*call.DispatchStartedAt).Abs() <= searchWindow {
				row.TLSCandidates = append(row.TLSCandidates, request)
			}
		}
	}
	if !matchingAccount {
		return errors.New("TLS export credential binding does not match any selected Operation")
	}
	return nil
}
