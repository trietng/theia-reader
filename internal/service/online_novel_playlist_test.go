package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func makeTestPNGBytes(t *testing.T, c color.RGBA) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 120, 180))
	for y := 0; y < 180; y++ {
		for x := 0; x < 120; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("failed to encode test png: %v", err)
	}
	return buf.Bytes()
}

func setupOnlineNovelTestEnv(t *testing.T) (*BookshelfService, *OnlineSourcesService, string) {
	t.Helper()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "bookshelf.sqlite")
	bookshelf, err := NewBookshelfServiceWithPath(dbPath)
	if err != nil {
		t.Fatalf("NewBookshelfServiceWithPath failed: %v", err)
	}
	t.Cleanup(func() { _ = bookshelf.Close() })

	lnDir := filepath.Join(tmpDir, "lnreader")
	svc, err := NewOnlineSourcesServiceWithDirAndBookshelf(lnDir, bookshelf, nil, nil)
	if err != nil {
		t.Fatalf("NewOnlineSourcesServiceWithDirAndBookshelf failed: %v", err)
	}
	svc.lookPath = func(file string) (string, error) {
		return "/usr/local/bin/" + file, nil
	}
	svc.runNodeVersion = func(context.Context, string) (string, error) {
		return "v22.14.0", nil
	}
	pkgDir := filepath.Join(lnDir, "node_modules", "@lnreader", "cli")
	if err := os.MkdirAll(filepath.Join(pkgDir, "dist"), 0755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@lnreader/cli","version":"0.1.1","bin":{"lnreader":"./dist/index.js"}}`), 0644); err != nil {
		t.Fatalf("write package.json failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "dist", "index.js"), []byte("// mock"), 0644); err != nil {
		t.Fatalf("write index.js failed: %v", err)
	}
	return bookshelf, svc, tmpDir
}

func TestImportOnlineNovelCoverAndPlaylistLifecycle(t *testing.T) {
	bookshelf, svc, _ := setupOnlineNovelTestEnv(t)

	shelf, err := bookshelf.CreateBookshelf("Web Novels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}

	png1 := makeTestPNGBytes(t, color.RGBA{R: 140, G: 74, B: 50, A: 255})
	png2 := makeTestPNGBytes(t, color.RGBA{R: 50, G: 110, B: 90, A: 255})
	serveSecondCover := false

	svc.httpClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.Header.Get("Referer") == "" {
				t.Errorf("expected Referer header to be sent when SourceURL is set")
			}
			var body []byte
			status := http.StatusOK
			switch r.URL.Path {
			case "/cover1.png":
				body = png1
			case "/cover2.png":
				body = png2
			default:
				status = http.StatusNotFound
			}
			return &http.Response{
				StatusCode: status,
				Header:     http.Header{"Content-Type": []string{"image/png"}},
				Body:       io.NopCloser(bytes.NewReader(body)),
				Request:    r,
			}, nil
		}),
	}

	// Import novel with valid cover URL and 3 chapters
	book, err := svc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "royalroad",
		NovelPath: "fiction/21220",
		SourceURL: "https://www.royalroad.com/fiction/21220",
		Title:     "Mother of Learning",
		Author:    "nobody103",
		CoverURL:  "https://cdn.example.com/cover1.png",
		CoverBg:   "#2b3a42",
		Tags:      []string{"Fantasy", "Time Loop"},
		Chapters: []OnlineChapter{
			{Name: "Chapter 1", Path: "fiction/21220/chapter/1", ChapterNumber: 1},
			{Name: "Chapter 2", Path: "fiction/21220/chapter/2", ChapterNumber: 2},
			{Name: "Chapter 3", Path: "fiction/21220/chapter/3", ChapterNumber: 3},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed: %v", err)
	}
	if !book.IsOnline {
		t.Fatalf("expected book.IsOnline = true")
	}
	if book.CoverLink == "" || !fileExists(book.CoverLink) {
		t.Fatalf("expected downloaded coverLink to exist on disk, got %q", book.CoverLink)
	}
	if !strings.HasSuffix(book.ResourceLink, "playlist.json") || !fileExists(book.ResourceLink) {
		t.Fatalf("expected resourceLink to point to playlist.json, got %q", book.ResourceLink)
	}

	keys, err := svc.GetImportedOnlineNovelKeys()
	if err != nil || len(keys) != 1 || keys[0] != "royalroad::fiction/21220" {
		t.Fatalf("unexpected imported keys: %v (err=%v)", keys, err)
	}

	// Verify shelf reload preserves IsOnline, CoverLink, ResourceLink
	reloadedShelf, err := bookshelf.GetBookshelf(shelf.ID)
	if err != nil || len(reloadedShelf.Books) != 1 {
		t.Fatalf("GetBookshelf failed: %v", err)
	}
	if !reloadedShelf.Books[0].IsOnline || reloadedShelf.Books[0].CoverLink != book.CoverLink || reloadedShelf.Books[0].ResourceLink != book.ResourceLink {
		t.Fatalf("reloaded book mismatch: %+v", reloadedShelf.Books[0])
	}

	// Refresh cover from source
	coverBefore, err := os.ReadFile(book.CoverLink)
	if err != nil {
		t.Fatalf("read initial cover failed: %v", err)
	}
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		coverPath := "/cover1.png"
		if serveSecondCover {
			coverPath = "/cover2.png"
		}
		detail := map[string]any{
			"name":   "Mother of Learning",
			"path":   "fiction/21220",
			"cover":  "https://cdn.example.com" + coverPath,
			"url":    "https://www.royalroad.com/fiction/21220",
			"plugin": map[string]string{"id": "royalroad", "name": "Royal Road", "version": "1.0.0"},
		}
		raw, _ := json.Marshal(detail)
		return raw, nil, nil
	}
	serveSecondCover = true

	refreshedCover, err := svc.RefreshOnlineNovelCover(book.ID)
	if err != nil {
		t.Fatalf("RefreshOnlineNovelCover failed: %v", err)
	}
	if refreshedCover.CoverLink != book.CoverLink {
		t.Fatalf("expected same cover path %q, got %q", book.CoverLink, refreshedCover.CoverLink)
	}
	coverAfter, err := os.ReadFile(refreshedCover.CoverLink)
	if err != nil {
		t.Fatalf("read refreshed cover failed: %v", err)
	}
	if bytes.Equal(coverBefore, coverAfter) {
		t.Fatalf("expected refreshed cover bytes to change")
	}

	// Delete book cleans up playlist directory, cover, and online_novels row
	novelDir := filepath.Dir(book.ResourceLink)
	if err := bookshelf.DeleteBook(book.ID); err != nil {
		t.Fatalf("DeleteBook failed: %v", err)
	}
	if _, err := os.Stat(novelDir); !os.IsNotExist(err) {
		t.Fatalf("expected novel directory %s to be deleted, stat err=%v", novelDir, err)
	}
	if _, err := os.Stat(book.CoverLink); !os.IsNotExist(err) {
		t.Fatalf("expected cover %s to be deleted, stat err=%v", book.CoverLink, err)
	}
	keysAfter, err := svc.GetImportedOnlineNovelKeys()
	if err != nil || len(keysAfter) != 0 {
		t.Fatalf("expected 0 imported keys after DeleteBook, got %v (err=%v)", keysAfter, err)
	}
}

func TestOnlineChapterFetchRefetchStubbedAndClear(t *testing.T) {
	bookshelf, svc, _ := setupOnlineNovelTestEnv(t)

	shelf, err := bookshelf.CreateBookshelf("Web Novels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}

	svc.httpClient = &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusNotFound,
				Body:       io.NopCloser(bytes.NewReader(nil)),
				Request:    r,
			}, nil
		}),
	}

	book, err := svc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "novelfire",
		NovelPath: "book/test-novel",
		Title:     "Test Novel",
		Author:    "Tester",
		CoverURL:  "https://cdn.example.com/nonexistent.png", // non-fatal cover failure
		Chapters: []OnlineChapter{
			{Name: "Ch 1", Path: "book/test-novel/ch-1", ChapterNumber: 1},
			{Name: "Ch 2", Path: "book/test-novel/ch-2", ChapterNumber: 2},
			{Name: "Ch 3", Path: "book/test-novel/ch-3", ChapterNumber: 3},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed even though cover failure should be non-fatal: %v", err)
	}

	cliCalls := 0
	ch1Body := "<p>First version</p>"
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		cliCalls++
		// Verify chunk pagination when reading Ch 1
		for i, a := range args {
			if a == "read" && i+3 < len(args) {
				chPath := args[i+4]
				if chPath == "book/test-novel/ch-1" {
					hasOffset := false
					for _, arg := range args {
						if arg == "--offset" {
							hasOffset = true
						}
					}
					if !hasOffset && ch1Body == "<p>First version</p>" {
						next := 10
						resp := cliReadSinglePayload{
							Format:     "html",
							Offset:     0,
							NextOffset: &next,
							Content:    "<p>First ",
						}
						resp.Chapter.Name = "Ch 1"
						resp.Chapter.Path = chPath
						raw, _ := json.Marshal(resp)
						return raw, nil, nil
					}
					content := "version</p>"
					if ch1Body != "<p>First version</p>" {
						content = ch1Body
					}
					resp := cliReadSinglePayload{
						Format:  "html",
						Content: content,
					}
					resp.Chapter.Name = "Ch 1"
					resp.Chapter.Path = chPath
					raw, _ := json.Marshal(resp)
					return raw, nil, nil
				}
				if chPath == "book/test-novel/ch-2" {
					resp := cliReadSinglePayload{
						Format:  "html",
						Content: "<p>Chapter 2 body</p>",
					}
					resp.Chapter.Name = "Ch 2"
					resp.Chapter.Path = chPath
					raw, _ := json.Marshal(resp)
					return raw, nil, nil
				}
			}
		}
		return nil, nil, errors.New("unexpected CLI args")
	}

	// 1. Fetch Ch 1 (2 CLI calls due to nextOffset) and verify concatenated content + cache
	got1, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-1", false)
	if err != nil {
		t.Fatalf("GetOnlineChapter ch-1 failed: %v", err)
	}
	if got1.ContentHTML != "<p>First version</p>" || !got1.Cached || got1.Stubbed {
		t.Fatalf("unexpected ch-1 result: %+v", got1)
	}
	if cliCalls != 2 {
		t.Fatalf("expected 2 CLI calls for chunked ch-1, got %d", cliCalls)
	}

	// 2. Read Ch 1 again -> must serve from local JSON cache without calling CLI
	got1Cached, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-1", false)
	if err != nil {
		t.Fatalf("GetOnlineChapter cached ch-1 failed: %v", err)
	}
	if cliCalls != 2 || got1Cached.ContentHTML != "<p>First version</p>" {
		t.Fatalf("expected cache hit without CLI call (cliCalls=%d)", cliCalls)
	}

	// 3. Refetch individual chapter (forceRefetch = true) -> passes --refresh and updates JSON
	ch1Body = "<p>Refetched version</p>"
	var lastArgs []string
	origRunCLI := svc.runCLI
	svc.runCLI = func(ctx context.Context, node string, cli string, args ...string) ([]byte, []byte, error) {
		lastArgs = args
		return origRunCLI(ctx, node, cli, args...)
	}
	got1Refetched, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-1", true)
	if err != nil {
		t.Fatalf("forceRefetch ch-1 failed: %v", err)
	}
	if got1Refetched.ContentHTML != "<p>Refetched version</p>" {
		t.Fatalf("expected updated content, got %q", got1Refetched.ContentHTML)
	}
	foundRefresh := false
	for _, a := range lastArgs {
		if a == "--refresh" {
			foundRefresh = true
			break
		}
	}
	if !foundRefresh {
		t.Fatalf("expected --refresh flag on forceRefetch, args=%v", lastArgs)
	}

	// Also cache Ch 2 so we have both Ch 1 and Ch 2 cached, while Ch 3 remains uncached
	if _, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-2", false); err != nil {
		t.Fatalf("GetOnlineChapter ch-2 failed: %v", err)
	}

	// 4. Refresh entire chapter list where Ch 2 and Ch 3 disappeared upstream, and Ch 4 is new
	svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
		detail := map[string]any{
			"name":   "Test Novel",
			"path":   "book/test-novel",
			"author": "Tester",
			"plugin": map[string]string{"id": "novelfire", "name": "NovelFire", "version": "1.0.0"},
			"chapters": []map[string]any{
				{"name": "Ch 1", "path": "book/test-novel/ch-1", "chapterNumber": 1},
				{"name": "Ch 4", "path": "book/test-novel/ch-4", "chapterNumber": 4},
			},
		}
		raw, _ := json.Marshal(detail)
		return raw, nil, nil
	}

	pl, err := svc.RefreshOnlineNovelPlaylist(book.ID)
	if err != nil {
		t.Fatalf("RefreshOnlineNovelPlaylist failed: %v", err)
	}
	if len(pl.Chapters) != 4 {
		t.Fatalf("expected 4 reconciled chapters, got %d: %+v", len(pl.Chapters), pl.Chapters)
	}
	if pl.CachedCount != 2 || pl.StubbedCount != 2 || pl.CachedStubbedCount != 1 {
		t.Fatalf("unexpected counts: cached=%d stubbed=%d cachedStubbed=%d", pl.CachedCount, pl.StubbedCount, pl.CachedStubbedCount)
	}
	// Ch 2 is stubbed AND cached -> still readable from cache!
	if !pl.Chapters[1].Stubbed || !pl.Chapters[1].Cached {
		t.Fatalf("expected Ch 2 to be stubbed=true, cached=true; got %+v", pl.Chapters[1])
	}
	// Ch 3 is stubbed AND NOT cached
	if !pl.Chapters[2].Stubbed || pl.Chapters[2].Cached {
		t.Fatalf("expected Ch 3 to be stubbed=true, cached=false; got %+v", pl.Chapters[2])
	}
	got2FromCache, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-2", false)
	if err != nil || got2FromCache.ContentHTML != "<p>Chapter 2 body</p>" || !got2FromCache.Cached || !got2FromCache.Stubbed {
		t.Fatalf("expected cached stubbed chapter Ch 2 to remain readable, got %+v (err=%v)", got2FromCache, err)
	}
	// Ch 3 (stubbed & uncached) returns CHAPTER_STUBBED
	got3, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-3", false)
	if err != nil || got3.ErrorCode != "CHAPTER_STUBBED" {
		t.Fatalf("expected CHAPTER_STUBBED for uncached stubbed Ch 3, got %+v (err=%v)", got3, err)
	}

	// 5. Clear locally cached stubbed chapters -> deletes ONLY Ch 2 cache, preserves Ch 1 cache
	clearRes, err := svc.ClearCachedStubbedChapters(book.ID)
	if err != nil {
		t.Fatalf("ClearCachedStubbedChapters failed: %v", err)
	}
	if clearRes.ClearedCount != 1 {
		t.Fatalf("expected 1 cleared stubbed chapter, got %d", clearRes.ClearedCount)
	}
	if clearRes.Playlist.CachedCount != 1 || clearRes.Playlist.CachedStubbedCount != 0 || clearRes.Playlist.StubbedCount != 2 {
		t.Fatalf("unexpected playlist stats after clear: %+v", clearRes.Playlist)
	}
	// Ch 1 must still be readable from cache
	novelDir := filepath.Dir(book.ResourceLink)
	ch1Abs, _ := resolveWithinDir(novelDir, clearRes.Playlist.Chapters[0].File)
	ch2Abs, _ := resolveWithinDir(novelDir, clearRes.Playlist.Chapters[1].File)
	if !fileExists(ch1Abs) {
		t.Fatalf("expected Ch 1 cache file to remain intact")
	}
	if fileExists(ch2Abs) {
		t.Fatalf("expected Ch 2 stubbed cache file to be removed")
	}

	// 6. Individual refetch returning CHAPTER_NOT_FOUND marks chapter as stubbed
	svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
		return []byte(`{"error":{"code":"CHAPTER_NOT_FOUND","message":"Chapter deleted"}}`), nil, errors.New("exit status 1")
	}
	missingRes, err := svc.GetOnlineChapter(book.ID, "book/test-novel/ch-1", true)
	if err != nil {
		t.Fatalf("expected structured CHAPTER_STUBBED error, got err=%v", err)
	}
	if missingRes.ErrorCode != "CHAPTER_STUBBED" || !missingRes.Stubbed || !missingRes.Cached {
		t.Fatalf("expected Stubbed=true and Cached=true (old cache kept), got %+v", missingRes)
	}
}

func TestCacheOnlineChaptersBatch(t *testing.T) {
	bookshelf, svc, _ := setupOnlineNovelTestEnv(t)

	shelf, err := bookshelf.CreateBookshelf("Offline Shelf")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}

	book, err := svc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "royalroad",
		NovelPath: "fiction/21220",
		Title:     "Mother of Learning",
		Author:    "nobody103",
		Chapters: []OnlineChapter{
			{Name: "Ch 1", Path: "ch/1", ChapterNumber: 1},
			{Name: "Ch 2", Path: "ch/2", ChapterNumber: 2},
			{Name: "Ch 3", Path: "ch/3", ChapterNumber: 3},
			{Name: "Ch 4", Path: "ch/4", ChapterNumber: 4},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed: %v", err)
	}

	// 1. Batch cache Ch 1..3 where Ch 3 fails with CHAPTER_NOT_FOUND (CLI exits with code 2 and prints JSON)
	var capturedArgs []string
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		capturedArgs = args
		payload := map[string]any{
			"totalChapters": 4,
			"format":        "html",
			"chapters": []map[string]any{
				{"index": 1, "name": "Ch 1", "path": "ch/1", "cached": false, "content": "<p>Body 1</p>"},
				{"index": 2, "name": "Ch 2", "path": "ch/2", "cached": false, "content": "<p>Body 2</p>"},
				{"index": 3, "name": "Ch 3", "path": "ch/3", "error": map[string]any{"code": "CHAPTER_NOT_FOUND", "message": "Removed"}},
			},
		}
		raw, _ := json.Marshal(payload)
		return raw, nil, errors.New("exit status 2")
	}

	res, err := svc.CacheOnlineChaptersBatch(book.ID, []string{"ch/1", "ch/2", "ch/3"})
	if err != nil {
		t.Fatalf("CacheOnlineChaptersBatch failed: %v", err)
	}
	if res.CachedCount != 2 || res.FailedCount != 1 || res.SkippedCount != 0 {
		t.Fatalf("unexpected batch counts: %+v", res)
	}
	if res.Playlist.CachedCount != 2 || res.Playlist.StubbedCount != 1 || !res.Playlist.Chapters[2].Stubbed {
		t.Fatalf("unexpected playlist state after partial batch: %+v", res.Playlist)
	}
	hasFrom := false
	hasTo := false
	for i := 0; i < len(capturedArgs)-1; i++ {
		if capturedArgs[i] == "--from" && capturedArgs[i+1] == "path:ch/1" {
			hasFrom = true
		}
		if capturedArgs[i] == "--to" && capturedArgs[i+1] == "path:ch/3" {
			hasTo = true
		}
	}
	if !hasFrom || !hasTo {
		t.Fatalf("expected --from path:ch/1 and --to path:ch/3 in %v", capturedArgs)
	}

	// 2. Re-running with Ch 1 (cached), Ch 3 (stubbed), and Ch 4 (uncached) should skip Ch 1 & 3 and only fetch Ch 4
	calls := 0
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		calls++
		capturedArgs = args
		return []byte(`{"chapters":[{"index":4,"name":"Ch 4","path":"ch/4","cached":false,"content":"<p>Body 4</p>"}]}`), nil, nil
	}
	res2, err := svc.CacheOnlineChaptersBatch(book.ID, []string{"ch/1", "ch/3", "ch/4"})
	if err != nil {
		t.Fatalf("second CacheOnlineChaptersBatch failed: %v", err)
	}
	if calls != 1 || res2.SkippedCount != 2 || res2.CachedCount != 1 || res2.Playlist.CachedCount != 3 {
		t.Fatalf("unexpected second batch result: calls=%d res=%+v", calls, res2)
	}

	// 3. NEEDS_AUTH from CLI stops batch and returns structured ErrorCode
	svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
		return []byte(`{"error":{"code":"NEEDS_AUTH","message":"Cloudflare check"}}`), nil, errors.New("exit status 1")
	}
	// Reset Ch 4 cache so it attempts a fetch
	ch4Abs, _ := resolveWithinDir(filepath.Dir(book.ResourceLink), res2.Playlist.Chapters[3].File)
	_ = os.Remove(ch4Abs)

	resAuth, err := svc.CacheOnlineChaptersBatch(book.ID, []string{"ch/4"})
	if err != nil {
		t.Fatalf("expected structured NEEDS_AUTH without Go error, got %v", err)
	}
	if resAuth.ErrorCode != "NEEDS_AUTH" {
		t.Fatalf("expected NEEDS_AUTH errorCode, got %+v", resAuth)
	}
}

func TestOnlineChapterPrefetchLookaheadAndEvents(t *testing.T) {
	bookshelf, svc, tmpDir := setupOnlineNovelTestEnv(t)
	cfg, err := NewConfigServiceWithDir(filepath.Join(tmpDir, "cfg"))
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}
	svc.configService = cfg
	t.Cleanup(svc.Close)

	shelf, err := bookshelf.CreateBookshelf("Web Novels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}
	book, err := svc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "royalroad",
		NovelPath: "fiction/21220",
		Title:     "Mother of Learning",
		Author:    "nobody103",
		Chapters: []OnlineChapter{
			{Name: "Ch 1", Path: "ch/1", ChapterNumber: 1},
			{Name: "Ch 2", Path: "ch/2", ChapterNumber: 2},
			{Name: "Ch 3", Path: "ch/3", ChapterNumber: 3},
			{Name: "Ch 4", Path: "ch/4", ChapterNumber: 4},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed: %v", err)
	}

	var fetchedMu sync.Mutex
	var fetchedPaths []string
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		chPath := ""
		for _, a := range args {
			if strings.HasPrefix(a, "ch/") {
				chPath = a
				break
			}
		}
		fetchedMu.Lock()
		fetchedPaths = append(fetchedPaths, chPath)
		fetchedMu.Unlock()
		payload := map[string]any{
			"chapter": map[string]any{"name": "Title " + chPath, "path": chPath},
			"content": "<p>Body " + chPath + "</p>",
		}
		raw, _ := json.Marshal(payload)
		return raw, nil, nil
	}

	var eventsMu sync.Mutex
	var events []OnlineChapterCachedEvent
	AttachOnlineSourcesEventEmitter(svc, func(name string, data any) {
		if name != "online:chapter-cached" {
			return
		}
		if ev, ok := data.(OnlineChapterCachedEvent); ok {
			eventsMu.Lock()
			events = append(events, ev)
			eventsMu.Unlock()
		}
	})

	// Open Ch 1 first so LastReadChapterPath is ch/1.
	if _, err := svc.GetOnlineChapter(book.ID, "ch/1", false); err != nil {
		t.Fatalf("GetOnlineChapter(ch/1) failed: %v", err)
	}

	// Default lookahead is 1: should pre-fetch only ch/2 and keep LastReadChapterPath == ch/1.
	if err := svc.PrefetchOnlineChapters(book.ID, "ch/1"); err != nil {
		t.Fatalf("PrefetchOnlineChapters failed: %v", err)
	}
	svc.prefetchWG.Wait()

	pl, err := svc.GetOnlineNovelPlaylist(book.ID)
	if err != nil {
		t.Fatalf("GetOnlineNovelPlaylist failed: %v", err)
	}
	if pl.LastReadChapterPath != "ch/1" {
		t.Fatalf("expected LastReadChapterPath to stay ch/1, got %q", pl.LastReadChapterPath)
	}
	if !pl.Chapters[1].Cached || pl.Chapters[2].Cached {
		t.Fatalf("expected only ch/2 cached after lookahead=1, got cached=[%v,%v,%v,%v]",
			pl.Chapters[0].Cached, pl.Chapters[1].Cached, pl.Chapters[2].Cached, pl.Chapters[3].Cached)
	}
	eventsMu.Lock()
	if len(events) != 1 || events[0].ChapterPath != "ch/2" || !events[0].Cached || events[0].CachedCount != 2 {
		t.Fatalf("unexpected chapter-cached events: %+v", events)
	}
	eventsMu.Unlock()

	// Lookahead = 2 from ch/2 should cache ch/3 and ch/4.
	if err := cfg.SetChapterPrefetchCount(2); err != nil {
		t.Fatalf("SetChapterPrefetchCount(2) failed: %v", err)
	}
	if err := svc.PrefetchOnlineChapters(book.ID, "ch/2"); err != nil {
		t.Fatalf("PrefetchOnlineChapters(ch/2) failed: %v", err)
	}
	svc.prefetchWG.Wait()

	pl2, err := svc.GetOnlineNovelPlaylist(book.ID)
	if err != nil {
		t.Fatalf("GetOnlineNovelPlaylist failed: %v", err)
	}
	if pl2.CachedCount != 4 {
		t.Fatalf("expected all 4 chapters cached, got %d", pl2.CachedCount)
	}

	// Lookahead = 0 should trigger zero CLI calls.
	if err := cfg.SetChapterPrefetchCount(0); err != nil {
		t.Fatalf("SetChapterPrefetchCount(0) failed: %v", err)
	}
	// Remove ch/4 cache file and verify prefetch does not re-fetch it when disabled.
	ch4Abs, _ := resolveWithinDir(filepath.Dir(book.ResourceLink), pl2.Chapters[3].File)
	_ = os.Remove(ch4Abs)
	fetchedMu.Lock()
	beforeCalls := len(fetchedPaths)
	fetchedMu.Unlock()

	if err := svc.PrefetchOnlineChapters(book.ID, "ch/3"); err != nil {
		t.Fatalf("PrefetchOnlineChapters(disabled) failed: %v", err)
	}
	svc.prefetchWG.Wait()

	fetchedMu.Lock()
	afterCalls := len(fetchedPaths)
	fetchedMu.Unlock()
	if afterCalls != beforeCalls {
		t.Fatalf("expected 0 CLI calls when prefetch count=0, got %d", afterCalls-beforeCalls)
	}
}

func TestOnlineChapterPrefetchDeduplicationAndNonBlockingForeground(t *testing.T) {
	bookshelf, svc, _ := setupOnlineNovelTestEnv(t)
	t.Cleanup(svc.Close)

	shelf, err := bookshelf.CreateBookshelf("Web Novels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}
	book, err := svc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "royalroad",
		NovelPath: "fiction/21220",
		Title:     "Mother of Learning",
		Chapters: []OnlineChapter{
			{Name: "Ch 1", Path: "ch/1", ChapterNumber: 1},
			{Name: "Ch 2", Path: "ch/2", ChapterNumber: 2},
			{Name: "Ch 3", Path: "ch/3", ChapterNumber: 3},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed: %v", err)
	}

	ch2Started := make(chan struct{})
	releaseCh2 := make(chan struct{})
	var ch2Calls atomic.Int32

	svc.runCLI = func(ctx context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		chPath := ""
		for _, a := range args {
			if strings.HasPrefix(a, "ch/") {
				chPath = a
				break
			}
		}
		if chPath == "ch/2" {
			if ch2Calls.Add(1) == 1 {
				close(ch2Started)
			}
			select {
			case <-releaseCh2:
			case <-ctx.Done():
				return nil, nil, ctx.Err()
			}
		}
		payload := map[string]any{
			"chapter": map[string]any{"name": "Name " + chPath, "path": chPath},
			"content": "<p>Content " + chPath + "</p>",
		}
		raw, _ := json.Marshal(payload)
		return raw, nil, nil
	}

	// Cache ch/1 via foreground read.
	if _, err := svc.GetOnlineChapter(book.ID, "ch/1", false); err != nil {
		t.Fatalf("GetOnlineChapter(ch/1) failed: %v", err)
	}

	// Start background prefetch for ch/2 and wait until it is actively inside runCLI.
	if err := svc.PrefetchOnlineChapters(book.ID, "ch/1"); err != nil {
		t.Fatalf("PrefetchOnlineChapters failed: %v", err)
	}
	select {
	case <-ch2Started:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for ch/2 prefetch to start")
	}

	// 1. Foreground read of cached ch/1 must NOT block on ch/2 prefetch.
	ch1Done := make(chan error, 1)
	go func() {
		_, readErr := svc.GetOnlineChapter(book.ID, "ch/1", false)
		ch1Done <- readErr
	}()
	select {
	case readErr := <-ch1Done:
		if readErr != nil {
			t.Fatalf("foreground cached read failed: %v", readErr)
		}
	case <-time.After(1 * time.Second):
		t.Fatalf("foreground cached read blocked on background prefetch")
	}

	// 2. Foreground read of ch/2 joins/promotes the in-flight prefetch and invokes runCLI only once.
	ch2ResultCh := make(chan OnlineChapterContent, 1)
	ch2ErrCh := make(chan error, 1)
	go func() {
		res, readErr := svc.GetOnlineChapter(book.ID, "ch/2", false)
		if readErr != nil {
			ch2ErrCh <- readErr
			return
		}
		ch2ResultCh <- res
	}()

	// Give foreground goroutine a moment to join & promote, then even cancelling prefetch must not abort it.
	time.Sleep(40 * time.Millisecond)
	svc.CancelOnlinePrefetch(book.ID)
	close(releaseCh2)

	select {
	case readErr := <-ch2ErrCh:
		t.Fatalf("promoted foreground read failed: %v", readErr)
	case res := <-ch2ResultCh:
		if res.ContentHTML != "<p>Content ch/2</p>" || !res.Cached {
			t.Fatalf("unexpected promoted ch/2 content: %+v", res)
		}
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for promoted ch/2 read")
	}

	if got := ch2Calls.Load(); got != 1 {
		t.Fatalf("expected ch/2 CLI to be called exactly once (deduplicated), got %d", got)
	}

	pl, err := svc.GetOnlineNovelPlaylist(book.ID)
	if err != nil {
		t.Fatalf("GetOnlineNovelPlaylist failed: %v", err)
	}
	if pl.LastReadChapterPath != "ch/2" {
		t.Fatalf("expected LastReadChapterPath updated to ch/2 after promoted foreground read, got %q", pl.LastReadChapterPath)
	}
}

func TestOnlineChapterPrefetchCancellationAndAuthCooldown(t *testing.T) {
	bookshelf, svc, _ := setupOnlineNovelTestEnv(t)
	t.Cleanup(svc.Close)

	shelf, err := bookshelf.CreateBookshelf("Web Novels")
	if err != nil {
		t.Fatalf("CreateBookshelf failed: %v", err)
	}
	book, err := svc.ImportOnlineNovel(ImportOnlineNovelRequest{
		ShelfID:   shelf.ID,
		PluginID:  "royalroad",
		NovelPath: "fiction/21220",
		Title:     "Mother of Learning",
		Chapters: []OnlineChapter{
			{Name: "Ch 1", Path: "ch/1", ChapterNumber: 1},
			{Name: "Ch 2", Path: "ch/2", ChapterNumber: 2},
			{Name: "Ch 3", Path: "ch/3", ChapterNumber: 3},
		},
	})
	if err != nil {
		t.Fatalf("ImportOnlineNovel failed: %v", err)
	}

	// 1. Cancellation aborts in-flight background CLI context cleanly.
	started := make(chan struct{})
	cancelled := make(chan struct{})
	svc.runCLI = func(ctx context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
		close(started)
		<-ctx.Done()
		close(cancelled)
		return nil, nil, ctx.Err()
	}

	if err := svc.PrefetchOnlineChapters(book.ID, "ch/1"); err != nil {
		t.Fatalf("PrefetchOnlineChapters failed: %v", err)
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("prefetch did not start")
	}
	svc.CancelOnlinePrefetch(book.ID)
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Fatalf("prefetch CLI context was not cancelled")
	}
	svc.prefetchWG.Wait()

	// 2. NEEDS_AUTH pauses prefetch for the plugin; foreground success clears cooldown.
	var authCalls atomic.Int32
	svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
		authCalls.Add(1)
		return []byte(`{"error":{"code":"NEEDS_AUTH","message":"Cloudflare verification required"}}`), nil, errors.New("exit status 1")
	}
	if err := svc.PrefetchOnlineChapters(book.ID, "ch/1"); err != nil {
		t.Fatalf("PrefetchOnlineChapters(NEEDS_AUTH) failed: %v", err)
	}
	svc.prefetchWG.Wait()
	if authCalls.Load() != 1 {
		t.Fatalf("expected 1 CLI call hitting NEEDS_AUTH, got %d", authCalls.Load())
	}

	// While paused, another prefetch attempt should not call CLI.
	if err := svc.PrefetchOnlineChapters(book.ID, "ch/1"); err != nil {
		t.Fatalf("PrefetchOnlineChapters(paused) failed: %v", err)
	}
	svc.prefetchWG.Wait()
	if authCalls.Load() != 1 {
		t.Fatalf("expected plugin cooldown to skip CLI call, got %d calls", authCalls.Load())
	}

	// Successful foreground fetch clears cooldown so prefetch resumes.
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		chPath := "ch/1"
		for _, a := range args {
			if strings.HasPrefix(a, "ch/") {
				chPath = a
				break
			}
		}
		payload := map[string]any{
			"chapter": map[string]any{"name": "Recovered " + chPath, "path": chPath},
			"content": "<p>Recovered " + chPath + "</p>",
		}
		raw, _ := json.Marshal(payload)
		return raw, nil, nil
	}
	if _, err := svc.GetOnlineChapter(book.ID, "ch/1", false); err != nil {
		t.Fatalf("foreground GetOnlineChapter(ch/1) failed: %v", err)
	}
	if err := svc.PrefetchOnlineChapters(book.ID, "ch/1"); err != nil {
		t.Fatalf("PrefetchOnlineChapters(resumed) failed: %v", err)
	}
	svc.prefetchWG.Wait()

	pl, err := svc.GetOnlineNovelPlaylist(book.ID)
	if err != nil {
		t.Fatalf("GetOnlineNovelPlaylist failed: %v", err)
	}
	if !pl.Chapters[1].Cached {
		t.Fatalf("expected ch/2 to be cached after cooldown cleared")
	}
}
