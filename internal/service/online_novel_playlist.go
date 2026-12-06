package service

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	playlistFileName        = "playlist.json"
	chaptersDirName         = "chapters"
	playlistSchemaVer       = 1
	maxCoverDownloadMiB     = 15 << 20
	defaultPrefetchCooldown = 10 * time.Minute
)

// OnlineChapterCachedEvent is emitted on "online:chapter-cached" when background pre-fetch
// caches a chapter or marks it as stubbed.
type OnlineChapterCachedEvent struct {
	BookID             string `json:"bookId"`
	ChapterPath        string `json:"chapterPath"`
	Name               string `json:"name"`
	Cached             bool   `json:"cached"`
	Stubbed            bool   `json:"stubbed"`
	CachedAt           int64  `json:"cachedAt"`
	CachedCount        int    `json:"cachedCount"`
	StubbedCount       int    `json:"stubbedCount"`
	CachedStubbedCount int    `json:"cachedStubbedCount"`
}

type chapterPrefetchJob struct {
	ctx      context.Context
	cancel   context.CancelFunc
	keepKeys map[string]bool
}

type inFlightChapterFetch struct {
	key        string
	done       chan struct{}
	cancel     context.CancelFunc
	foreground bool
	cancelled  bool
	content    OnlineChapterContent
	err        error
}

// PlaylistChapter describes one chapter entry inside a novel's local playlist.json.
type PlaylistChapter struct {
	Name          string  `json:"name"`
	Path          string  `json:"path"`
	ReleaseTime   string  `json:"releaseTime"`
	ChapterNumber float64 `json:"chapterNumber"`
	Page          string  `json:"page"`
	File          string  `json:"file"`
	Cached        bool    `json:"cached"`
	Stubbed       bool    `json:"stubbed"`
	CachedAt      int64   `json:"cachedAt"`
}

// OnlineNovelPlaylist is the local JSON playlist referenced by Book.ResourceLink.
type OnlineNovelPlaylist struct {
	Version             int               `json:"version"`
	BookID              string            `json:"bookId"`
	PluginID            string            `json:"pluginId"`
	PluginLang          string            `json:"pluginLang"`
	NovelPath           string            `json:"novelPath"`
	NovelURL            string            `json:"novelUrl"`
	Title               string            `json:"title"`
	Author              string            `json:"author"`
	LastSyncedAt        int64             `json:"lastSyncedAt"`
	LastReadChapterPath string            `json:"lastReadChapterPath"`
	Chapters            []PlaylistChapter `json:"chapters"`
	CachedCount         int               `json:"cachedCount"`
	StubbedCount        int               `json:"stubbedCount"`
	CachedStubbedCount  int               `json:"cachedStubbedCount"`
	ErrorCode           string            `json:"errorCode"`
	Error               string            `json:"error"`
	Hint                string            `json:"hint"`
}

// OnlineChapterContent represents the persisted and returned JSON payload for a single chapter.
type OnlineChapterContent struct {
	BookID        string  `json:"bookId"`
	PluginID      string  `json:"pluginId"`
	NovelPath     string  `json:"novelPath"`
	Name          string  `json:"name"`
	Path          string  `json:"path"`
	ChapterNumber float64 `json:"chapterNumber"`
	ReleaseTime   string  `json:"releaseTime"`
	ContentHTML   string  `json:"contentHtml"`
	Cached        bool    `json:"cached"`
	Stubbed       bool    `json:"stubbed"`
	FetchedAt     int64   `json:"fetchedAt"`
	ErrorCode     string  `json:"errorCode"`
	Error         string  `json:"error"`
	Hint          string  `json:"hint"`
}

// ImportOnlineNovelRequest carries metadata and initial chapters when adding an online novel to a shelf.
type ImportOnlineNovelRequest struct {
	ShelfID    string          `json:"shelfId"`
	PluginID   string          `json:"pluginId"`
	PluginLang string          `json:"pluginLang"`
	NovelPath  string          `json:"novelPath"`
	SourceURL string          `json:"sourceUrl"`
	Title     string          `json:"title"`
	Author    string          `json:"author"`
	CoverURL  string          `json:"coverUrl"`
	CoverBg   string          `json:"coverBg"`
	Tags      []string        `json:"tags"`
	Chapters  []OnlineChapter `json:"chapters"`
}

// RefreshOnlineNovelCoverResult describes the result of re-downloading a novel's cover from its source.
type RefreshOnlineNovelCoverResult struct {
	BookID    string `json:"bookId"`
	CoverLink string `json:"coverLink"`
	CoverURL  string `json:"coverUrl"`
	ErrorCode string `json:"errorCode"`
	Error     string `json:"error"`
	Hint      string `json:"hint"`
}

// ClearStubbedChaptersResult reports how many locally cached stubbed chapters were cleared.
type ClearStubbedChaptersResult struct {
	ClearedCount int                 `json:"clearedCount"`
	Playlist     OnlineNovelPlaylist `json:"playlist"`
}

// BatchCacheChaptersResult reports the outcome of caching a batch of chapters for offline reading.
type BatchCacheChaptersResult struct {
	CachedCount  int                 `json:"cachedCount"`
	SkippedCount int                 `json:"skippedCount"`
	FailedCount  int                 `json:"failedCount"`
	FailedPaths  []string            `json:"failedPaths"`
	ErrorCode    string              `json:"errorCode"`
	Error        string              `json:"error"`
	Hint         string              `json:"hint"`
	Playlist     OnlineNovelPlaylist `json:"playlist"`
}

type storedChapterFile struct {
	Name          string  `json:"name"`
	Path          string  `json:"path"`
	ChapterNumber float64 `json:"chapterNumber"`
	ReleaseTime   string  `json:"releaseTime"`
	ContentHTML   string  `json:"contentHtml"`
	FetchedAt     int64   `json:"fetchedAt"`
}

func (s *OnlineSourcesService) lockBook(bookID string) *sync.Mutex {
	s.novelLocksMu.Lock()
	defer s.novelLocksMu.Unlock()
	if s.novelLocks == nil {
		s.novelLocks = make(map[string]*sync.Mutex)
	}
	m, ok := s.novelLocks[bookID]
	if !ok {
		m = &sync.Mutex{}
		s.novelLocks[bookID] = m
	}
	return m
}

func chapterCacheRelPath(chapterPath string) string {
	sum := sha256.Sum256([]byte(chapterPath))
	return filepath.ToSlash(filepath.Join(chaptersDirName, hex.EncodeToString(sum[:16])+".json"))
}

func resolveWithinDir(baseDir, relSlash string) (string, error) {
	cleaned := filepath.Clean(filepath.Join(baseDir, filepath.FromSlash(relSlash)))
	rel, err := filepath.Rel(baseDir, cleaned)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("invalid relative path %q", relSlash)
	}
	return cleaned, nil
}

func writeJSONAtomic(dstPath string, v any) error {
	dir := filepath.Dir(dstPath)
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("failed to create directory %s: %w", dir, err)
	}
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return fmt.Errorf("failed to serialize json: %w", err)
	}
	tmpFile, err := os.CreateTemp(dir, filepath.Base(dstPath)+"-*.tmp")
	if err != nil {
		return fmt.Errorf("failed to create temp file: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer func() {
		if tmpPath != "" {
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := tmpFile.Write(raw); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("failed to write temp file: %w", err)
	}
	if err := tmpFile.Sync(); err != nil {
		_ = tmpFile.Close()
		return fmt.Errorf("failed to sync temp file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		return fmt.Errorf("failed to close temp file: %w", err)
	}
	if err := os.Rename(tmpPath, dstPath); err != nil {
		return fmt.Errorf("failed to finalize %s: %w", dstPath, err)
	}
	tmpPath = ""
	return nil
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func (s *OnlineSourcesService) resolveNovelDirAndPlaylist(bookID string) (string, string, error) {
	if s.bookshelf == nil {
		return "", "", errors.New("bookshelf service is not configured")
	}
	cleanID, err := validateBookIDForPath(bookID)
	if err != nil {
		return "", "", err
	}
	booksDir, err := s.bookshelf.EnsureBooksDir()
	if err != nil {
		return "", "", err
	}
	novelDir := filepath.Join(booksDir, cleanID)
	playlistPath := filepath.Join(novelDir, playlistFileName)

	if book, bookErr := s.bookshelf.GetBook(cleanID); bookErr == nil {
		trimmed := strings.TrimSpace(book.ResourceLink)
		if trimmed != "" && strings.HasSuffix(strings.ToLower(trimmed), ".json") {
			playlistPath = trimmed
			novelDir = filepath.Dir(trimmed)
		}
	}
	return novelDir, playlistPath, nil
}

func hydratePlaylistStats(novelDir string, pl *OnlineNovelPlaylist) {
	if pl.Chapters == nil {
		pl.Chapters = []PlaylistChapter{}
	}
	pl.CachedCount = 0
	pl.StubbedCount = 0
	pl.CachedStubbedCount = 0

	for i := range pl.Chapters {
		ch := &pl.Chapters[i]
		if ch.File == "" && ch.Path != "" {
			ch.File = chapterCacheRelPath(ch.Path)
		}
		cached := false
		if ch.File != "" {
			if abs, err := resolveWithinDir(novelDir, ch.File); err == nil && fileExists(abs) {
				cached = true
			}
		}
		ch.Cached = cached
		if !cached {
			ch.CachedAt = 0
		}
		if ch.Cached {
			pl.CachedCount++
		}
		if ch.Stubbed {
			pl.StubbedCount++
			if ch.Cached {
				pl.CachedStubbedCount++
			}
		}
	}
}

func loadPlaylistFile(novelDir, playlistPath string) (*OnlineNovelPlaylist, error) {
	raw, err := os.ReadFile(playlistPath)
	if err != nil {
		return nil, err
	}
	var pl OnlineNovelPlaylist
	if err := json.Unmarshal(raw, &pl); err != nil {
		return nil, fmt.Errorf("failed to parse playlist %s: %w", playlistPath, err)
	}
	if pl.Version == 0 {
		pl.Version = playlistSchemaVer
	}
	hydratePlaylistStats(novelDir, &pl)
	return &pl, nil
}

// FetchOnlineImage downloads an image from coverURL using optional referer headers.
func (s *OnlineSourcesService) FetchOnlineImage(imageURL string, referer string) ([]byte, error) {
	trimmed := strings.TrimSpace(imageURL)
	if trimmed == "" {
		return nil, errors.New("image URL is empty")
	}
	if !strings.HasPrefix(strings.ToLower(trimmed), "http://") && !strings.HasPrefix(strings.ToLower(trimmed), "https://") {
		return nil, fmt.Errorf("unsupported image URL scheme: %q", trimmed)
	}

	req, err := http.NewRequest(http.MethodGet, trimmed, nil)
	if err != nil {
		return nil, fmt.Errorf("invalid image URL %q: %w", trimmed, err)
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
	req.Header.Set("Accept", "image/avif,image/webp,image/apng,image/png,image/jpeg,image/*,*/*;q=0.8")
	if strings.TrimSpace(referer) != "" {
		req.Header.Set("Referer", strings.TrimSpace(referer))
	}

	client := s.httpClient
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("failed to download cover image: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("cover download returned HTTP %d", resp.StatusCode)
	}

	data, err := io.ReadAll(io.LimitReader(resp.Body, maxCoverDownloadMiB+1))
	if err != nil {
		return nil, fmt.Errorf("failed to read cover response body: %w", err)
	}
	if len(data) == 0 {
		return nil, errors.New("cover response body was empty")
	}
	if len(data) > maxCoverDownloadMiB {
		return nil, errors.New("cover image exceeds maximum size limit")
	}
	return data, nil
}

// FetchAndSaveOnlineCover downloads a remote cover URL and stores it as a resized WebP via BookshelfService.
func (s *OnlineSourcesService) FetchAndSaveOnlineCover(bookID string, coverURL string, referer string) (string, error) {
	if s.bookshelf == nil {
		return "", errors.New("bookshelf service is not configured")
	}
	data, err := s.FetchOnlineImage(coverURL, referer)
	if err != nil {
		return "", err
	}
	return s.bookshelf.SaveBookCover(bookID, data)
}

// GetImportedOnlineNovelKeys returns "<pluginId>::<novelPath>" keys for all online novels saved on shelves.
func (s *OnlineSourcesService) GetImportedOnlineNovelKeys() ([]string, error) {
	if s.bookshelf == nil {
		return []string{}, nil
	}
	return s.bookshelf.GetImportedOnlineNovelKeys()
}

// ImportOnlineNovel adds an online novel to the target shelf, downloads its cover thumbnail (best effort),
// persists its online source reference, and initializes its local JSON playlist file (stored in ResourceLink).
func (s *OnlineSourcesService) ImportOnlineNovel(req ImportOnlineNovelRequest) (*Book, error) {
	if s.bookshelf == nil {
		return nil, errors.New("bookshelf service is not configured")
	}
	pluginID := strings.TrimSpace(req.PluginID)
	novelPath := strings.TrimSpace(req.NovelPath)
	if pluginID == "" || novelPath == "" {
		return nil, errors.New("pluginId and novelPath are required")
	}
	if strings.TrimSpace(req.Title) == "" {
		return nil, errors.New("title is required")
	}

	existingID, err := s.bookshelf.FindOnlineBookBySource(pluginID, novelPath)
	if err != nil {
		return nil, err
	}
	if existingID != "" {
		existingBook, getErr := s.bookshelf.GetBook(existingID)
		if getErr == nil {
			if strings.TrimSpace(req.ShelfID) != "" {
				attached, attachErr := s.bookshelf.AddBookToShelf(req.ShelfID, *existingBook)
				if attachErr == nil && attached != nil {
					existingBook = attached
				}
			}
			return existingBook, nil
		}
	}

	savedBook, err := s.bookshelf.AddBookToShelf(req.ShelfID, Book{
		Title:    strings.TrimSpace(req.Title),
		Author:   strings.TrimSpace(req.Author),
		Tags:     req.Tags,
		CoverBg:  strings.TrimSpace(req.CoverBg),
		IsOnline: true,
	})
	if err != nil {
		return nil, err
	}

	booksDir, err := s.bookshelf.EnsureBooksDir()
	if err != nil {
		return nil, err
	}
	novelDir := filepath.Join(booksDir, savedBook.ID)
	chaptersDir := filepath.Join(novelDir, chaptersDirName)
	if err := os.MkdirAll(chaptersDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create chapters directory: %w", err)
	}

	playlistChapters := make([]PlaylistChapter, 0, len(req.Chapters))
	for _, ch := range req.Chapters {
		chPath := strings.TrimSpace(ch.Path)
		if chPath == "" {
			continue
		}
		playlistChapters = append(playlistChapters, PlaylistChapter{
			Name:          ch.Name,
			Path:          chPath,
			ReleaseTime:   ch.ReleaseTime,
			ChapterNumber: ch.ChapterNumber,
			Page:          ch.Page,
			File:          chapterCacheRelPath(chPath),
			Cached:        false,
			Stubbed:       false,
		})
	}

	pluginLang := strings.TrimSpace(req.PluginLang)
	if pluginLang == "" {
		pluginLang = s.getCachedPluginLanguage(pluginID)
	}
	playlist := OnlineNovelPlaylist{
		Version:      playlistSchemaVer,
		BookID:       savedBook.ID,
		PluginID:     pluginID,
		PluginLang:   pluginLang,
		NovelPath:    novelPath,
		NovelURL:     strings.TrimSpace(req.SourceURL),
		Title:        savedBook.Title,
		Author:       savedBook.Author,
		LastSyncedAt: time.Now().UnixMilli(),
		Chapters:     playlistChapters,
	}
	playlistPath := filepath.Join(novelDir, playlistFileName)
	if err := writeJSONAtomic(playlistPath, playlist); err != nil {
		return nil, err
	}

	if err := s.bookshelf.UpdateBookResourceLink(savedBook.ID, playlistPath); err != nil {
		return nil, err
	}
	if err := s.bookshelf.SetOnlineNovelRef(savedBook.ID, pluginID, novelPath, req.SourceURL); err != nil {
		return nil, err
	}

	if strings.TrimSpace(req.CoverURL) != "" {
		// Cover fetch is best-effort so hotlink/network hiccups don't block importing the novel.
		_, _ = s.FetchAndSaveOnlineCover(savedBook.ID, req.CoverURL, req.SourceURL)
	}

	return s.bookshelf.GetBook(savedBook.ID)
}

// RefreshOnlineNovelCover re-fetches the novel's metadata from its source plugin, downloads the cover image,
// and updates the locally stored WebP thumbnail for the book.
func (s *OnlineSourcesService) RefreshOnlineNovelCover(bookID string) (RefreshOnlineNovelCoverResult, error) {
	if s.bookshelf == nil {
		return RefreshOnlineNovelCoverResult{}, errors.New("bookshelf service is not configured")
	}
	ref, err := s.bookshelf.GetOnlineNovelRef(bookID)
	if err != nil {
		return RefreshOnlineNovelCoverResult{}, err
	}

	detail, err := s.GetOnlineNovelDetail(ref.PluginID, ref.NovelPath, false)
	if err != nil {
		return RefreshOnlineNovelCoverResult{}, err
	}
	if detail.ErrorCode != "" || detail.Error != "" {
		return RefreshOnlineNovelCoverResult{
			BookID:    bookID,
			ErrorCode: detail.ErrorCode,
			Error:     detail.Error,
			Hint:      detail.Hint,
		}, nil
	}
	if strings.TrimSpace(detail.Cover) == "" {
		return RefreshOnlineNovelCoverResult{}, errors.New("source did not return a cover image URL")
	}

	referer := detail.URL
	if referer == "" {
		referer = ref.SourceURL
	}
	coverLink, err := s.FetchAndSaveOnlineCover(bookID, detail.Cover, referer)
	if err != nil {
		return RefreshOnlineNovelCoverResult{}, err
	}

	return RefreshOnlineNovelCoverResult{
		BookID:    bookID,
		CoverLink: coverLink,
		CoverURL:  detail.Cover,
	}, nil
}

// GetOnlineNovelPlaylist reads the local playlist.json for an imported online novel and verifies local cache status.
func (s *OnlineSourcesService) GetOnlineNovelPlaylist(bookID string) (OnlineNovelPlaylist, error) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return OnlineNovelPlaylist{}, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return OnlineNovelPlaylist{}, err
	}
	if strings.TrimSpace(pl.PluginLang) == "" && strings.TrimSpace(pl.PluginID) != "" {
		pl.PluginLang = s.getCachedPluginLanguage(pl.PluginID)
	}
	return *pl, nil
}

// SetOnlineNovelLastReadChapter records the most recently opened chapter path in playlist.json.
func (s *OnlineSourcesService) SetOnlineNovelLastReadChapter(bookID string, chapterPath string) error {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return err
	}
	pl.LastReadChapterPath = strings.TrimSpace(chapterPath)
	return writeJSONAtomic(playlistPath, pl)
}

type cliReadSinglePayload struct {
	Novel struct {
		Plugin string `json:"plugin"`
		Path   string `json:"path"`
		Name   string `json:"name"`
		URL    string `json:"url"`
	} `json:"novel"`
	Chapter struct {
		Index int    `json:"index"`
		Name  string `json:"name"`
		Path  string `json:"path"`
	} `json:"chapter"`
	Format     string `json:"format"`
	Offset     int    `json:"offset"`
	NextOffset *int   `json:"nextOffset"`
	TotalChars int    `json:"totalChars"`
	Cached     bool   `json:"cached"`
	Content    string `json:"content"`
}

func (s *OnlineSourcesService) fetchCLIReadChapterContext(ctx context.Context, pluginID string, novelPath string, chapterPath string, refresh bool) (string, string, error) {
	var fullHTML strings.Builder
	chapterName := ""
	offset := 0

	for pageGuard := 0; pageGuard < 50; pageGuard++ {
		if ctx != nil && ctx.Err() != nil {
			return "", "", ctx.Err()
		}
		args := []string{"read", "-p", pluginID, novelPath, chapterPath, "--format", "html", "--json"}
		if offset > 0 {
			args = append(args, "--offset", strconv.Itoa(offset))
		}
		if refresh {
			args = append([]string{"--refresh"}, args...)
		}

		out, err := s.execLNReaderCLIContext(ctx, 45*time.Second, args...)
		if err != nil {
			return "", "", err
		}

		var payload cliReadSinglePayload
		if unmarshalErr := json.Unmarshal(out, &payload); unmarshalErr != nil {
			return "", "", fmt.Errorf("failed to parse chapter output: %w", unmarshalErr)
		}
		if chapterName == "" {
			chapterName = payload.Chapter.Name
		}
		fullHTML.WriteString(payload.Content)
		if payload.NextOffset == nil || *payload.NextOffset <= offset {
			break
		}
		offset = *payload.NextOffset
	}

	return chapterName, fullHTML.String(), nil
}

func chapterFlightKey(bookID, chapterPath string) string {
	return bookID + "::" + chapterPath
}

func (s *OnlineSourcesService) pluginPrefetchGate(pluginID string) chan struct{} {
	s.prefetchMu.Lock()
	defer s.prefetchMu.Unlock()
	if s.pluginPrefetchGates == nil {
		s.pluginPrefetchGates = make(map[string]chan struct{})
	}
	gate, ok := s.pluginPrefetchGates[pluginID]
	if !ok {
		gate = make(chan struct{}, 1)
		s.pluginPrefetchGates[pluginID] = gate
	}
	return gate
}

func (s *OnlineSourcesService) pausePluginPrefetch(pluginID string) {
	if pluginID == "" {
		return
	}
	s.prefetchMu.Lock()
	defer s.prefetchMu.Unlock()
	if s.pluginCooldowns == nil {
		s.pluginCooldowns = make(map[string]time.Time)
	}
	dur := s.prefetchCooldownDur
	if dur <= 0 {
		dur = defaultPrefetchCooldown
	}
	s.pluginCooldowns[pluginID] = time.Now().Add(dur)
}

func (s *OnlineSourcesService) clearPluginPrefetchCooldown(pluginID string) {
	if pluginID == "" {
		return
	}
	s.prefetchMu.Lock()
	delete(s.pluginCooldowns, pluginID)
	s.prefetchMu.Unlock()
}

func (s *OnlineSourcesService) isPluginPrefetchPaused(pluginID string) bool {
	if pluginID == "" {
		return false
	}
	s.prefetchMu.Lock()
	defer s.prefetchMu.Unlock()
	until, ok := s.pluginCooldowns[pluginID]
	if !ok {
		return false
	}
	if time.Now().After(until) {
		delete(s.pluginCooldowns, pluginID)
		return false
	}
	return true
}

func (s *OnlineSourcesService) cancelBackgroundFlightIfNotKept(job *chapterPrefetchJob, flight *inFlightChapterFetch) {
	s.prefetchMu.Lock()
	defer s.prefetchMu.Unlock()
	if flight.foreground {
		return
	}
	if job != nil && job.keepKeys != nil && job.keepKeys[flight.key] {
		return
	}
	flight.cancelled = true
	if flight.cancel != nil {
		flight.cancel()
	}
	if s.inFlightChapters[flight.key] == flight {
		delete(s.inFlightChapters, flight.key)
	}
}

func (s *OnlineSourcesService) persistFetchedChapter(
	bookID string,
	targetPath string,
	fetchedName string,
	contentHTML string,
	updateLastRead bool,
) (OnlineChapterContent, *OnlineChapterCachedEvent, error) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return OnlineChapterContent{}, nil, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return OnlineChapterContent{}, nil, err
	}

	idx := -1
	for i := range pl.Chapters {
		if pl.Chapters[i].Path == targetPath {
			idx = i
			break
		}
	}
	if idx == -1 {
		return OnlineChapterContent{}, nil, fmt.Errorf("chapter %q not found in playlist", targetPath)
	}

	entry := &pl.Chapters[idx]
	if entry.File == "" {
		entry.File = chapterCacheRelPath(targetPath)
	}
	chapterAbsPath, err := resolveWithinDir(novelDir, entry.File)
	if err != nil {
		return OnlineChapterContent{}, nil, err
	}

	now := time.Now().UnixMilli()
	resolvedName := firstNonEmpty(fetchedName, entry.Name)
	stored := storedChapterFile{
		Name:          resolvedName,
		Path:          targetPath,
		ChapterNumber: entry.ChapterNumber,
		ReleaseTime:   entry.ReleaseTime,
		ContentHTML:   contentHTML,
		FetchedAt:     now,
	}
	if err := writeJSONAtomic(chapterAbsPath, stored); err != nil {
		return OnlineChapterContent{}, nil, err
	}

	entry.Name = resolvedName
	entry.Cached = true
	entry.Stubbed = false
	entry.CachedAt = now
	if updateLastRead {
		pl.LastReadChapterPath = targetPath
	}
	hydratePlaylistStats(novelDir, pl)
	if err := writeJSONAtomic(playlistPath, pl); err != nil {
		return OnlineChapterContent{}, nil, err
	}

	content := OnlineChapterContent{
		BookID:        pl.BookID,
		PluginID:      pl.PluginID,
		NovelPath:     pl.NovelPath,
		Name:          resolvedName,
		Path:          targetPath,
		ChapterNumber: entry.ChapterNumber,
		ReleaseTime:   entry.ReleaseTime,
		ContentHTML:   contentHTML,
		Cached:        true,
		Stubbed:       false,
		FetchedAt:     now,
	}
	evt := &OnlineChapterCachedEvent{
		BookID:             pl.BookID,
		ChapterPath:        targetPath,
		Name:               resolvedName,
		Cached:             true,
		Stubbed:            false,
		CachedAt:           now,
		CachedCount:        pl.CachedCount,
		StubbedCount:       pl.StubbedCount,
		CachedStubbedCount: pl.CachedStubbedCount,
	}
	return content, evt, nil
}

func (s *OnlineSourcesService) markChapterStubbed(
	bookID string,
	targetPath string,
	errMsg string,
	errHint string,
) (OnlineChapterContent, *OnlineChapterCachedEvent, error) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return OnlineChapterContent{}, nil, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return OnlineChapterContent{}, nil, err
	}

	idx := -1
	for i := range pl.Chapters {
		if pl.Chapters[i].Path == targetPath {
			idx = i
			break
		}
	}
	if idx == -1 {
		return OnlineChapterContent{}, nil, fmt.Errorf("chapter %q not found in playlist", targetPath)
	}

	entry := &pl.Chapters[idx]
	if entry.File == "" {
		entry.File = chapterCacheRelPath(targetPath)
	}
	cached := false
	if chapterAbsPath, relErr := resolveWithinDir(novelDir, entry.File); relErr == nil {
		cached = fileExists(chapterAbsPath)
	}
	entry.Stubbed = true
	entry.Cached = cached
	hydratePlaylistStats(novelDir, pl)
	_ = writeJSONAtomic(playlistPath, pl)

	content := OnlineChapterContent{
		BookID:        pl.BookID,
		PluginID:      pl.PluginID,
		NovelPath:     pl.NovelPath,
		Name:          entry.Name,
		Path:          targetPath,
		ChapterNumber: entry.ChapterNumber,
		ReleaseTime:   entry.ReleaseTime,
		Cached:        entry.Cached,
		Stubbed:       true,
		ErrorCode:     "CHAPTER_STUBBED",
		Error:         errMsg,
		Hint:          errHint,
	}
	evt := &OnlineChapterCachedEvent{
		BookID:             pl.BookID,
		ChapterPath:        targetPath,
		Name:               entry.Name,
		Cached:             entry.Cached,
		Stubbed:            true,
		CachedAt:           entry.CachedAt,
		CachedCount:        pl.CachedCount,
		StubbedCount:       pl.StubbedCount,
		CachedStubbedCount: pl.CachedStubbedCount,
	}
	return content, evt, nil
}

func (s *OnlineSourcesService) updateLastReadChapter(bookID, targetPath string) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()
	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return
	}
	if pl.LastReadChapterPath != targetPath {
		pl.LastReadChapterPath = targetPath
		_ = writeJSONAtomic(playlistPath, pl)
	}
}

type chapterLookupSnapshot struct {
	bookID         string
	pluginID       string
	novelPath      string
	entryName      string
	entryNumber    float64
	entryRelease   string
	entryStubbed   bool
	chapterAbsPath string
	cachedContent  *OnlineChapterContent
}

func (s *OnlineSourcesService) inspectChapterForFetch(bookID, targetPath string, forceRefetch, updateLastRead bool) (chapterLookupSnapshot, error) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return chapterLookupSnapshot{}, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return chapterLookupSnapshot{}, err
	}

	idx := -1
	for i := range pl.Chapters {
		if pl.Chapters[i].Path == targetPath {
			idx = i
			break
		}
	}
	if idx == -1 {
		return chapterLookupSnapshot{}, fmt.Errorf("chapter %q not found in playlist", targetPath)
	}

	entry := &pl.Chapters[idx]
	if entry.File == "" {
		entry.File = chapterCacheRelPath(targetPath)
	}
	chapterAbsPath, err := resolveWithinDir(novelDir, entry.File)
	if err != nil {
		return chapterLookupSnapshot{}, err
	}

	snap := chapterLookupSnapshot{
		bookID:         pl.BookID,
		pluginID:       pl.PluginID,
		novelPath:      pl.NovelPath,
		entryName:      entry.Name,
		entryNumber:    entry.ChapterNumber,
		entryRelease:   entry.ReleaseTime,
		entryStubbed:   entry.Stubbed,
		chapterAbsPath: chapterAbsPath,
	}

	// Serve from cache unless forceRefetch is requested. Cached stubbed chapters remain readable.
	if !forceRefetch && fileExists(chapterAbsPath) {
		raw, readErr := os.ReadFile(chapterAbsPath)
		if readErr == nil {
			var stored storedChapterFile
			if unmarshalErr := json.Unmarshal(raw, &stored); unmarshalErr == nil {
				if updateLastRead && pl.LastReadChapterPath != targetPath {
					pl.LastReadChapterPath = targetPath
					_ = writeJSONAtomic(playlistPath, pl)
				}
				snap.cachedContent = &OnlineChapterContent{
					BookID:        pl.BookID,
					PluginID:      pl.PluginID,
					NovelPath:     pl.NovelPath,
					Name:          firstNonEmpty(stored.Name, entry.Name),
					Path:          targetPath,
					ChapterNumber: entry.ChapterNumber,
					ReleaseTime:   firstNonEmpty(stored.ReleaseTime, entry.ReleaseTime),
					ContentHTML:   stored.ContentHTML,
					Cached:        true,
					Stubbed:       entry.Stubbed,
					FetchedAt:     stored.FetchedAt,
				}
				return snap, nil
			}
		}
	}

	return snap, nil
}

// GetOnlineChapter loads a chapter from local JSON cache or fetches it via `@lnreader/cli read`,
// storing the result as a per-chapter JSON file and updating playlist.json.
func (s *OnlineSourcesService) GetOnlineChapter(bookID string, chapterPath string, forceRefetch bool) (OnlineChapterContent, error) {
	targetPath := strings.TrimSpace(chapterPath)
	if targetPath == "" {
		return OnlineChapterContent{}, errors.New("chapterPath is required")
	}

	snap, err := s.inspectChapterForFetch(bookID, targetPath, forceRefetch, true)
	if err != nil {
		return OnlineChapterContent{}, err
	}
	if snap.cachedContent != nil {
		return *snap.cachedContent, nil
	}
	if snap.entryStubbed && !forceRefetch {
		return OnlineChapterContent{
			BookID:        snap.bookID,
			PluginID:      snap.pluginID,
			NovelPath:     snap.novelPath,
			Name:          snap.entryName,
			Path:          targetPath,
			ChapterNumber: snap.entryNumber,
			ReleaseTime:   snap.entryRelease,
			Cached:        false,
			Stubbed:       true,
			ErrorCode:     "CHAPTER_STUBBED",
			Error:         "This chapter was removed from the source and is not cached locally.",
		}, nil
	}

	flightKey := chapterFlightKey(bookID, targetPath)
	var flight *inFlightChapterFetch

	if !forceRefetch {
		s.prefetchMu.Lock()
		if s.inFlightChapters == nil {
			s.inFlightChapters = make(map[string]*inFlightChapterFetch)
		}
		if existing, ok := s.inFlightChapters[flightKey]; ok && !existing.cancelled {
			// Promote any active background pre-fetch for this chapter so it won't be cancelled.
			existing.foreground = true
			s.prefetchMu.Unlock()

			<-existing.done
			if existing.err == nil && existing.content.ErrorCode == "" && existing.content.Error == "" {
				s.updateLastReadChapter(bookID, targetPath)
				s.clearPluginPrefetchCooldown(snap.pluginID)
			}
			return existing.content, existing.err
		}
		flight = &inFlightChapterFetch{
			key:        flightKey,
			done:       make(chan struct{}),
			foreground: true,
		}
		s.inFlightChapters[flightKey] = flight
		s.prefetchMu.Unlock()
	}

	finishFlight := func(content OnlineChapterContent, fetchErr error) (OnlineChapterContent, error) {
		if flight != nil {
			flight.content = content
			flight.err = fetchErr
			s.prefetchMu.Lock()
			if s.inFlightChapters[flightKey] == flight {
				delete(s.inFlightChapters, flightKey)
			}
			s.prefetchMu.Unlock()
			close(flight.done)
		}
		return content, fetchErr
	}

	fetchedName, contentHTML, fetchErr := s.fetchCLIReadChapterContext(context.Background(), snap.pluginID, snap.novelPath, targetPath, forceRefetch)
	if fetchErr != nil {
		if ce, ok := extractCLIError(fetchErr); ok {
			if ce.Code == "CHAPTER_NOT_FOUND" {
				content, _, markErr := s.markChapterStubbed(bookID, targetPath, ce.Message, ce.Hint)
				if markErr != nil {
					return finishFlight(OnlineChapterContent{}, markErr)
				}
				return finishFlight(content, nil)
			}
			return finishFlight(OnlineChapterContent{
				BookID:        snap.bookID,
				PluginID:      snap.pluginID,
				NovelPath:     snap.novelPath,
				Name:          snap.entryName,
				Path:          targetPath,
				ChapterNumber: snap.entryNumber,
				ReleaseTime:   snap.entryRelease,
				Cached:        fileExists(snap.chapterAbsPath),
				Stubbed:       snap.entryStubbed,
				ErrorCode:     ce.Code,
				Error:         ce.Message,
				Hint:          ce.Hint,
			}, nil)
		}
		return finishFlight(OnlineChapterContent{}, fetchErr)
	}

	content, _, persistErr := s.persistFetchedChapter(bookID, targetPath, fetchedName, contentHTML, true)
	if persistErr != nil {
		return finishFlight(OnlineChapterContent{}, persistErr)
	}
	s.clearPluginPrefetchCooldown(snap.pluginID)
	return finishFlight(content, nil)
}

// PrefetchOnlineChapters schedules silent background caching of the next N chapters after
// activeChapterPath, where N is read from ConfigService.ChapterPrefetchCount (default 1, 0 = off).
func (s *OnlineSourcesService) PrefetchOnlineChapters(bookID string, activeChapterPath string) error {
	cleanBookID := strings.TrimSpace(bookID)
	activePath := strings.TrimSpace(activeChapterPath)
	if cleanBookID == "" || activePath == "" {
		return nil
	}

	lookahead := DefaultChapterPrefetchCount
	if s.configService != nil {
		lookahead = NormalizeChapterPrefetchCount(s.configService.GetConfigData().ChapterPrefetchCount)
	}
	if lookahead <= 0 {
		s.CancelOnlinePrefetch(cleanBookID)
		return nil
	}

	mu := s.lockBook(cleanBookID)
	mu.Lock()
	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(cleanBookID)
	if err != nil {
		mu.Unlock()
		return nil
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		mu.Unlock()
		return nil
	}

	activeIdx := -1
	for i := range pl.Chapters {
		if pl.Chapters[i].Path == activePath {
			activeIdx = i
			break
		}
	}
	if activeIdx < 0 {
		mu.Unlock()
		s.CancelOnlinePrefetch(cleanBookID)
		return nil
	}

	pluginID := pl.PluginID
	targets := make([]string, 0, lookahead)
	for i := activeIdx + 1; i < len(pl.Chapters) && i <= activeIdx+lookahead; i++ {
		ch := pl.Chapters[i]
		p := strings.TrimSpace(ch.Path)
		if p == "" || ch.Cached || ch.Stubbed {
			continue
		}
		targets = append(targets, p)
	}
	mu.Unlock()

	if len(targets) == 0 || s.isPluginPrefetchPaused(pluginID) {
		s.CancelOnlinePrefetch(cleanBookID)
		return nil
	}

	keepKeys := make(map[string]bool, len(targets))
	for _, p := range targets {
		keepKeys[chapterFlightKey(cleanBookID, p)] = true
	}

	ctx, cancel := context.WithCancel(context.Background())
	job := &chapterPrefetchJob{
		ctx:    ctx,
		cancel: cancel,
	}

	s.prefetchMu.Lock()
	if s.prefetchJobs == nil {
		s.prefetchJobs = make(map[string]*chapterPrefetchJob)
	}
	if prev, ok := s.prefetchJobs[cleanBookID]; ok && prev != nil {
		prev.keepKeys = keepKeys
		prev.cancel()
	}
	s.prefetchJobs[cleanBookID] = job
	s.prefetchWG.Add(1)
	s.prefetchMu.Unlock()

	go s.runChapterPrefetchJob(job, cleanBookID, pluginID, targets)
	return nil
}

// CancelOnlinePrefetch cancels any active background pre-fetch worker for bookID.
// Chapters already promoted to foreground reads are left to complete undisturbed.
func (s *OnlineSourcesService) CancelOnlinePrefetch(bookID string) {
	cleanBookID := strings.TrimSpace(bookID)
	if cleanBookID == "" {
		return
	}
	s.prefetchMu.Lock()
	if prev, ok := s.prefetchJobs[cleanBookID]; ok && prev != nil {
		prev.keepKeys = nil
		prev.cancel()
		delete(s.prefetchJobs, cleanBookID)
	}
	s.prefetchMu.Unlock()
}

// Close cancels all active background chapter pre-fetch jobs and waits for them to exit.
func (s *OnlineSourcesService) Close() {
	s.prefetchMu.Lock()
	for id, job := range s.prefetchJobs {
		if job != nil {
			job.keepKeys = nil
			job.cancel()
		}
		delete(s.prefetchJobs, id)
	}
	s.prefetchMu.Unlock()
	s.prefetchWG.Wait()
}

func (s *OnlineSourcesService) runChapterPrefetchJob(job *chapterPrefetchJob, bookID string, pluginID string, targets []string) {
	defer s.prefetchWG.Done()
	defer func() {
		job.cancel()
		s.prefetchMu.Lock()
		if s.prefetchJobs[bookID] == job {
			delete(s.prefetchJobs, bookID)
		}
		s.prefetchMu.Unlock()
	}()

	gate := s.pluginPrefetchGate(pluginID)

	for _, chPath := range targets {
		if job.ctx.Err() != nil || s.isPluginPrefetchPaused(pluginID) {
			return
		}

		select {
		case gate <- struct{}{}:
		case <-job.ctx.Done():
			return
		}

		stop := s.prefetchSingleChapter(job, bookID, chPath)
		<-gate
		if stop {
			return
		}
	}
}

func (s *OnlineSourcesService) prefetchSingleChapter(job *chapterPrefetchJob, bookID string, targetPath string) bool {
	if job.ctx.Err() != nil {
		return true
	}

	snap, err := s.inspectChapterForFetch(bookID, targetPath, false, false)
	if err != nil {
		slog.Default().With("component", "online").Debug("prefetch inspect skipped",
			"bookId", bookID,
			"chapterPath", targetPath,
			"err", err,
		)
		return false
	}
	if snap.cachedContent != nil || snap.entryStubbed {
		return false
	}
	if s.isPluginPrefetchPaused(snap.pluginID) {
		return true
	}

	flightKey := chapterFlightKey(bookID, targetPath)

	s.prefetchMu.Lock()
	if s.inFlightChapters == nil {
		s.inFlightChapters = make(map[string]*inFlightChapterFetch)
	}
	if existing, ok := s.inFlightChapters[flightKey]; ok && !existing.cancelled {
		s.prefetchMu.Unlock()
		select {
		case <-existing.done:
			if existing.err != nil || existing.content.ErrorCode == "NEEDS_AUTH" || existing.content.ErrorCode == "BUDGET_EXCEEDED" {
				return true
			}
			return false
		case <-job.ctx.Done():
			return true
		}
	}

	fetchCtx, fetchCancel := context.WithCancel(context.Background())
	flight := &inFlightChapterFetch{
		key:        flightKey,
		done:       make(chan struct{}),
		cancel:     fetchCancel,
		foreground: false,
	}
	s.inFlightChapters[flightKey] = flight
	s.prefetchMu.Unlock()

	defer fetchCancel()

	// Bridge job cancellation to this background fetch unless promoted to foreground or kept by a newer window.
	go func() {
		select {
		case <-job.ctx.Done():
			s.cancelBackgroundFlightIfNotKept(job, flight)
		case <-flight.done:
		}
	}()

	finishFlight := func(content OnlineChapterContent, fetchErr error) {
		flight.content = content
		flight.err = fetchErr
		s.prefetchMu.Lock()
		if s.inFlightChapters[flightKey] == flight {
			delete(s.inFlightChapters, flightKey)
		}
		s.prefetchMu.Unlock()
		close(flight.done)
	}

	fetchedName, contentHTML, fetchErr := s.fetchCLIReadChapterContext(fetchCtx, snap.pluginID, snap.novelPath, targetPath, false)
	if fetchErr != nil {
		if fetchCtx.Err() != nil {
			finishFlight(OnlineChapterContent{}, fetchErr)
			return true
		}
		if ce, ok := extractCLIError(fetchErr); ok {
			if ce.Code == "CHAPTER_NOT_FOUND" {
				content, evt, markErr := s.markChapterStubbed(bookID, targetPath, ce.Message, ce.Hint)
				finishFlight(content, markErr)
				if evt != nil {
					s.emitOnlineEvent("online:chapter-cached", *evt)
				}
				return false
			}
			if ce.Code == "NEEDS_AUTH" || ce.Code == "BUDGET_EXCEEDED" {
				s.pausePluginPrefetch(snap.pluginID)
				slog.Default().With("component", "online").Info("pausing chapter prefetch for plugin",
					"pluginId", snap.pluginID,
					"code", ce.Code,
				)
			}
			finishFlight(OnlineChapterContent{
				BookID:        snap.bookID,
				PluginID:      snap.pluginID,
				NovelPath:     snap.novelPath,
				Name:          snap.entryName,
				Path:          targetPath,
				ChapterNumber: snap.entryNumber,
				ReleaseTime:   snap.entryRelease,
				Cached:        fileExists(snap.chapterAbsPath),
				Stubbed:       snap.entryStubbed,
				ErrorCode:     ce.Code,
				Error:         ce.Message,
				Hint:          ce.Hint,
			}, nil)
			return true
		}
		slog.Default().With("component", "online").Debug("chapter prefetch failed",
			"bookId", bookID,
			"chapterPath", targetPath,
			"err", fetchErr,
		)
		finishFlight(OnlineChapterContent{}, fetchErr)
		return true
	}

	content, evt, persistErr := s.persistFetchedChapter(bookID, targetPath, fetchedName, contentHTML, false)
	finishFlight(content, persistErr)
	if persistErr != nil {
		slog.Default().With("component", "online").Warn("chapter prefetch persist failed",
			"bookId", bookID,
			"chapterPath", targetPath,
			"err", persistErr,
		)
		return true
	}
	if evt != nil {
		s.emitOnlineEvent("online:chapter-cached", *evt)
	}
	return false
}

// RefreshOnlineNovelPlaylist re-fetches the entire chapter list from the source plugin,
// reconciles new/updated chapters, marks disappeared chapters as STUBBED, and preserves CACHED
// status when a local chapter JSON file still exists.
func (s *OnlineSourcesService) RefreshOnlineNovelPlaylist(bookID string) (OnlineNovelPlaylist, error) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return OnlineNovelPlaylist{}, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return OnlineNovelPlaylist{}, err
	}

	detail, err := s.GetOnlineNovelDetail(pl.PluginID, pl.NovelPath, true)
	if err != nil {
		return OnlineNovelPlaylist{}, err
	}
	if detail.ErrorCode != "" || detail.Error != "" {
		return OnlineNovelPlaylist{
			ErrorCode: detail.ErrorCode,
			Error:     detail.Error,
			Hint:      detail.Hint,
		}, nil
	}

	oldByPath := make(map[string]PlaylistChapter, len(pl.Chapters))
	for _, ch := range pl.Chapters {
		oldByPath[ch.Path] = ch
	}

	remotePaths := make(map[string]bool, len(detail.Chapters))
	for _, ch := range detail.Chapters {
		p := strings.TrimSpace(ch.Path)
		if p != "" {
			remotePaths[p] = true
		}
	}

	// Preserve relative positions of stubbed chapters by bucketing them after the most recent surviving chapter.
	leadingStubs := make([]PlaylistChapter, 0)
	stubsAfter := make(map[string][]PlaylistChapter)
	lastSurvivingPath := ""
	for _, oldCh := range pl.Chapters {
		if remotePaths[oldCh.Path] {
			lastSurvivingPath = oldCh.Path
			continue
		}
		oldCh.Stubbed = true
		if oldCh.File == "" {
			oldCh.File = chapterCacheRelPath(oldCh.Path)
		}
		if abs, relErr := resolveWithinDir(novelDir, oldCh.File); relErr == nil {
			oldCh.Cached = fileExists(abs)
		} else {
			oldCh.Cached = false
		}
		if !oldCh.Cached {
			oldCh.CachedAt = 0
		}
		if lastSurvivingPath == "" {
			leadingStubs = append(leadingStubs, oldCh)
		} else {
			stubsAfter[lastSurvivingPath] = append(stubsAfter[lastSurvivingPath], oldCh)
		}
	}

	reconciled := make([]PlaylistChapter, 0, len(detail.Chapters)+len(leadingStubs))
	reconciled = append(reconciled, leadingStubs...)
	seenRemote := make(map[string]bool, len(detail.Chapters))

	for _, remoteCh := range detail.Chapters {
		chPath := strings.TrimSpace(remoteCh.Path)
		if chPath == "" || seenRemote[chPath] {
			continue
		}
		seenRemote[chPath] = true

		entry := PlaylistChapter{
			Name:          remoteCh.Name,
			Path:          chPath,
			ReleaseTime:   remoteCh.ReleaseTime,
			ChapterNumber: remoteCh.ChapterNumber,
			Page:          remoteCh.Page,
			File:          chapterCacheRelPath(chPath),
			Stubbed:       false,
		}
		if prev, ok := oldByPath[chPath]; ok {
			if prev.File != "" {
				entry.File = prev.File
			}
			entry.CachedAt = prev.CachedAt
		}
		if abs, relErr := resolveWithinDir(novelDir, entry.File); relErr == nil {
			entry.Cached = fileExists(abs)
		}
		if !entry.Cached {
			entry.CachedAt = 0
		}

		reconciled = append(reconciled, entry)
		if followingStubs, ok := stubsAfter[chPath]; ok {
			reconciled = append(reconciled, followingStubs...)
		}
	}

	pl.Chapters = reconciled
	pl.LastSyncedAt = time.Now().UnixMilli()
	if strings.TrimSpace(detail.Name) != "" {
		pl.Title = detail.Name
	}
	if strings.TrimSpace(detail.Author) != "" {
		pl.Author = detail.Author
	}
	if strings.TrimSpace(detail.URL) != "" {
		pl.NovelURL = detail.URL
	}

	hydratePlaylistStats(novelDir, pl)
	if err := writeJSONAtomic(playlistPath, pl); err != nil {
		return OnlineNovelPlaylist{}, err
	}
	return *pl, nil
}

// ClearCachedStubbedChapters deletes locally cached chapter JSON files for chapters marked as STUBBED,
// updating playlist.json and returning the count of removed cache files.
func (s *OnlineSourcesService) ClearCachedStubbedChapters(bookID string) (ClearStubbedChaptersResult, error) {
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return ClearStubbedChaptersResult{}, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return ClearStubbedChaptersResult{}, err
	}

	cleared := 0
	for i := range pl.Chapters {
		ch := &pl.Chapters[i]
		if !ch.Stubbed || ch.File == "" {
			continue
		}
		abs, relErr := resolveWithinDir(novelDir, ch.File)
		if relErr != nil {
			continue
		}
		if fileExists(abs) {
			if removeErr := os.Remove(abs); removeErr != nil {
				return ClearStubbedChaptersResult{}, fmt.Errorf("failed to remove cached stubbed chapter %s: %w", abs, removeErr)
			}
			cleared++
		}
		ch.Cached = false
		ch.CachedAt = 0
	}

	hydratePlaylistStats(novelDir, pl)
	if err := writeJSONAtomic(playlistPath, pl); err != nil {
		return ClearStubbedChaptersResult{}, err
	}

	return ClearStubbedChaptersResult{
		ClearedCount: cleared,
		Playlist:     *pl,
	}, nil
}

type cliReadRangeChapter struct {
	Index   int    `json:"index"`
	Name    string `json:"name"`
	Path    string `json:"path"`
	Cached  bool   `json:"cached"`
	Content string `json:"content"`
	Error   *struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Hint    string `json:"hint"`
	} `json:"error"`
}

type cliReadRangePayload struct {
	Chapters []cliReadRangeChapter `json:"chapters"`
}

// CacheOnlineChaptersBatch fetches uncached chapters in chapterPaths using `@lnreader/cli read --from ... --to ...`
// and stores them into local per-chapter JSON cache files, updating playlist.json.
func (s *OnlineSourcesService) CacheOnlineChaptersBatch(bookID string, chapterPaths []string) (BatchCacheChaptersResult, error) {
	s.CancelOnlinePrefetch(bookID)
	mu := s.lockBook(bookID)
	mu.Lock()
	defer mu.Unlock()

	novelDir, playlistPath, err := s.resolveNovelDirAndPlaylist(bookID)
	if err != nil {
		return BatchCacheChaptersResult{}, err
	}
	pl, err := loadPlaylistFile(novelDir, playlistPath)
	if err != nil {
		return BatchCacheChaptersResult{}, err
	}

	indexByPath := make(map[string]int, len(pl.Chapters))
	strippedIndexByPath := make(map[string]int, len(pl.Chapters))
	for i, ch := range pl.Chapters {
		indexByPath[ch.Path] = i
		stripped := strings.TrimLeft(ch.Path, "/")
		if _, exists := strippedIndexByPath[stripped]; !exists {
			strippedIndexByPath[stripped] = i
		}
	}

	seenRequested := make(map[string]bool, len(chapterPaths))
	targetIndices := make([]int, 0, len(chapterPaths))
	targetSet := make(map[int]bool, len(chapterPaths))
	skippedCount := 0

	for _, rawPath := range chapterPaths {
		p := strings.TrimSpace(rawPath)
		if p == "" || seenRequested[p] {
			continue
		}
		seenRequested[p] = true

		idx, ok := indexByPath[p]
		if !ok {
			skippedCount++
			continue
		}
		entry := &pl.Chapters[idx]
		if entry.Stubbed || entry.Cached {
			skippedCount++
			continue
		}
		targetIndices = append(targetIndices, idx)
		targetSet[idx] = true
	}

	res := BatchCacheChaptersResult{
		SkippedCount: skippedCount,
		FailedPaths:  []string{},
	}

	if len(targetIndices) == 0 {
		res.Playlist = *pl
		return res, nil
	}

	sort.Ints(targetIndices)

	// Group into strictly contiguous playlist index runs so we never fetch unwanted gaps.
	type indexRun struct {
		start int
		end   int
	}
	runs := make([]indexRun, 0, 4)
	cur := indexRun{start: targetIndices[0], end: targetIndices[0]}
	for _, idx := range targetIndices[1:] {
		if idx == cur.end+1 {
			cur.end = idx
		} else {
			runs = append(runs, cur)
			cur = indexRun{start: idx, end: idx}
		}
	}
	runs = append(runs, cur)

	dirty := false
	for _, run := range runs {
		firstPath := pl.Chapters[run.start].Path
		lastPath := pl.Chapters[run.end].Path
		count := run.end - run.start + 1
		timeout := time.Duration(45+count*15) * time.Second
		if timeout > 10*time.Minute {
			timeout = 10 * time.Minute
		}

		args := []string{
			"read", "-p", pl.PluginID, pl.NovelPath,
			"--from", "path:" + firstPath,
			"--to", "path:" + lastPath,
			"--format", "html",
			"--json",
		}
		stdout, stderr, runErr := s.execLNReaderCLIRaw(timeout, args...)
		trimmedOut := bytes.TrimSpace(stdout)

		var payload cliReadRangePayload
		parsedRange := false
		if len(trimmedOut) > 0 {
			if unmarshalErr := json.Unmarshal(trimmedOut, &payload); unmarshalErr == nil && payload.Chapters != nil {
				parsedRange = true
			}
		}

		if !parsedRange {
			if runErr != nil {
				cliErr := formatCLIError(stdout, stderr, runErr)
				if ce, ok := extractCLIError(cliErr); ok {
					res.ErrorCode = ce.Code
					res.Error = ce.Message
					res.Hint = ce.Hint
					break
				}
				if dirty {
					hydratePlaylistStats(novelDir, pl)
					_ = writeJSONAtomic(playlistPath, pl)
				}
				return BatchCacheChaptersResult{}, cliErr
			}
			if dirty {
				hydratePlaylistStats(novelDir, pl)
				_ = writeJSONAtomic(playlistPath, pl)
			}
			return BatchCacheChaptersResult{}, errors.New("failed to parse batch chapter output")
		}

		now := time.Now().UnixMilli()
		stopBatch := false
		for _, ch := range payload.Chapters {
			idx, ok := indexByPath[ch.Path]
			if !ok {
				idx, ok = strippedIndexByPath[strings.TrimLeft(ch.Path, "/")]
			}
			if !ok || !targetSet[idx] {
				continue
			}

			entry := &pl.Chapters[idx]
			if ch.Error != nil {
				res.FailedCount++
				res.FailedPaths = append(res.FailedPaths, entry.Path)
				if ch.Error.Code == "CHAPTER_NOT_FOUND" {
					entry.Stubbed = true
					dirty = true
				}
				if ch.Error.Code == "NEEDS_AUTH" || ch.Error.Code == "BUDGET_EXCEEDED" {
					res.ErrorCode = ch.Error.Code
					res.Error = ch.Error.Message
					res.Hint = ch.Error.Hint
					stopBatch = true
					break
				}
				continue
			}

			if entry.File == "" {
				entry.File = chapterCacheRelPath(entry.Path)
			}
			chapterAbsPath, relErr := resolveWithinDir(novelDir, entry.File)
			if relErr != nil {
				res.FailedCount++
				res.FailedPaths = append(res.FailedPaths, entry.Path)
				continue
			}

			resolvedName := firstNonEmpty(ch.Name, entry.Name)
			stored := storedChapterFile{
				Name:          resolvedName,
				Path:          entry.Path,
				ChapterNumber: entry.ChapterNumber,
				ReleaseTime:   entry.ReleaseTime,
				ContentHTML:   ch.Content,
				FetchedAt:     now,
			}
			if writeErr := writeJSONAtomic(chapterAbsPath, stored); writeErr != nil {
				res.FailedCount++
				res.FailedPaths = append(res.FailedPaths, entry.Path)
				continue
			}

			entry.Name = resolvedName
			entry.Cached = true
			entry.Stubbed = false
			entry.CachedAt = now
			res.CachedCount++
			dirty = true
		}

		if stopBatch {
			break
		}
	}

	hydratePlaylistStats(novelDir, pl)
	if dirty {
		if err := writeJSONAtomic(playlistPath, pl); err != nil {
			return BatchCacheChaptersResult{}, err
		}
	}
	res.Playlist = *pl
	return res, nil
}

func firstNonEmpty(a, b string) string {
	if strings.TrimSpace(a) != "" {
		return a
	}
	return b
}
