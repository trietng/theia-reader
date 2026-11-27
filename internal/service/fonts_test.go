package service

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestIsValidCustomFontID(t *testing.T) {
	valid := []string{"custom:bookerly", "custom:my_font-2", "custom:A1_b2-C3"}
	for _, v := range valid {
		if !IsValidCustomFontID(v) {
			t.Errorf("expected %q to be valid custom font id", v)
		}
	}

	invalid := []string{
		"",
		"Literata",
		"Comic Sans",
		"custom:",
		"custom:bad space",
		"custom:../evil",
		"custom:semi;colon",
		"custom:" + string(make([]byte, 65)),
	}
	for _, v := range invalid {
		if IsValidCustomFontID(v) {
			t.Errorf("expected %q to be rejected as custom font id", v)
		}
	}
}

func TestFontService_ImportGroupDedupeRenameDeleteAndHTTP(t *testing.T) {
	tmpRoot := t.TempDir()
	cfgSvc, err := NewConfigServiceWithDir(tmpRoot)
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}

	fontsDir := filepath.Join(tmpRoot, "fonts")
	svc, err := NewFontServiceWithDir(fontsDir, cfgSvc)
	if err != nil {
		t.Fatalf("NewFontServiceWithDir failed: %v", err)
	}

	eventsFired := 0
	AttachFontEventEmitter(svc, func(name string, _ any) {
		if name == EventFontsChanged {
			eventsFired++
		}
	})

	// Reuse real bundled TrueType fonts as test fixtures.
	literataRegular := filepath.Join("..", "..", "frontend", "public", "fonts", "Literata-VariableFont_opsz,wght.ttf")
	literataItalic := filepath.Join("..", "..", "frontend", "public", "fonts", "Literata-Italic-VariableFont_opsz,wght.ttf")
	hankenRegular := filepath.Join("..", "..", "frontend", "public", "fonts", "HankenGrotesk-VariableFont_wght.ttf")

	// Also create invalid fixtures: unsupported .woff extension and corrupt .ttf file.
	unsupportedWoff := filepath.Join(tmpRoot, "ignored.woff")
	if err := os.WriteFile(unsupportedWoff, []byte("wOFFfake"), 0644); err != nil {
		t.Fatalf("failed writing woff fixture: %v", err)
	}
	corruptTTF := filepath.Join(tmpRoot, "corrupt.ttf")
	if err := os.WriteFile(corruptTTF, []byte("not-a-valid-ttf"), 0644); err != nil {
		t.Fatalf("failed writing corrupt ttf fixture: %v", err)
	}

	res, err := svc.ImportCustomFonts([]string{
		literataRegular,
		literataItalic,
		hankenRegular,
		unsupportedWoff,
		corruptTTF,
	})
	if err != nil {
		t.Fatalf("ImportCustomFonts failed: %v", err)
	}

	if res.ImportedCount != 3 || res.SkippedCount != 0 || res.FailedCount != 2 {
		t.Fatalf("unexpected import counts: imported=%d skipped=%d failed=%d", res.ImportedCount, res.SkippedCount, res.FailedCount)
	}
	if len(res.Families) != 2 {
		t.Fatalf("expected 2 grouped font families, got %d (%+v)", len(res.Families), res.Families)
	}

	// Find grouped Literata family and verify both normal + italic faces exist with variable weights.
	var litFam *CustomFontFamily
	for i := range res.Families {
		if res.Families[i].Name == "Literata" {
			litFam = &res.Families[i]
			break
		}
	}
	if litFam == nil {
		t.Fatalf("expected Literata family in %+v", res.Families)
	}
	if len(litFam.Faces) != 2 {
		t.Fatalf("expected 2 faces in Literata family, got %d", len(litFam.Faces))
	}
	if litFam.Faces[0].Style != "normal" || litFam.Faces[1].Style != "italic" {
		t.Errorf("expected normal then italic face, got %+v", litFam.Faces)
	}
	if litFam.Faces[0].Weight != "100 900" {
		t.Errorf("expected variable weight '100 900', got %q", litFam.Faces[0].Weight)
	}
	if litFam.Faces[0].Format != "truetype" {
		t.Errorf("expected format 'truetype', got %q", litFam.Faces[0].Format)
	}

	// Re-importing the same file should skip by SHA-256 deduplication.
	dupRes, err := svc.ImportCustomFonts([]string{literataRegular})
	if err != nil {
		t.Fatalf("duplicate ImportCustomFonts failed: %v", err)
	}
	if dupRes.ImportedCount != 0 || dupRes.SkippedCount != 1 || dupRes.FailedCount != 0 {
		t.Fatalf("expected 1 skipped duplicate, got %+v", dupRes)
	}

	// Verify HTTP middleware serves registered font with CORS header and blocks traversal / unknown paths.
	mw := CustomFontsMiddleware(svc)
	handler := mw(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))

	// Valid font file
	req := httptest.NewRequest(http.MethodGet, litFam.Faces[0].URL, nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for custom font URL %s, got %d", litFam.Faces[0].URL, rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "font/ttf" {
		t.Errorf("expected Content-Type font/ttf, got %q", ct)
	}
	if cors := rec.Header().Get("Access-Control-Allow-Origin"); cors != "*" {
		t.Errorf("expected CORS *, got %q", cors)
	}
	if rec.Body.Len() == 0 {
		t.Errorf("expected non-empty font response body")
	}

	// Traversal / unregistered path should 404
	for _, badURL := range []string{
		"/custom-fonts/manifest.json",
		"/custom-fonts/../config.json",
		"/custom-fonts/nonexistent.ttf",
	} {
		badReq := httptest.NewRequest(http.MethodGet, badURL, nil)
		badRec := httptest.NewRecorder()
		handler.ServeHTTP(badRec, badReq)
		if badRec.Code != http.StatusNotFound {
			t.Errorf("expected 404 for %q, got %d", badURL, badRec.Code)
		}
	}

	// Non-matching route falls through to next handler
	otherReq := httptest.NewRequest(http.MethodGet, "/fonts/Literata.ttf", nil)
	otherRec := httptest.NewRecorder()
	handler.ServeHTTP(otherRec, otherReq)
	if otherRec.Code != http.StatusTeapot {
		t.Errorf("expected non-custom-font path to pass through (418), got %d", otherRec.Code)
	}

	// Verify persistence across reload from disk.
	reloaded, err := NewFontServiceWithDir(fontsDir, cfgSvc)
	if err != nil {
		t.Fatalf("reopen FontService failed: %v", err)
	}
	if got := len(reloaded.ListCustomFonts()); got != 2 {
		t.Fatalf("expected 2 families after reload, got %d", got)
	}

	// Rename family
	renamed, err := svc.RenameCustomFontFamily(litFam.ID, "My Literata")
	if err != nil {
		t.Fatalf("RenameCustomFontFamily failed: %v", err)
	}
	if renamed.Name != "My Literata" {
		t.Errorf("expected renamed family 'My Literata', got %q", renamed.Name)
	}

	// Set config.json to use this custom font, then delete the family and confirm config resets to default.
	app := cfgSvc.GetConfigData().ReadingAppearance
	app.FontFamily = customFontPrefix + litFam.ID
	if err := cfgSvc.SetReadingAppearance(app); err != nil {
		t.Fatalf("SetReadingAppearance with custom font failed: %v", err)
	}
	if got := cfgSvc.GetConfigData().ReadingAppearance.FontFamily; got != customFontPrefix+litFam.ID {
		t.Fatalf("expected custom font persisted in config, got %q", got)
	}

	if err := svc.DeleteCustomFontFamily(litFam.ID); err != nil {
		t.Fatalf("DeleteCustomFontFamily failed: %v", err)
	}
	if got := cfgSvc.GetConfigData().ReadingAppearance.FontFamily; got != DefaultReadingAppearance().FontFamily {
		t.Errorf("expected config fontFamily to reset to %q after deletion, got %q", DefaultReadingAppearance().FontFamily, got)
	}
	for _, face := range litFam.Faces {
		if _, statErr := os.Stat(filepath.Join(fontsDir, face.FileName)); !os.IsNotExist(statErr) {
			t.Errorf("expected deleted face file %s to be removed from disk", face.FileName)
		}
	}
	if eventsFired < 3 {
		t.Errorf("expected at least 3 fonts:changed events (import, rename, delete), got %d", eventsFired)
	}
}
