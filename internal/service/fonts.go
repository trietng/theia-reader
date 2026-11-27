package service

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/segmentio/ksuid"
	"github.com/wailsapp/wails/v3/pkg/application"
	"golang.org/x/image/font/sfnt"
)

const (
	DefaultFontsDirName   = "fonts"
	fontsManifestFileName = "manifest.json"
	CustomFontsRouteBase  = "/custom-fonts/"
	EventFontsChanged     = "fonts:changed"
	maxCustomFontBytes    = 50 << 20 // 50 MB safety cap per font file
	customFontPrefix      = "custom:"
)

var customFontIDRegex = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

// IsValidCustomFontID returns true if fontFamily is a well-formed custom font reference ("custom:<id>").
func IsValidCustomFontID(fontFamily string) bool {
	if !strings.HasPrefix(fontFamily, customFontPrefix) {
		return false
	}
	id := strings.TrimPrefix(fontFamily, customFontPrefix)
	return customFontIDRegex.MatchString(id)
}

// CustomFontFace describes a single managed .ttf or .otf file belonging to a CustomFontFamily.
type CustomFontFace struct {
	ID        string `json:"id"`
	FileName  string `json:"fileName"`
	OrigName  string `json:"origName"`
	Format    string `json:"format"` // "truetype" | "opentype"
	Weight    string `json:"weight"` // e.g. "400", "700", or "100 900" for variable fonts
	Style     string `json:"style"`  // "normal" | "italic"
	SizeBytes int64  `json:"sizeBytes"`
	SHA256    string `json:"sha256"`
	URL       string `json:"url"` // "/custom-fonts/<fileName>"
}

// CustomFontFamily groups one or more faces (e.g. Regular, Italic, Bold) under a single selectable typeface.
type CustomFontFamily struct {
	ID        string           `json:"id"`        // referenced in ReadingAppearance as "custom:<id>"
	Name      string           `json:"name"`      // Human-readable display name
	CSSFamily string           `json:"cssFamily"` // Safe CSS font-family identifier ("TheiaCustom_<id>")
	Category  string           `json:"category"`  // "serif" | "sans-serif" | "monospace"
	Faces     []CustomFontFace `json:"faces"`
	CreatedAt int64            `json:"createdAt"`
}

// FontImportItemResult describes the outcome of importing a single font file path.
type FontImportItemResult struct {
	SourcePath string `json:"sourcePath"`
	FileName   string `json:"fileName"`
	FamilyID   string `json:"familyId"`
	FamilyName string `json:"familyName"`
	Imported   bool   `json:"imported"`
	Skipped    bool   `json:"skipped"`
	Reason     string `json:"reason"`
	Error      string `json:"error"`
}

// FontImportResult aggregates the outcomes of a multi-file custom font import.
type FontImportResult struct {
	ImportedCount int                    `json:"importedCount"`
	SkippedCount  int                    `json:"skippedCount"`
	FailedCount   int                    `json:"failedCount"`
	Items         []FontImportItemResult `json:"items"`
	Families      []CustomFontFamily     `json:"families"`
}

type fontsManifest struct {
	Version  int                `json:"version"`
	Families []CustomFontFamily `json:"families"`
}

// FontService manages user-imported local .ttf/.otf font families stored in ~/.theia-reader/fonts.
type FontService struct {
	mu            sync.RWMutex
	fontsDir      string
	manifestPath  string
	configService *ConfigService
	families      []CustomFontFamily
	fileIndex     map[string]string // stored fileName -> content-type

	emitMu    sync.RWMutex
	emitEvent func(name string, data any)
}

func getFontsDir() (string, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, DefaultFontsDirName), nil
}

// NewFontServiceWithConfig initializes FontService backed by ~/.theia-reader/fonts.
func NewFontServiceWithConfig(configService *ConfigService) (*FontService, error) {
	fontsDir, err := getFontsDir()
	if err != nil {
		return nil, err
	}
	return NewFontServiceWithDir(fontsDir, configService)
}

// NewFontServiceWithDir initializes FontService using a custom directory (also used by tests).
func NewFontServiceWithDir(fontsDir string, configService *ConfigService) (*FontService, error) {
	if err := os.MkdirAll(fontsDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create fonts directory: %w", err)
	}

	svc := &FontService{
		fontsDir:      fontsDir,
		manifestPath:  filepath.Join(fontsDir, fontsManifestFileName),
		configService: configService,
		families:      []CustomFontFamily{},
		fileIndex:     make(map[string]string),
	}

	if err := svc.loadManifestLocked(); err != nil {
		return nil, err
	}
	return svc, nil
}

// AttachFontEventEmitter connects a Wails event emitter without exposing a func-typed method on the service.
func AttachFontEventEmitter(svc *FontService, fn func(name string, data any)) {
	if svc == nil {
		return
	}
	svc.emitMu.Lock()
	svc.emitEvent = fn
	svc.emitMu.Unlock()
}

func (s *FontService) emitChanged(families []CustomFontFamily) {
	s.emitMu.RLock()
	fn := s.emitEvent
	s.emitMu.RUnlock()
	if fn != nil {
		fn(EventFontsChanged, families)
	}
}

// CustomFontsMiddleware returns a Wails AssetServer middleware that serves registered
// custom font files under /custom-fonts/<fileName> with CORS headers for blob: iframes.
func CustomFontsMiddleware(svc *FontService) application.Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if svc == nil || !strings.HasPrefix(r.URL.Path, CustomFontsRouteBase) {
				next.ServeHTTP(w, r)
				return
			}
			svc.serveCustomFontHTTP(w, r)
		})
	}
}

func (s *FontService) serveCustomFontHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	rel := strings.TrimPrefix(r.URL.Path, CustomFontsRouteBase)
	if rel == "" || strings.ContainsAny(rel, `/\`) || strings.Contains(rel, "..") || filepath.Base(rel) != rel {
		http.NotFound(w, r)
		return
	}

	s.mu.RLock()
	contentType, ok := s.fileIndex[rel]
	fontsDir := s.fontsDir
	s.mu.RUnlock()
	if !ok {
		http.NotFound(w, r)
		return
	}

	fullPath := filepath.Join(fontsDir, rel)
	if _, err := os.Stat(fullPath); err != nil {
		http.NotFound(w, r)
		return
	}

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeFile(w, r, fullPath)
}

// GetFontsDir returns the directory where managed custom font files are stored (~/.theia-reader/fonts).
func (s *FontService) GetFontsDir() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.fontsDir
}

// ListCustomFonts returns a deep copy of all installed custom font families sorted alphabetically.
func (s *FontService) ListCustomFonts() []CustomFontFamily {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return cloneCustomFontFamilies(s.families)
}

// ImportCustomFonts validates and imports one or more local .ttf/.otf font files into ~/.theia-reader/fonts.
func (s *FontService) ImportCustomFonts(paths []string) (FontImportResult, error) {
	result := FontImportResult{
		Items:    make([]FontImportItemResult, 0, len(paths)),
		Families: []CustomFontFamily{},
	}

	if len(paths) == 0 {
		result.Families = s.ListCustomFonts()
		return result, nil
	}

	s.mu.Lock()
	changed := false

	existingHashes := make(map[string]string) // sha256 -> family name
	for _, fam := range s.families {
		for _, face := range fam.Faces {
			if face.SHA256 != "" {
				existingHashes[face.SHA256] = fam.Name
			}
		}
	}

	for _, rawPath := range paths {
		srcPath := strings.TrimSpace(rawPath)
		origName := filepath.Base(srcPath)
		item := FontImportItemResult{
			SourcePath: srcPath,
			FileName:   origName,
		}

		if srcPath == "" {
			item.Error = "empty file path"
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}

		ext, format, err := normalizeCustomFontExtension(srcPath)
		if err != nil {
			item.Error = err.Error()
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}

		info, err := os.Stat(srcPath)
		if err != nil {
			item.Error = fmt.Sprintf("cannot access font file: %v", err)
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}
		if info.IsDir() {
			item.Error = "path is a directory, not a font file"
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}
		if info.Size() == 0 {
			item.Error = "font file is empty"
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}
		if info.Size() > maxCustomFontBytes {
			item.Error = "font file exceeds the 50 MB size limit"
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}

		data, err := os.ReadFile(srcPath)
		if err != nil {
			item.Error = fmt.Sprintf("failed to read font file: %v", err)
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}

		meta, err := parseSFNTFontMetadata(data, origName)
		if err != nil {
			item.Error = err.Error()
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}

		sum := sha256.Sum256(data)
		hashHex := hex.EncodeToString(sum[:])
		if existingFam, dup := existingHashes[hashHex]; dup {
			item.Skipped = true
			item.FamilyName = existingFam
			item.Reason = "already imported"
			result.SkippedCount++
			result.Items = append(result.Items, item)
			continue
		}

		faceID := ksuid.New().String()
		storedFileName := faceID + ext
		destPath := filepath.Join(s.fontsDir, storedFileName)
		if err := os.WriteFile(destPath, data, 0644); err != nil {
			item.Error = fmt.Sprintf("failed to save font file: %v", err)
			result.FailedCount++
			result.Items = append(result.Items, item)
			continue
		}

		face := CustomFontFace{
			ID:        faceID,
			FileName:  storedFileName,
			OrigName:  origName,
			Format:    format,
			Weight:    meta.weight,
			Style:     meta.style,
			SizeBytes: int64(len(data)),
			SHA256:    hashHex,
			URL:       CustomFontsRouteBase + storedFileName,
		}

		famIdx := s.findFamilyIndexByNameLocked(meta.familyName)
		if famIdx >= 0 {
			s.families[famIdx].Faces = append(s.families[famIdx].Faces, face)
			sortFontFaces(s.families[famIdx].Faces)
			item.FamilyID = s.families[famIdx].ID
			item.FamilyName = s.families[famIdx].Name
		} else {
			famID := s.allocateFamilyIDLocked(meta.familyName)
			fam := CustomFontFamily{
				ID:        famID,
				Name:      meta.familyName,
				CSSFamily: "TheiaCustom_" + famID,
				Category:  meta.category,
				Faces:     []CustomFontFace{face},
				CreatedAt: time.Now().UnixMilli(),
			}
			s.families = append(s.families, fam)
			item.FamilyID = fam.ID
			item.FamilyName = fam.Name
		}

		existingHashes[hashHex] = item.FamilyName
		item.Imported = true
		result.ImportedCount++
		result.Items = append(result.Items, item)
		changed = true
	}

	if changed {
		sortFontFamilies(s.families)
		s.rebuildFileIndexLocked()
		if err := s.saveManifestLocked(); err != nil {
			s.mu.Unlock()
			return result, fmt.Errorf("failed to save fonts manifest: %w", err)
		}
		slog.Default().With("component", "fonts").Info("imported custom fonts",
			"imported", result.ImportedCount,
			"skipped", result.SkippedCount,
			"failed", result.FailedCount,
		)
	}

	snapshot := cloneCustomFontFamilies(s.families)
	s.mu.Unlock()

	result.Families = snapshot
	if changed {
		s.emitChanged(snapshot)
	}
	return result, nil
}

// RenameCustomFontFamily updates the display name of an installed custom font family.
func (s *FontService) RenameCustomFontFamily(familyID string, newName string) (CustomFontFamily, error) {
	trimmedID := strings.TrimSpace(familyID)
	trimmedName := strings.TrimSpace(newName)
	if trimmedID == "" {
		return CustomFontFamily{}, errors.New("font family id cannot be empty")
	}
	if trimmedName == "" {
		return CustomFontFamily{}, errors.New("font family name cannot be empty")
	}

	s.mu.Lock()
	idx := s.findFamilyIndexByIDLocked(trimmedID)
	if idx < 0 {
		s.mu.Unlock()
		return CustomFontFamily{}, fmt.Errorf("custom font family %q not found", trimmedID)
	}

	s.families[idx].Name = trimmedName
	updated := cloneCustomFontFamily(s.families[idx])
	sortFontFamilies(s.families)
	if err := s.saveManifestLocked(); err != nil {
		s.mu.Unlock()
		return CustomFontFamily{}, fmt.Errorf("failed to save fonts manifest: %w", err)
	}
	snapshot := cloneCustomFontFamilies(s.families)
	s.mu.Unlock()

	s.emitChanged(snapshot)
	return updated, nil
}

// DeleteCustomFontFamily deletes an installed custom font family and all of its managed font files.
func (s *FontService) DeleteCustomFontFamily(familyID string) error {
	trimmedID := strings.TrimSpace(familyID)
	if trimmedID == "" {
		return errors.New("font family id cannot be empty")
	}

	s.mu.Lock()
	idx := s.findFamilyIndexByIDLocked(trimmedID)
	if idx < 0 {
		s.mu.Unlock()
		return fmt.Errorf("custom font family %q not found", trimmedID)
	}

	removed := s.families[idx]
	s.families = append(s.families[:idx], s.families[idx+1:]...)
	s.rebuildFileIndexLocked()
	if err := s.saveManifestLocked(); err != nil {
		s.mu.Unlock()
		return fmt.Errorf("failed to save fonts manifest: %w", err)
	}

	for _, face := range removed.Faces {
		if face.FileName != "" {
			_ = os.Remove(filepath.Join(s.fontsDir, face.FileName))
		}
	}

	snapshot := cloneCustomFontFamilies(s.families)
	configSvc := s.configService
	s.mu.Unlock()

	if configSvc != nil {
		cfg := configSvc.GetConfigData()
		if cfg.ReadingAppearance.FontFamily == customFontPrefix+trimmedID {
			nextApp := cfg.ReadingAppearance
			nextApp.FontFamily = DefaultReadingAppearance().FontFamily
			_ = configSvc.SetReadingAppearance(nextApp)
		}
	}

	slog.Default().With("component", "fonts").Info("deleted custom font family",
		"familyId", trimmedID,
		"name", removed.Name,
	)
	s.emitChanged(snapshot)
	return nil
}

// DeleteCustomFontFace deletes a single face from a custom font family.
// If it was the last face in the family, the family itself is removed.
func (s *FontService) DeleteCustomFontFace(familyID string, faceID string) error {
	trimmedFamID := strings.TrimSpace(familyID)
	trimmedFaceID := strings.TrimSpace(faceID)
	if trimmedFamID == "" || trimmedFaceID == "" {
		return errors.New("font family id and face id cannot be empty")
	}

	s.mu.Lock()
	famIdx := s.findFamilyIndexByIDLocked(trimmedFamID)
	if famIdx < 0 {
		s.mu.Unlock()
		return fmt.Errorf("custom font family %q not found", trimmedFamID)
	}

	faces := s.families[famIdx].Faces
	faceIdx := -1
	for i, f := range faces {
		if f.ID == trimmedFaceID {
			faceIdx = i
			break
		}
	}
	if faceIdx < 0 {
		s.mu.Unlock()
		return fmt.Errorf("custom font face %q not found", trimmedFaceID)
	}

	if len(faces) == 1 {
		s.mu.Unlock()
		return s.DeleteCustomFontFamily(trimmedFamID)
	}

	removedFace := faces[faceIdx]
	s.families[famIdx].Faces = append(faces[:faceIdx], faces[faceIdx+1:]...)
	s.rebuildFileIndexLocked()
	if err := s.saveManifestLocked(); err != nil {
		s.mu.Unlock()
		return fmt.Errorf("failed to save fonts manifest: %w", err)
	}
	if removedFace.FileName != "" {
		_ = os.Remove(filepath.Join(s.fontsDir, removedFace.FileName))
	}
	snapshot := cloneCustomFontFamilies(s.families)
	s.mu.Unlock()

	s.emitChanged(snapshot)
	return nil
}

func (s *FontService) loadManifestLocked() error {
	raw, err := os.ReadFile(s.manifestPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			s.families = []CustomFontFamily{}
			s.rebuildFileIndexLocked()
			return nil
		}
		return fmt.Errorf("failed to read fonts manifest: %w", err)
	}

	var manifest fontsManifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		slog.Default().With("component", "fonts").Warn("corrupt fonts manifest; starting fresh", "err", err)
		s.families = []CustomFontFamily{}
		s.rebuildFileIndexLocked()
		return nil
	}

	// Keep only families whose face files still exist on disk.
	clean := make([]CustomFontFamily, 0, len(manifest.Families))
	for _, fam := range manifest.Families {
		if !customFontIDRegex.MatchString(fam.ID) {
			continue
		}
		validFaces := make([]CustomFontFace, 0, len(fam.Faces))
		for _, face := range fam.Faces {
			if face.FileName == "" || filepath.Base(face.FileName) != face.FileName {
				continue
			}
			if _, statErr := os.Stat(filepath.Join(s.fontsDir, face.FileName)); statErr != nil {
				continue
			}
			if face.URL == "" {
				face.URL = CustomFontsRouteBase + face.FileName
			}
			validFaces = append(validFaces, face)
		}
		if len(validFaces) == 0 {
			continue
		}
		fam.CSSFamily = "TheiaCustom_" + fam.ID
		if fam.Category != "serif" && fam.Category != "sans-serif" && fam.Category != "monospace" {
			fam.Category = "serif"
		}
		sortFontFaces(validFaces)
		fam.Faces = validFaces
		clean = append(clean, fam)
	}

	sortFontFamilies(clean)
	s.families = clean
	s.rebuildFileIndexLocked()
	return nil
}

func (s *FontService) saveManifestLocked() error {
	payload := fontsManifest{
		Version:  1,
		Families: s.families,
	}
	encoded, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return err
	}

	tmpFile, err := os.CreateTemp(s.fontsDir, "manifest-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(append(encoded, '\n')); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return err
	}
	if err := tmpFile.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, s.manifestPath); err != nil {
		return err
	}
	tmpPath = ""
	return nil
}

func (s *FontService) rebuildFileIndexLocked() {
	idx := make(map[string]string)
	for _, fam := range s.families {
		for _, face := range fam.Faces {
			if face.FileName == "" {
				continue
			}
			switch strings.ToLower(filepath.Ext(face.FileName)) {
			case ".otf":
				idx[face.FileName] = "font/otf"
			default:
				idx[face.FileName] = "font/ttf"
			}
		}
	}
	s.fileIndex = idx
}

func (s *FontService) findFamilyIndexByIDLocked(id string) int {
	for i, fam := range s.families {
		if fam.ID == id {
			return i
		}
	}
	return -1
}

func (s *FontService) findFamilyIndexByNameLocked(name string) int {
	target := strings.ToLower(strings.TrimSpace(name))
	for i, fam := range s.families {
		if strings.ToLower(strings.TrimSpace(fam.Name)) == target {
			return i
		}
	}
	return -1
}

func (s *FontService) allocateFamilyIDLocked(familyName string) string {
	base := slugifyFontID(familyName)
	if base == "" {
		base = "font"
	}
	if len(base) > 48 {
		base = base[:48]
	}

	if s.findFamilyIndexByIDLocked(base) < 0 {
		return base
	}
	for n := 2; n < 1000; n++ {
		candidate := fmt.Sprintf("%s-%d", base, n)
		if s.findFamilyIndexByIDLocked(candidate) < 0 {
			return candidate
		}
	}
	return strings.ToLower(ksuid.New().String())
}

func slugifyFontID(name string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	return strings.Trim(b.String(), "-")
}

func normalizeCustomFontExtension(path string) (ext string, format string, err error) {
	switch strings.ToLower(filepath.Ext(strings.TrimSpace(path))) {
	case ".ttf":
		return ".ttf", "truetype", nil
	case ".otf":
		return ".otf", "opentype", nil
	default:
		return "", "", errors.New("unsupported font format (only .ttf and .otf files are supported)")
	}
}

type parsedFontMetadata struct {
	familyName string
	weight     string
	style      string
	category   string
}

func parseSFNTFontMetadata(data []byte, origName string) (parsedFontMetadata, error) {
	f, err := sfnt.Parse(data)
	if err != nil {
		return parsedFontMetadata{}, fmt.Errorf("invalid TrueType/OpenType font file: %w", err)
	}

	var buf sfnt.Buffer
	familyName := ""
	if v, err := f.Name(&buf, sfnt.NameIDTypographicFamily); err == nil {
		familyName = cleanFontMetadataString(v)
	}
	if familyName == "" {
		if v, err := f.Name(&buf, sfnt.NameIDFamily); err == nil {
			familyName = cleanFontMetadataString(v)
		}
	}
	if familyName == "" {
		familyName = inferFamilyNameFromFilename(origName)
	}

	subfamily := ""
	if v, err := f.Name(&buf, sfnt.NameIDTypographicSubfamily); err == nil {
		subfamily = cleanFontMetadataString(v)
	}
	if subfamily == "" {
		if v, err := f.Name(&buf, sfnt.NameIDSubfamily); err == nil {
			subfamily = cleanFontMetadataString(v)
		}
	}

	isVariable := hasSFNTTable(data, "fvar")
	os2Weight, os2Italic, hasOS2 := readOS2WeightAndItalic(data)

	style := "normal"
	if hasOS2 && os2Italic {
		style = "italic"
	} else if post := f.PostTable(); post != nil && post.ItalicAngle != 0 {
		style = "italic"
	} else if looksItalic(subfamily) || looksItalic(origName) {
		style = "italic"
	}

	weight := "400"
	if isVariable {
		weight = "100 900"
	} else if hasOS2 && os2Weight >= 100 && os2Weight <= 900 {
		weight = strconv.Itoa(os2Weight)
	} else {
		weight = inferWeightFromName(subfamily + " " + origName)
	}

	category := inferFontCategory(familyName, f.PostTable())

	return parsedFontMetadata{
		familyName: familyName,
		weight:     weight,
		style:      style,
		category:   category,
	}, nil
}

func cleanFontMetadataString(s string) string {
	cleaned := strings.Map(func(r rune) rune {
		if r == 0 || unicode.IsControl(r) {
			return -1
		}
		return r
	}, s)
	return strings.Join(strings.Fields(cleaned), " ")
}

func inferFamilyNameFromFilename(origName string) string {
	stem := strings.TrimSuffix(filepath.Base(origName), filepath.Ext(origName))
	// Trim common variable/weight suffixes
	for _, sep := range []string{"-VariableFont", "_VariableFont", "-Regular", "-Italic", "-Bold", "-Light", "-Medium", "-SemiBold"} {
		if idx := strings.Index(strings.ToLower(stem), strings.ToLower(sep)); idx > 0 {
			stem = stem[:idx]
		}
	}
	stem = strings.NewReplacer("_", " ", "-", " ").Replace(stem)
	stem = strings.Join(strings.Fields(stem), " ")
	if stem == "" {
		return "Custom Font"
	}
	return stem
}

func looksItalic(s string) bool {
	lower := strings.ToLower(s)
	return strings.Contains(lower, "italic") || strings.Contains(lower, "oblique") || strings.Contains(lower, "slanted")
}

func inferWeightFromName(s string) string {
	lower := strings.ToLower(s)
	switch {
	case strings.Contains(lower, "thin"), strings.Contains(lower, "hairline"):
		return "100"
	case strings.Contains(lower, "extralight"), strings.Contains(lower, "extra light"), strings.Contains(lower, "ultralight"):
		return "200"
	case strings.Contains(lower, "light"):
		return "300"
	case strings.Contains(lower, "medium"):
		return "500"
	case strings.Contains(lower, "semibold"), strings.Contains(lower, "semi bold"), strings.Contains(lower, "demibold"):
		return "600"
	case strings.Contains(lower, "extrabold"), strings.Contains(lower, "extra bold"), strings.Contains(lower, "ultrabold"):
		return "800"
	case strings.Contains(lower, "black"), strings.Contains(lower, "heavy"):
		return "900"
	case strings.Contains(lower, "bold"):
		return "700"
	default:
		return "400"
	}
}

func inferFontCategory(familyName string, post *sfnt.PostTable) string {
	if post != nil && post.IsFixedPitch {
		return "monospace"
	}
	lower := strings.ToLower(familyName)
	for _, token := range []string{"mono", "code", "console", "courier"} {
		if strings.Contains(lower, token) {
			return "monospace"
		}
	}
	for _, token := range []string{"sans", "grotesk", "grotesque", "gothic", "inter", "roboto", "helvetica", "arial", "noto sans", "open sans"} {
		if strings.Contains(lower, token) {
			return "sans-serif"
		}
	}
	return "serif"
}

func findSFNTTable(data []byte, tag string) (offset uint32, length uint32, ok bool) {
	if len(data) < 12 || len(tag) != 4 {
		return 0, 0, false
	}
	numTables := int(binary.BigEndian.Uint16(data[4:6]))
	dirEnd := 12 + numTables*16
	if dirEnd > len(data) {
		return 0, 0, false
	}
	for i := 0; i < numTables; i++ {
		rec := data[12+i*16 : 12+(i+1)*16]
		if string(rec[0:4]) == tag {
			off := binary.BigEndian.Uint32(rec[8:12])
			ln := binary.BigEndian.Uint32(rec[12:16])
			if uint64(off)+uint64(ln) <= uint64(len(data)) {
				return off, ln, true
			}
			return 0, 0, false
		}
	}
	return 0, 0, false
}

func hasSFNTTable(data []byte, tag string) bool {
	_, _, ok := findSFNTTable(data, tag)
	return ok
}

func readOS2WeightAndItalic(data []byte) (weight int, italic bool, ok bool) {
	off, ln, found := findSFNTTable(data, "OS/2")
	if !found || ln < 64 {
		return 0, false, false
	}
	tbl := data[off : off+ln]
	w := int(binary.BigEndian.Uint16(tbl[4:6]))
	fsSelection := binary.BigEndian.Uint16(tbl[62:64])
	isItalic := (fsSelection&0x0001) != 0 || (fsSelection&0x0200) != 0
	return w, isItalic, true
}

func sortFontFamilies(families []CustomFontFamily) {
	sort.Slice(families, func(i, j int) bool {
		li := strings.ToLower(families[i].Name)
		lj := strings.ToLower(families[j].Name)
		if li != lj {
			return li < lj
		}
		return families[i].ID < families[j].ID
	})
}

func sortFontFaces(faces []CustomFontFace) {
	sort.Slice(faces, func(i, j int) bool {
		if faces[i].Style != faces[j].Style {
			return faces[i].Style == "normal"
		}
		wi := parseWeightSortKey(faces[i].Weight)
		wj := parseWeightSortKey(faces[j].Weight)
		if wi != wj {
			return wi < wj
		}
		return faces[i].FileName < faces[j].FileName
	})
}

func parseWeightSortKey(w string) int {
	if strings.Contains(w, " ") {
		return 0 // variable font first
	}
	n, err := strconv.Atoi(strings.TrimSpace(w))
	if err != nil {
		return 400
	}
	return n
}

func cloneCustomFontFamily(f CustomFontFamily) CustomFontFamily {
	out := f
	out.Faces = make([]CustomFontFace, len(f.Faces))
	copy(out.Faces, f.Faces)
	return out
}

func cloneCustomFontFamilies(list []CustomFontFamily) []CustomFontFamily {
	out := make([]CustomFontFamily, len(list))
	for i, fam := range list {
		out[i] = cloneCustomFontFamily(fam)
	}
	return out
}
