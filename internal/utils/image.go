package utils

import (
	"bytes"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/http"

	"github.com/HugoSmits86/nativewebp"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/webp"
)

const MaxCoverWidth = 256

// ProcessCoverToWebP validates the image format (jpg, png, gif, webp), resizes down to MaxCoverWidth
// if width > MaxCoverWidth, and converts to .webp bytes.
func ProcessCoverToWebP(data []byte) ([]byte, error) {
	mimeType := http.DetectContentType(data)
	switch mimeType {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
	default:
		return nil, fmt.Errorf("unsupported cover image format %q: must be jpg, png, gif, or webp", mimeType)
	}

	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("failed to decode cover image config: %w", err)
	}

	if format == "webp" && cfg.Width <= MaxCoverWidth {
		return data, nil
	}

	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("failed to decode cover image: %w", err)
	}

	bounds := img.Bounds()
	w := bounds.Dx()
	h := bounds.Dy()
	if w > MaxCoverWidth && w > 0 {
		newW := MaxCoverWidth
		newH := max(1, h*newW/w)
		dst := image.NewRGBA(image.Rect(0, 0, newW, newH))
		draw.CatmullRom.Scale(dst, dst.Bounds(), img, bounds, draw.Over, nil)
		img = dst
	}

	var buf bytes.Buffer
	if err := nativewebp.Encode(&buf, img, nil); err != nil {
		return nil, fmt.Errorf("failed to encode cover image to webp: %w", err)
	}
	return buf.Bytes(), nil
}
