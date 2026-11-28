package operation_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/adapter/staging"
	"github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	mediaapp "github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

func TestM1StagedIngestReaderRejectsUnverifiedImage(t *testing.T) {
	for _, behavior := range []string{"complete", "false_mime", "false_hash", "truncated", "large_dimensions", "wrong_receipt", "cancelled"} {
		t.Run(behavior, func(t *testing.T) {
			var encoded bytes.Buffer
			width := 2
			if behavior == "large_dimensions" {
				width = 8193
			}
			if err := png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, width, 2))); err != nil {
				t.Fatal(err)
			}
			data := encoded.Bytes()
			if behavior == "truncated" {
				data = data[:len(data)-16]
			}
			digest := sha256.Sum256(data)
			receipt := codexTestReceipt(codexTestInput().Identity)
			receipt.Outputs[0] = application.ProviderReceiptOutput{Sequence: 1, SizeBytes: int64(len(data)), MIMEType: "image/png", SHA256: hex.EncodeToString(digest[:])}
			if behavior == "false_mime" {
				receipt.Outputs[0].MIMEType = "image/jpeg"
			}
			if behavior == "false_hash" {
				receipt.Outputs[0].SHA256 = strings.Repeat("a", 64)
			}
			source := stagedReaderFixture{output: receipt.Outputs[0], data: data}
			if behavior == "wrong_receipt" {
				source.output.SHA256 = strings.Repeat("b", 64)
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			if behavior == "cancelled" {
				cancel()
			}
			artifact, err := staging.NewIngestReader(source).Bind(ctx, receipt.Identity.OperationID, 1, receiptPayload(t, receipt))
			if err != nil {
				t.Fatal(err)
			}
			got, err := artifact.Download(ctx)
			if behavior != "complete" {
				if err == nil || got != nil {
					t.Fatal("unverified image created a media temporary file")
				}
				return
			}
			if err != nil || got == nil || got.File == nil {
				t.Fatalf("valid private image rejected: %v", err)
			}
			name := got.File.Name()
			info, err := got.File.Stat()
			if err != nil || info.Mode().Perm() != 0600 {
				t.Fatal("media temporary file is not private")
			}
			if err := got.Close(); err != nil {
				t.Fatal(err)
			}
			if _, err := os.Stat(name); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("media temporary file outlived its owner")
			}
		})
	}
}

func TestM1StagedIngestReaderPreservesReceiptRejection(t *testing.T) {
	r := staging.NewIngestReader(stagedReaderFixture{verifyErr: application.ErrProviderCallConflict})
	receipt := codexTestReceipt(codexTestInput().Identity)
	_, err := r.Bind(t.Context(), receipt.Identity.OperationID, 1, receiptPayload(t, receipt))
	if !errors.Is(err, mediaapp.ErrInvalidIngest) || !errors.Is(err, application.ErrProviderCallConflict) {
		t.Fatal("receipt rejection lost its media classification or error chain")
	}
}

func TestM1StagedIngestReaderBindsOnlyTheRequestedDurableReceipt(t *testing.T) {
	receipt := codexTestReceipt(codexTestInput().Identity)
	payload := receiptPayload(t, receipt)
	var verifyCalls, readCalls int
	source := stagedReaderFixture{verifyCalls: &verifyCalls, readCalls: &readCalls}
	r := staging.NewIngestReader(source)
	for _, item := range []struct {
		op         uuid.UUID
		sequence   int
		body       json.RawMessage
		badReceipt bool
	}{
		{uuid.New(), 1, payload, false},
		{receipt.Identity.OperationID, 2, payload, false},
		{receipt.Identity.OperationID, 1, json.RawMessage(`null`), true},
		{receipt.Identity.OperationID, 1, append(json.RawMessage(`{"version":1,`), payload[1:]...), true},
	} {
		if _, err := r.Bind(t.Context(), item.op, item.sequence, item.body); !errors.Is(err, mediaapp.ErrInvalidIngest) || errors.Is(err, application.ErrInvalidProviderCall) != item.badReceipt {
			t.Fatalf("invalid receipt envelope returned %v", err)
		}
	}
	if verifyCalls != 0 || readCalls != 0 {
		t.Fatal("invalid input accessed receipt storage")
	}
	artifact, err := r.Bind(t.Context(), receipt.Identity.OperationID, 1, payload)
	output := receipt.Outputs[0]
	if err != nil || verifyCalls != 1 || readCalls != 0 || artifact.Download == nil || artifact.ProjectID != receipt.Identity.ProjectID || artifact.SizeBytes != output.SizeBytes || artifact.MIMEType != output.MIMEType || artifact.SHA256 != output.SHA256 {
		t.Fatal("binding should verify the durable receipt and expose facts without reading image bytes", err)
	}
}

func receiptPayload(t *testing.T, receipt application.ProviderReceipt) json.RawMessage {
	t.Helper()
	payload, err := json.Marshal(receipt)
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

type stagedReaderFixture struct {
	output                 application.ProviderReceiptOutput
	data                   []byte
	verifyErr              error
	verifyCalls, readCalls *int
}

func (f stagedReaderFixture) VerifyReceipt(context.Context, application.ProviderReceipt) error {
	if f.verifyCalls != nil {
		*f.verifyCalls++
	}
	return f.verifyErr
}
func (f stagedReaderFixture) ReadImage(context.Context, application.ProviderReceipt) (application.ProviderReceiptOutput, []byte, error) {
	if f.readCalls != nil {
		*f.readCalls++
	}
	return f.output, f.data, nil
}
