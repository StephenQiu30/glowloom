package domain

import (
	"strconv"
	"strings"
)

// ImagePixels resolves the explicit output size used by the image tariff.
func ImagePixels(size string) (int64, bool) {
	switch size {
	case "1K":
		return 1024 * 1024, true
	case "1.5K":
		return 1536 * 1536, true
	case "2K":
		return 2048 * 2048, true
	case "3K":
		return 3072 * 3072, true
	case "4K":
		return 4096 * 4096, true
	}
	w, h, ok := strings.Cut(strings.ToLower(size), "x")
	width, we := strconv.ParseInt(w, 10, 64)
	height, he := strconv.ParseInt(h, 10, 64)
	return width * height, ok && we == nil && he == nil && width > 0 && width <= 32768 && height > 0 && height <= 32768
}
