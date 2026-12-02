package operation

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"

	"github.com/StephenQiu30/glowloom-server/backend/internal/platform/fetch"
)

func generatedTempArtifact(data []byte, mime string) (*fetch.Downloaded, error) {
	file, err := os.CreateTemp("", "glowloom-managed-*")
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(data)
	result := &fetch.Downloaded{File: file, Size: int64(len(data)), MIMEType: mime, SHA256: hex.EncodeToString(digest[:])}
	if _, err := io.Copy(file, bytes.NewReader(data)); err != nil {
		_ = result.Close()
		return nil, err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		_ = result.Close()
		return nil, err
	}
	return result, nil
}
