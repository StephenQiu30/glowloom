package staging

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg" // Register only the image formats accepted by the receipt.
	_ "image/png"
	"io"
	"os"

	"github.com/google/uuid"
	_ "golang.org/x/image/webp" // Register the accepted WebP image decoder.

	operationapp "github.com/StephenQiu30/glowloom-server/backend/internal/execution/operation/application"
	"github.com/StephenQiu30/glowloom-server/backend/internal/media/application"
)

// ReceiptSource verifies durable identities and reads server-derived object keys.
type ReceiptSource interface {
	VerifyReceipt(context.Context, operationapp.ProviderReceipt) error
	ReadImage(context.Context, operationapp.ProviderReceipt) (operationapp.ProviderReceiptOutput, []byte, error)
}

// IngestReader adapts verified receipt bytes to Media's staged artifact port.
type IngestReader struct{ source ReceiptSource }

// NewIngestReader injects the durable provider receipt authority.
func NewIngestReader(source ReceiptSource) *IngestReader { return &IngestReader{source: source} }

// Bind verifies the exact durable call without opening the staged image.
func (r *IngestReader) Bind(ctx context.Context, operation uuid.UUID, sequence int, payload json.RawMessage) (application.StagedArtifact, error) {
	if r == nil || r.source == nil {
		return application.StagedArtifact{}, application.ErrInvalidIngest
	}
	var receipt operationapp.ProviderReceipt
	if err := json.Unmarshal(payload, &receipt); err != nil {
		if errors.Is(err, operationapp.ErrInvalidProviderCall) {
			return application.StagedArtifact{}, classifyReceiptError(err)
		}
		return application.StagedArtifact{}, application.ErrInvalidIngest
	}
	output := receipt.Outputs[0]
	if receipt.Identity.OperationID != operation || int(output.Sequence) != sequence {
		return application.StagedArtifact{}, application.ErrInvalidIngest
	}
	if err := r.source.VerifyReceipt(ctx, receipt); err != nil {
		return application.StagedArtifact{}, classifyReceiptError(err)
	}
	return application.StagedArtifact{
		ProjectID:       receipt.Identity.ProjectID,
		ArtifactContent: application.ArtifactContent{SizeBytes: output.SizeBytes, MIMEType: output.MIMEType, SHA256: output.SHA256},
		Download:        func(ctx context.Context) (*application.Downloaded, error) { return r.download(ctx, receipt) },
	}, nil
}

func (r *IngestReader) download(ctx context.Context, receipt operationapp.ProviderReceipt) (*application.Downloaded, error) {
	output, data, err := r.source.ReadImage(ctx, receipt)
	if err != nil {
		return nil, classifyReceiptError(err)
	}
	digest := sha256.Sum256(data)
	if output != receipt.Outputs[0] || int64(len(data)) != output.SizeBytes || hex.EncodeToString(digest[:]) != output.SHA256 || !validImage(data, output.MIMEType) {
		return nil, application.ErrInvalidIngest
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	file, err := os.CreateTemp("", "glowloom-staged-image-*.image")
	if err != nil {
		return nil, fmt.Errorf("create staged image file: %w", err)
	}
	downloaded := &application.Downloaded{File: file, Size: output.SizeBytes, MIMEType: output.MIMEType, SHA256: output.SHA256}
	if _, err := file.Write(data); err != nil {
		_ = downloaded.Close()
		return nil, fmt.Errorf("write staged image file: %w", err)
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		_ = downloaded.Close()
		return nil, fmt.Errorf("rewind staged image file: %w", err)
	}
	return downloaded, nil
}

func classifyReceiptError(err error) error {
	if errors.Is(err, operationapp.ErrInvalidProviderCall) || errors.Is(err, operationapp.ErrProviderCallConflict) {
		return errors.Join(application.ErrInvalidIngest, err)
	}
	return err
}

func validImage(data []byte, mime string) bool {
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 8192 || config.Height > 8192 || int64(config.Width)*int64(config.Height) > 40_000_000 {
		return false
	}
	if map[string]string{"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp"}[format] != mime {
		return false
	}
	_, decodedFormat, err := image.Decode(bytes.NewReader(data))
	return err == nil && decodedFormat == format
}
