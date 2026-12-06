package service

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// MinNodeMajorVersion is the minimum Node.js major version required for online sources.
	MinNodeMajorVersion = 22
	// LNReaderCLIDirName is the directory under ~/.theia-reader where @lnreader/cli is installed.
	LNReaderCLIDirName = "lnreader"
	// LNReaderCLIPackageName is the npm package installed for online sources support.
	LNReaderCLIPackageName = "@lnreader/cli"
	// LNReaderCLIBrowserPackageName is the companion browser auth add-on package.
	LNReaderCLIBrowserPackageName = "@lnreader/cli-browser"
)

// NodeCheckResult describes the result of checking for Node.js on the local PATH.
type NodeCheckResult struct {
	Found          bool   `json:"found"`
	IsSupported    bool   `json:"isSupported"`
	Version        string `json:"version"`
	MajorVersion   int    `json:"majorVersion"`
	ExecutablePath string `json:"executablePath"`
	NpmPath        string `json:"npmPath"`
	Error          string `json:"error"`
}

// LNReaderCLICheckResult describes whether both @lnreader/cli and @lnreader/cli-browser
// are installed in ~/.theia-reader/lnreader.
type LNReaderCLICheckResult struct {
	Installed        bool   `json:"installed"`
	Version          string `json:"version"`
	CLIInstalled     bool   `json:"cliInstalled"`
	BrowserInstalled bool   `json:"browserInstalled"`
	BrowserVersion   string `json:"browserVersion"`
	InstallDir       string `json:"installDir"`
	Error            string `json:"error"`
}

// LNReaderCLIUpdateResult describes whether newer versions of @lnreader/cli or @lnreader/cli-browser are available.
type LNReaderCLIUpdateResult struct {
	Installed              bool   `json:"installed"`
	CurrentVersion         string `json:"currentVersion"`
	LatestVersion          string `json:"latestVersion"`
	CurrentBrowserVersion  string `json:"currentBrowserVersion"`
	LatestBrowserVersion   string `json:"latestBrowserVersion"`
	CLIUpdateAvailable     bool   `json:"cliUpdateAvailable"`
	BrowserUpdateAvailable bool   `json:"browserUpdateAvailable"`
	UpdateAvailable        bool   `json:"updateAvailable"`
	Error                  string `json:"error"`
}

// OnlinePlugin describes an LNReader source plugin returned by `@lnreader/cli plugins list`.
type OnlinePlugin struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Site    string `json:"site"`
	Lang    string `json:"lang"`
	Version string `json:"version"`
	URL     string `json:"url"`
	IconURL string `json:"iconUrl"`
	Repo    string `json:"repo"`
}

// OnlinePluginFilterOption describes a single selectable option for Picker, Checkbox, or XCheckbox filters.
type OnlinePluginFilterOption struct {
	Label string `json:"label"`
	Value string `json:"value"`
}

// OnlinePluginFilter describes a browse filter declared by a source plugin.
type OnlinePluginFilter struct {
	Key            string                     `json:"key"`
	Label          string                     `json:"label"`
	Type           string                     `json:"type"`
	Options        []OnlinePluginFilterOption `json:"options"`
	DefaultText    string                     `json:"defaultText"`
	DefaultBool    bool                       `json:"defaultBool"`
	DefaultList    []string                   `json:"defaultList"`
	DefaultInclude []string                   `json:"defaultInclude"`
	DefaultExclude []string                   `json:"defaultExclude"`
}

// OnlineFilterInput carries a serialized `-f key=value` filter argument for BrowseOnlinePlugin.
type OnlineFilterInput struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// OnlineNovelSummary describes a novel item returned by popular/latest/search commands.
type OnlineNovelSummary struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Cover    string `json:"cover"`
	PluginID string `json:"pluginId"`
}

// OnlinePluginSearchResult describes search results grouped by source plugin.
type OnlinePluginSearchResult struct {
	Plugin    string               `json:"plugin"`
	Results   []OnlineNovelSummary `json:"results"`
	ErrorCode string               `json:"errorCode"`
	Error     string               `json:"error"`
}

// OnlineBrowseResult describes a page of novels returned by popular/latest browse,
// or a structured CLI error (such as NEEDS_AUTH).
type OnlineBrowseResult struct {
	Items     []OnlineNovelSummary `json:"items"`
	ErrorCode string               `json:"errorCode"`
	Error     string               `json:"error"`
	Hint      string               `json:"hint"`
}

// OnlineAuthResult describes the outcome of launching the interactive browser auth flow.
type OnlineAuthResult struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
	Error   string `json:"error"`
}

// OnlineChapter describes a single chapter entry in a novel's table of contents.
type OnlineChapter struct {
	Name          string  `json:"name"`
	Path          string  `json:"path"`
	ReleaseTime   string  `json:"releaseTime"`
	ChapterNumber float64 `json:"chapterNumber"`
	Page          string  `json:"page"`
}

// OnlineNovelDetail describes full novel metadata and chapters returned by `@lnreader/cli info`.
type OnlineNovelDetail struct {
	Name          string          `json:"name"`
	Path          string          `json:"path"`
	Cover         string          `json:"cover"`
	Genres        string          `json:"genres"`
	Summary       string          `json:"summary"`
	Author        string          `json:"author"`
	Artist        string          `json:"artist"`
	Status        string          `json:"status"`
	Rating        float64         `json:"rating"`
	PluginID      string          `json:"pluginId"`
	PluginName    string          `json:"pluginName"`
	PluginVersion string          `json:"pluginVersion"`
	URL           string          `json:"url"`
	ChapterCount  int             `json:"chapterCount"`
	Chapters      []OnlineChapter `json:"chapters"`
	ErrorCode     string          `json:"errorCode"`
	Error         string          `json:"error"`
	Hint          string          `json:"hint"`
}

// OnlineSourcesService manages runtime dependencies (Node.js >= 22 and @lnreader/cli)
// for online sources.
type OnlineSourcesService struct {
	mu                  sync.Mutex
	kvMu                sync.Mutex
	authMu              sync.Mutex
	novelLocksMu        sync.Mutex
	novelLocks          map[string]*sync.Mutex
	pluginLangsMu       sync.RWMutex
	pluginLangs         map[string]string
	eventMu             sync.RWMutex
	emitEvent           func(name string, data any)
	prefetchMu          sync.Mutex
	prefetchJobs        map[string]*chapterPrefetchJob
	prefetchWG          sync.WaitGroup
	inFlightChapters    map[string]*inFlightChapterFetch
	pluginCooldowns     map[string]time.Time
	pluginPrefetchGates map[string]chan struct{}
	prefetchCooldownDur time.Duration
	lnreaderDir         string
	db                  *sql.DB
	bookshelf           *BookshelfService
	kv                  *KVStore
	configService       *ConfigService
	httpClient          *http.Client
	lookPath            func(file string) (string, error)
	runNodeVersion      func(ctx context.Context, nodePath string) (string, error)
	runNPMInstall       func(ctx context.Context, npmPath string, dir string, pkgs ...string) (string, error)
	runNPMViewVersion   func(ctx context.Context, npmPath string, pkg string) (string, error)
	runCLI              func(ctx context.Context, nodePath string, cliPath string, args ...string) ([]byte, []byte, error)
}

// AttachOnlineSourcesEventEmitter registers a callback used to emit Wails runtime events
// (such as background chapter pre-fetch updates) to the frontend.
func AttachOnlineSourcesEventEmitter(s *OnlineSourcesService, emit func(name string, data any)) {
	if s == nil {
		return
	}
	s.eventMu.Lock()
	s.emitEvent = emit
	s.eventMu.Unlock()
}

func (s *OnlineSourcesService) emitOnlineEvent(name string, data any) {
	s.eventMu.RLock()
	fn := s.emitEvent
	s.eventMu.RUnlock()
	if fn != nil {
		fn(name, data)
	}
}

func getLNReaderDir() (string, error) {
	configDir, err := getConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(configDir, LNReaderCLIDirName), nil
}

// NewOnlineSourcesService initializes OnlineSourcesService using ~/.theia-reader/lnreader.
func NewOnlineSourcesService() (*OnlineSourcesService, error) {
	return NewOnlineSourcesServiceWithDeps(nil, nil, nil)
}

// NewOnlineSourcesServiceWithBookshelf initializes OnlineSourcesService with ~/.theia-reader/lnreader,
// BookshelfService's SQLite DB handle (for pinned_online_plugins), and KVStore (for binary/scalar state).
func NewOnlineSourcesServiceWithBookshelf(bookshelf *BookshelfService, kv *KVStore) (*OnlineSourcesService, error) {
	return NewOnlineSourcesServiceWithDeps(bookshelf, kv, nil)
}

// NewOnlineSourcesServiceWithDeps initializes OnlineSourcesService with ~/.theia-reader/lnreader,
// BookshelfService, KVStore, and ConfigService.
func NewOnlineSourcesServiceWithDeps(bookshelf *BookshelfService, kv *KVStore, config *ConfigService) (*OnlineSourcesService, error) {
	lnreaderDir, err := getLNReaderDir()
	if err != nil {
		return nil, err
	}
	return NewOnlineSourcesServiceWithDirAndBookshelf(lnreaderDir, bookshelf, kv, config)
}

// NewOnlineSourcesServiceWithDir initializes OnlineSourcesService with a custom directory.
func NewOnlineSourcesServiceWithDir(lnreaderDir string) (*OnlineSourcesService, error) {
	return NewOnlineSourcesServiceWithDirAndDeps(lnreaderDir, nil, nil, nil)
}

// NewOnlineSourcesServiceWithDirAndStores initializes OnlineSourcesService with a custom directory,
// SQLite DB handle, and KVStore.
func NewOnlineSourcesServiceWithDirAndStores(lnreaderDir string, db *sql.DB, kv *KVStore) (*OnlineSourcesService, error) {
	return NewOnlineSourcesServiceWithDirAndDeps(lnreaderDir, db, kv, nil)
}

// NewOnlineSourcesServiceWithDirAndBookshelf initializes OnlineSourcesService with a custom directory,
// BookshelfService, KVStore, and ConfigService.
func NewOnlineSourcesServiceWithDirAndBookshelf(lnreaderDir string, bookshelf *BookshelfService, kv *KVStore, config *ConfigService) (*OnlineSourcesService, error) {
	var db *sql.DB
	if bookshelf != nil {
		db = bookshelf.db
	}
	svc, err := NewOnlineSourcesServiceWithDirAndDeps(lnreaderDir, db, kv, config)
	if err != nil {
		return nil, err
	}
	svc.bookshelf = bookshelf
	return svc, nil
}

// NewOnlineSourcesServiceWithDirAndDeps initializes OnlineSourcesService with a custom directory,
// SQLite DB handle, KVStore, and ConfigService.
func NewOnlineSourcesServiceWithDirAndDeps(lnreaderDir string, db *sql.DB, kv *KVStore, config *ConfigService) (*OnlineSourcesService, error) {
	if err := os.MkdirAll(lnreaderDir, 0755); err != nil {
		return nil, fmt.Errorf("failed to create lnreader directory: %w", err)
	}
	if db != nil {
		const schema = `
		CREATE TABLE IF NOT EXISTS pinned_online_plugins (
			plugin_id TEXT PRIMARY KEY,
			pinned_at INTEGER NOT NULL
		);`
		if _, err := db.Exec(schema); err != nil {
			return nil, fmt.Errorf("failed to initialize pinned_online_plugins table: %w", err)
		}
	}
	return &OnlineSourcesService{
		novelLocks:          make(map[string]*sync.Mutex),
		prefetchJobs:        make(map[string]*chapterPrefetchJob),
		inFlightChapters:    make(map[string]*inFlightChapterFetch),
		pluginCooldowns:     make(map[string]time.Time),
		pluginPrefetchGates: make(map[string]chan struct{}),
		prefetchCooldownDur: defaultPrefetchCooldown,
		lnreaderDir:         lnreaderDir,
		db:                  db,
		kv:                  kv,
		configService:       config,
		httpClient:          &http.Client{Timeout: 20 * time.Second},
		lookPath:            exec.LookPath,
		runNodeVersion:      defaultRunNodeVersion,
		runNPMInstall:       defaultRunNPMInstall,
		runNPMViewVersion:   defaultRunNPMViewVersion,
		runCLI:              defaultRunCLI(lnreaderDir),
	}, nil
}

func defaultRunCLI(workingDir string) func(ctx context.Context, nodePath string, cliPath string, args ...string) ([]byte, []byte, error) {
	return func(ctx context.Context, nodePath string, cliPath string, args ...string) ([]byte, []byte, error) {
		cmdArgs := append([]string{cliPath}, args...)
		cmd := exec.CommandContext(ctx, nodePath, cmdArgs...)
		cmd.Dir = workingDir
		configureHiddenCommand(cmd)
		var stdout, stderr bytes.Buffer
		cmd.Stdout = &stdout
		cmd.Stderr = &stderr
		err := cmd.Run()
		return stdout.Bytes(), stderr.Bytes(), err
	}
}

func defaultRunNodeVersion(ctx context.Context, nodePath string) (string, error) {
	cmd := exec.CommandContext(ctx, nodePath, "--version")
	configureHiddenCommand(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return strings.TrimSpace(string(out)), err
	}
	return strings.TrimSpace(string(out)), nil
}

func defaultRunNPMInstall(ctx context.Context, npmPath string, dir string, pkgs ...string) (string, error) {
	args := append([]string{"install", "--no-audit", "--no-fund"}, pkgs...)
	cmd := buildNPMCommand(ctx, npmPath, args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func defaultRunNPMViewVersion(ctx context.Context, npmPath string, pkg string) (string, error) {
	cmd := buildNPMCommand(ctx, npmPath, "view", pkg, "version")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err != nil {
		errOut := strings.TrimSpace(stderr.String())
		if errOut == "" {
			errOut = strings.TrimSpace(stdout.String())
		}
		return errOut, err
	}
	return strings.TrimSpace(stdout.String()), nil
}

// GetLNReaderDir returns the directory where @lnreader/cli is installed.
func (s *OnlineSourcesService) GetLNReaderDir() string {
	return s.lnreaderDir
}

func (s *OnlineSourcesService) findNPMPath(nodePath string) string {
	if npmPath, err := s.lookPath("npm"); err == nil && npmPath != "" {
		return npmPath
	}
	if nodePath == "" {
		return ""
	}
	dir := filepath.Dir(nodePath)
	candidates := []string{"npm"}
	if runtime.GOOS == "windows" {
		candidates = []string{"npm.cmd", "npm.exe", "npm"}
	}
	for _, name := range candidates {
		candidate := filepath.Join(dir, name)
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

func parseNodeMajorVersion(raw string) (string, int, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", 0, errors.New("empty version output")
	}
	clean := strings.TrimPrefix(strings.TrimPrefix(trimmed, "v"), "V")
	parts := strings.Split(clean, ".")
	if len(parts) == 0 || parts[0] == "" {
		return trimmed, 0, fmt.Errorf("unexpected node version format %q", trimmed)
	}
	majorToken := strings.SplitN(parts[0], "-", 2)[0]
	major, err := strconv.Atoi(majorToken)
	if err != nil || major < 0 {
		return trimmed, 0, fmt.Errorf("invalid node major version in %q", trimmed)
	}
	return trimmed, major, nil
}

// CheckNode checks for Node.js >= 22 on the local PATH.
func (s *OnlineSourcesService) CheckNode() NodeCheckResult {
	nodePath, err := s.lookPath("node")
	if err != nil || nodePath == "" {
		errMsg := "node executable not found on PATH"
		if err != nil && !errors.Is(err, exec.ErrNotFound) {
			errMsg = err.Error()
		}
		return NodeCheckResult{
			Found: false,
			Error: errMsg,
		}
	}

	npmPath := s.findNPMPath(nodePath)

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	rawVersion, runErr := s.runNodeVersion(ctx, nodePath)
	if runErr != nil {
		msg := runErr.Error()
		if rawVersion != "" {
			msg = fmt.Sprintf("%s (%s)", runErr.Error(), rawVersion)
		}
		return NodeCheckResult{
			Found:          true,
			ExecutablePath: nodePath,
			NpmPath:        npmPath,
			Error:          fmt.Sprintf("failed to check node version: %s", msg),
		}
	}

	version, major, parseErr := parseNodeMajorVersion(rawVersion)
	if parseErr != nil {
		return NodeCheckResult{
			Found:          true,
			Version:        version,
			ExecutablePath: nodePath,
			NpmPath:        npmPath,
			Error:          parseErr.Error(),
		}
	}

	return NodeCheckResult{
		Found:          true,
		IsSupported:    major >= MinNodeMajorVersion,
		Version:        version,
		MajorVersion:   major,
		ExecutablePath: nodePath,
		NpmPath:        npmPath,
	}
}

func (s *OnlineSourcesService) inspectInstalledPackage(pkgDisplayName string, relParts ...string) (bool, string, string) {
	parts := append([]string{s.lnreaderDir, "node_modules"}, relParts...)
	parts = append(parts, "package.json")
	pkgJSONPath := filepath.Join(parts...)
	raw, err := os.ReadFile(pkgJSONPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, "", ""
		}
		return false, "", fmt.Sprintf("failed to inspect %s: %v", pkgJSONPath, err)
	}

	var pkg struct {
		Version string `json:"version"`
	}
	if unmarshalErr := json.Unmarshal(raw, &pkg); unmarshalErr != nil {
		return false, "", fmt.Sprintf("invalid package.json for %s: %v", pkgDisplayName, unmarshalErr)
	}
	return true, pkg.Version, ""
}

// CheckLNReaderCLI checks whether both @lnreader/cli and @lnreader/cli-browser are installed inside ~/.theia-reader/lnreader.
func (s *OnlineSourcesService) CheckLNReaderCLI() LNReaderCLICheckResult {
	cliInstalled, cliVersion, cliErr := s.inspectInstalledPackage(LNReaderCLIPackageName, "@lnreader", "cli")
	browserInstalled, browserVersion, browserErr := s.inspectInstalledPackage(LNReaderCLIBrowserPackageName, "@lnreader", "cli-browser")

	errMsg := cliErr
	if browserErr != "" {
		if errMsg != "" {
			errMsg += "; " + browserErr
		} else {
			errMsg = browserErr
		}
	}

	return LNReaderCLICheckResult{
		Installed:        cliInstalled && browserInstalled,
		Version:          cliVersion,
		CLIInstalled:     cliInstalled,
		BrowserInstalled: browserInstalled,
		BrowserVersion:   browserVersion,
		InstallDir:       s.lnreaderDir,
		Error:            errMsg,
	}
}

func (s *OnlineSourcesService) ensurePackageJSON() error {
	if err := os.MkdirAll(s.lnreaderDir, 0755); err != nil {
		return fmt.Errorf("failed to create lnreader directory: %w", err)
	}
	pkgPath := filepath.Join(s.lnreaderDir, "package.json")
	if _, err := os.Stat(pkgPath); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("failed to check package.json: %w", err)
	}

	// Keep a local package.json so npm never traverses upward into parent directories.
	const initialPkg = "{\n  \"name\": \"theia-lnreader\",\n  \"private\": true\n}\n"
	if err := os.WriteFile(pkgPath, []byte(initialPkg), 0644); err != nil {
		return fmt.Errorf("failed to initialize package.json: %w", err)
	}
	return nil
}

type semverVersion struct {
	major      int
	minor      int
	patch      int
	prerelease string
}

func parseSemver(raw string) (semverVersion, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return semverVersion{}, "", errors.New("empty version string")
	}
	normalized := strings.TrimPrefix(strings.TrimPrefix(trimmed, "v"), "V")
	core := normalized
	if idx := strings.IndexByte(core, '+'); idx >= 0 {
		core = core[:idx]
	}
	prerelease := ""
	if idx := strings.IndexByte(core, '-'); idx >= 0 {
		prerelease = core[idx+1:]
		core = core[:idx]
	}
	parts := strings.Split(core, ".")
	if len(parts) != 3 {
		return semverVersion{}, normalized, fmt.Errorf("unexpected semver format %q", trimmed)
	}
	major, err := strconv.Atoi(parts[0])
	if err != nil || major < 0 {
		return semverVersion{}, normalized, fmt.Errorf("invalid major version in %q", trimmed)
	}
	minor, err := strconv.Atoi(parts[1])
	if err != nil || minor < 0 {
		return semverVersion{}, normalized, fmt.Errorf("invalid minor version in %q", trimmed)
	}
	patch, err := strconv.Atoi(parts[2])
	if err != nil || patch < 0 {
		return semverVersion{}, normalized, fmt.Errorf("invalid patch version in %q", trimmed)
	}
	return semverVersion{
		major:      major,
		minor:      minor,
		patch:      patch,
		prerelease: prerelease,
	}, normalized, nil
}

func comparePrerelease(a, b string) int {
	if a == b {
		return 0
	}
	if a == "" {
		return 1
	}
	if b == "" {
		return -1
	}
	aParts := strings.Split(a, ".")
	bParts := strings.Split(b, ".")
	n := len(aParts)
	if len(bParts) < n {
		n = len(bParts)
	}
	for i := 0; i < n; i++ {
		if aParts[i] == bParts[i] {
			continue
		}
		aNum, aErr := strconv.Atoi(aParts[i])
		bNum, bErr := strconv.Atoi(bParts[i])
		switch {
		case aErr == nil && bErr == nil:
			if aNum < bNum {
				return -1
			}
			return 1
		case aErr == nil && bErr != nil:
			return -1
		case aErr != nil && bErr == nil:
			return 1
		default:
			if aParts[i] < bParts[i] {
				return -1
			}
			return 1
		}
	}
	if len(aParts) < len(bParts) {
		return -1
	}
	return 1
}

func compareSemver(a, b semverVersion) int {
	if a.major != b.major {
		if a.major < b.major {
			return -1
		}
		return 1
	}
	if a.minor != b.minor {
		if a.minor < b.minor {
			return -1
		}
		return 1
	}
	if a.patch != b.patch {
		if a.patch < b.patch {
			return -1
		}
		return 1
	}
	return comparePrerelease(a.prerelease, b.prerelease)
}

func (s *OnlineSourcesService) requireSupportedNode() (NodeCheckResult, error) {
	nodeRes := s.CheckNode()
	if !nodeRes.Found {
		return nodeRes, errors.New("Node.js >= 22 was not found on PATH")
	}
	if !nodeRes.IsSupported {
		return nodeRes, fmt.Errorf("Node.js >= %d is required (found %s)", MinNodeMajorVersion, nodeRes.Version)
	}
	if nodeRes.NpmPath == "" {
		return nodeRes, errors.New("npm executable was not found on PATH")
	}
	return nodeRes, nil
}

func (s *OnlineSourcesService) checkPackageUpdate(ctx context.Context, npmPath, pkgName, currentVersion string) (string, bool, error) {
	rawLatest, viewErr := s.runNPMViewVersion(ctx, npmPath, pkgName)
	if viewErr != nil {
		msg := viewErr.Error()
		if rawLatest != "" {
			msg = fmt.Sprintf("%s (%s)", viewErr.Error(), rawLatest)
		}
		return "", false, fmt.Errorf("failed to check latest %s version: %s", pkgName, msg)
	}

	latestSemver, latestVersion, parseLatestErr := parseSemver(rawLatest)
	if parseLatestErr != nil {
		return "", false, parseLatestErr
	}

	currentSemver, _, parseCurrErr := parseSemver(currentVersion)
	if parseCurrErr != nil {
		return latestVersion, false, parseCurrErr
	}

	return latestVersion, compareSemver(latestSemver, currentSemver) > 0, nil
}

// CheckLNReaderCLIUpdate checks npm for newer versions of @lnreader/cli and @lnreader/cli-browser.
func (s *OnlineSourcesService) CheckLNReaderCLIUpdate() LNReaderCLIUpdateResult {
	installed := s.CheckLNReaderCLI()
	if !installed.Installed {
		return LNReaderCLIUpdateResult{
			Installed:             false,
			CurrentVersion:        installed.Version,
			CurrentBrowserVersion: installed.BrowserVersion,
			Error:                 installed.Error,
		}
	}

	nodeRes, nodeErr := s.requireSupportedNode()
	if nodeErr != nil {
		return LNReaderCLIUpdateResult{
			Installed:             true,
			CurrentVersion:        installed.Version,
			CurrentBrowserVersion: installed.BrowserVersion,
			Error:                 nodeErr.Error(),
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	latestCLI, cliUpdate, cliErr := s.checkPackageUpdate(ctx, nodeRes.NpmPath, LNReaderCLIPackageName, installed.Version)
	if cliErr != nil {
		return LNReaderCLIUpdateResult{
			Installed:             true,
			CurrentVersion:        installed.Version,
			LatestVersion:         latestCLI,
			CurrentBrowserVersion: installed.BrowserVersion,
			Error:                 cliErr.Error(),
		}
	}

	latestBrowser, browserUpdate, browserErr := s.checkPackageUpdate(ctx, nodeRes.NpmPath, LNReaderCLIBrowserPackageName, installed.BrowserVersion)
	if browserErr != nil {
		return LNReaderCLIUpdateResult{
			Installed:             true,
			CurrentVersion:        installed.Version,
			LatestVersion:         latestCLI,
			CurrentBrowserVersion: installed.BrowserVersion,
			LatestBrowserVersion:  latestBrowser,
			CLIUpdateAvailable:    cliUpdate,
			Error:                 browserErr.Error(),
		}
	}

	return LNReaderCLIUpdateResult{
		Installed:              true,
		CurrentVersion:         installed.Version,
		LatestVersion:          latestCLI,
		CurrentBrowserVersion:  installed.BrowserVersion,
		LatestBrowserVersion:   latestBrowser,
		CLIUpdateAvailable:     cliUpdate,
		BrowserUpdateAvailable: browserUpdate,
		UpdateAvailable:        cliUpdate || browserUpdate,
	}
}

func (s *OnlineSourcesService) installLNReaderPackages(pkgSpecs ...string) (LNReaderCLICheckResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	nodeRes, nodeErr := s.requireSupportedNode()
	if nodeErr != nil {
		return LNReaderCLICheckResult{InstallDir: s.lnreaderDir}, nodeErr
	}

	if err := s.ensurePackageJSON(); err != nil {
		return LNReaderCLICheckResult{InstallDir: s.lnreaderDir}, err
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	joined := strings.Join(pkgSpecs, " ")
	out, installErr := s.runNPMInstall(ctx, nodeRes.NpmPath, s.lnreaderDir, pkgSpecs...)
	if installErr != nil {
		res := s.CheckLNReaderCLI()
		if out != "" {
			return res, fmt.Errorf("failed to install %s: %v (%s)", joined, installErr, out)
		}
		return res, fmt.Errorf("failed to install %s: %w", joined, installErr)
	}

	res := s.CheckLNReaderCLI()
	if !res.Installed {
		return res, fmt.Errorf("npm install finished but %s and %s were not both found in %s", LNReaderCLIPackageName, LNReaderCLIBrowserPackageName, s.lnreaderDir)
	}
	return res, nil
}

// InstallLNReaderCLI installs @lnreader/cli and @lnreader/cli-browser into ~/.theia-reader/lnreader using npm.
func (s *OnlineSourcesService) InstallLNReaderCLI() (LNReaderCLICheckResult, error) {
	return s.installLNReaderPackages(LNReaderCLIPackageName, LNReaderCLIBrowserPackageName)
}

// UpdateLNReaderCLI updates both @lnreader/cli and @lnreader/cli-browser in ~/.theia-reader/lnreader to latest.
func (s *OnlineSourcesService) UpdateLNReaderCLI() (LNReaderCLICheckResult, error) {
	return s.installLNReaderPackages(LNReaderCLIPackageName+"@latest", LNReaderCLIBrowserPackageName+"@latest")
}

func (s *OnlineSourcesService) resolveCLIScriptPath() (string, error) {
	pkgDir := filepath.Join(s.lnreaderDir, "node_modules", "@lnreader", "cli")
	pkgJSONPath := filepath.Join(pkgDir, "package.json")
	raw, err := os.ReadFile(pkgJSONPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("%s is not installed in %s", LNReaderCLIPackageName, s.lnreaderDir)
		}
		return "", fmt.Errorf("failed to read %s: %w", pkgJSONPath, err)
	}

	var pkg struct {
		Bin json.RawMessage `json:"bin"`
	}
	if err := json.Unmarshal(raw, &pkg); err != nil {
		return "", fmt.Errorf("failed to parse %s: %w", pkgJSONPath, err)
	}

	binRel := ""
	var singleBin string
	if err := json.Unmarshal(pkg.Bin, &singleBin); err == nil && singleBin != "" {
		binRel = singleBin
	} else {
		var binMap map[string]string
		if err := json.Unmarshal(pkg.Bin, &binMap); err == nil {
			if p, ok := binMap["lnreader"]; ok && p != "" {
				binRel = p
			} else {
				for _, p := range binMap {
					if p != "" {
						binRel = p
						break
					}
				}
			}
		}
	}
	if binRel == "" {
		binRel = filepath.Join("dist", "index.js")
	}

	resolved := filepath.Clean(filepath.Join(pkgDir, filepath.FromSlash(binRel)))
	rel, relErr := filepath.Rel(pkgDir, resolved)
	if relErr != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("invalid CLI binary path %q", binRel)
	}
	if _, statErr := os.Stat(resolved); statErr != nil {
		return "", fmt.Errorf("CLI binary not found at %s: %w", resolved, statErr)
	}
	return resolved, nil
}

type cliErrorPayload struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Hint    string `json:"hint"`
	} `json:"error"`
}

type cliError struct {
	Code    string
	Message string
	Hint    string
}

func (e *cliError) Error() string {
	if e.Hint != "" {
		return fmt.Sprintf("%s (%s)", e.Message, e.Hint)
	}
	return e.Message
}

func formatCLIError(stdout, stderr []byte, runErr error) error {
	for _, candidate := range [][]byte{stdout, stderr} {
		trimmed := bytes.TrimSpace(candidate)
		if len(trimmed) == 0 {
			continue
		}
		var payload cliErrorPayload
		if err := json.Unmarshal(trimmed, &payload); err == nil && payload.Error.Message != "" {
			return &cliError{
				Code:    payload.Error.Code,
				Message: payload.Error.Message,
				Hint:    payload.Error.Hint,
			}
		}
	}
	errMsg := strings.TrimSpace(string(stderr))
	if errMsg == "" {
		errMsg = strings.TrimSpace(string(stdout))
	}
	if errMsg != "" {
		return fmt.Errorf("%s: %w", errMsg, runErr)
	}
	return runErr
}

func extractCLIError(err error) (*cliError, bool) {
	var ce *cliError
	if errors.As(err, &ce) {
		return ce, true
	}
	return nil, false
}

func looksLikeNeedsAuth(msg string) bool {
	lower := strings.ToLower(msg)
	return strings.Contains(lower, "lnreader auth") ||
		strings.Contains(lower, "browser check") ||
		strings.Contains(lower, "cloudflare")
}

var authPluginHintRegex = regexp.MustCompile(`(?i)lnreader\s+auth\s+([A-Za-z0-9_.-]+)`)

func extractPluginIDFromAuthHint(hint, msg string) string {
	for _, s := range []string{hint, msg} {
		if m := authPluginHintRegex.FindStringSubmatch(s); len(m) >= 2 {
			return strings.TrimSpace(m[1])
		}
	}
	return ""
}

func validateHTTPURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("URL is required")
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", fmt.Errorf("invalid URL %q: must start with http:// or https://", trimmed)
	}
	return trimmed, nil
}

func (s *OnlineSourcesService) execLNReaderCLIRawContext(parent context.Context, timeout time.Duration, subArgs ...string) ([]byte, []byte, error) {
	if parent == nil {
		parent = context.Background()
	}
	if err := parent.Err(); err != nil {
		return nil, nil, err
	}
	nodeRes, nodeErr := s.requireSupportedNode()
	if nodeErr != nil {
		return nil, nil, nodeErr
	}
	cliPath, cliErr := s.resolveCLIScriptPath()
	if cliErr != nil {
		return nil, nil, cliErr
	}

	fullArgs := make([]string, 0, 4+len(subArgs))
	fullArgs = append(fullArgs, "--home", s.lnreaderDir, "--quiet", "--no-input")
	fullArgs = append(fullArgs, subArgs...)

	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()

	subCmd := ""
	if len(subArgs) > 0 {
		subCmd = subArgs[0]
		if len(subArgs) > 1 && !strings.HasPrefix(subArgs[1], "-") {
			subCmd += " " + subArgs[1]
		}
	}
	started := time.Now()
	stdout, stderr, err := s.runCLI(ctx, nodeRes.ExecutablePath, cliPath, fullArgs...)
	elapsed := time.Since(started).Round(time.Millisecond)
	if err != nil {
		if parent.Err() != nil {
			slog.Default().With("component", "online").Debug("lnreader cli cancelled",
				"cmd", subCmd,
				"duration", elapsed.String(),
			)
		} else {
			slog.Default().With("component", "online").Warn("lnreader cli failed",
				"cmd", subCmd,
				"duration", elapsed.String(),
				"err", err,
			)
		}
	} else {
		slog.Default().With("component", "online").Debug("lnreader cli ok",
			"cmd", subCmd,
			"duration", elapsed.String(),
		)
	}
	return stdout, stderr, err
}

func (s *OnlineSourcesService) execLNReaderCLIRaw(timeout time.Duration, subArgs ...string) ([]byte, []byte, error) {
	return s.execLNReaderCLIRawContext(context.Background(), timeout, subArgs...)
}

func (s *OnlineSourcesService) execLNReaderCLIContext(parent context.Context, timeout time.Duration, subArgs ...string) ([]byte, error) {
	stdout, stderr, err := s.execLNReaderCLIRawContext(parent, timeout, subArgs...)
	if err != nil {
		if parent != nil && parent.Err() != nil {
			return nil, parent.Err()
		}
		return nil, formatCLIError(stdout, stderr, err)
	}
	return bytes.TrimSpace(stdout), nil
}

func (s *OnlineSourcesService) execLNReaderCLI(timeout time.Duration, subArgs ...string) ([]byte, error) {
	return s.execLNReaderCLIContext(context.Background(), timeout, subArgs...)
}

// ListOnlinePluginRepos lists configured LNReader plugin repository URLs.
func (s *OnlineSourcesService) ListOnlinePluginRepos() ([]string, error) {
	out, err := s.execLNReaderCLI(15*time.Second, "plugins", "repo", "list", "--json")
	if err != nil {
		return nil, err
	}
	var repos []string
	if err := json.Unmarshal(out, &repos); err != nil {
		return nil, fmt.Errorf("failed to parse plugin repos output: %w", err)
	}
	if repos == nil {
		repos = []string{}
	}
	return repos, nil
}

// AddOnlinePluginRepo adds a custom plugins.min.json repository URL and returns the updated list.
func (s *OnlineSourcesService) AddOnlinePluginRepo(repoURL string) ([]string, error) {
	cleanURL, err := validateHTTPURL(repoURL)
	if err != nil {
		return nil, err
	}
	if _, err := s.execLNReaderCLI(15*time.Second, "plugins", "repo", "add", cleanURL); err != nil {
		return nil, err
	}
	return s.ListOnlinePluginRepos()
}

// RemoveOnlinePluginRepo removes a configured repository URL and returns the updated list.
func (s *OnlineSourcesService) RemoveOnlinePluginRepo(repoURL string) ([]string, error) {
	cleanURL := strings.TrimSpace(repoURL)
	if cleanURL == "" {
		return nil, errors.New("repository URL is required")
	}
	if _, err := s.execLNReaderCLI(15*time.Second, "plugins", "repo", "remove", cleanURL); err != nil {
		return nil, err
	}
	return s.ListOnlinePluginRepos()
}

// ListOnlinePlugins lists available LNReader plugins via `@lnreader/cli plugins list --json`.
func (s *OnlineSourcesService) ListOnlinePlugins(refresh bool) ([]OnlinePlugin, error) {
	args := []string{"plugins", "list", "--json"}
	if refresh {
		args = append([]string{"--refresh"}, args...)
	}
	out, err := s.execLNReaderCLI(30*time.Second, args...)
	if err != nil {
		return nil, err
	}
	var plugins []OnlinePlugin
	if err := json.Unmarshal(out, &plugins); err != nil {
		return nil, fmt.Errorf("failed to parse plugins output: %w", err)
	}
	if plugins == nil {
		plugins = []OnlinePlugin{}
	}
	s.cachePluginLanguages(plugins)
	return plugins, nil
}

const onlinePluginLangKVPrefix = "online_plugin_lang:"

func (s *OnlineSourcesService) cachePluginLanguages(plugins []OnlinePlugin) {
	if len(plugins) == 0 {
		return
	}
	s.pluginLangsMu.Lock()
	if s.pluginLangs == nil {
		s.pluginLangs = make(map[string]string, len(plugins))
	}
	for _, p := range plugins {
		id := strings.TrimSpace(p.ID)
		lang := strings.TrimSpace(p.Lang)
		if id == "" || lang == "" {
			continue
		}
		s.pluginLangs[id] = lang
		if s.kv != nil {
			_ = s.kv.Set([]byte(onlinePluginLangKVPrefix+id), []byte(lang))
		}
	}
	s.pluginLangsMu.Unlock()
}

func (s *OnlineSourcesService) getCachedPluginLanguage(pluginID string) string {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return ""
	}
	s.pluginLangsMu.RLock()
	if s.pluginLangs != nil {
		if lang, ok := s.pluginLangs[id]; ok && lang != "" {
			s.pluginLangsMu.RUnlock()
			return lang
		}
	}
	s.pluginLangsMu.RUnlock()

	if s.kv != nil {
		if raw, ok, err := s.kv.Get([]byte(onlinePluginLangKVPrefix + id)); err == nil && ok {
			lang := strings.TrimSpace(string(raw))
			if lang != "" {
				s.pluginLangsMu.Lock()
				if s.pluginLangs == nil {
					s.pluginLangs = make(map[string]string)
				}
				s.pluginLangs[id] = lang
				s.pluginLangsMu.Unlock()
				return lang
			}
		}
	}
	return ""
}

// GetOnlinePluginLanguage returns the declared language (e.g. "English", "Spanish") for an LNReader plugin,
// using cached metadata first and falling back to `@lnreader/cli plugins list` if not yet cached.
func (s *OnlineSourcesService) GetOnlinePluginLanguage(pluginID string) (string, error) {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return "", nil
	}
	if lang := s.getCachedPluginLanguage(id); lang != "" {
		return lang, nil
	}
	plugins, err := s.ListOnlinePlugins(false)
	if err != nil {
		return "", err
	}
	for _, p := range plugins {
		if strings.TrimSpace(p.ID) == id {
			return strings.TrimSpace(p.Lang), nil
		}
	}
	return "", nil
}

func parseOnlinePluginFiltersJSON(out []byte) ([]OnlinePluginFilter, error) {
	trimmed := bytes.TrimSpace(out)
	if len(trimmed) == 0 {
		return []OnlinePluginFilter{}, nil
	}

	dec := json.NewDecoder(bytes.NewReader(trimmed))
	tok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("failed to parse plugin filters: %w", err)
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return nil, errors.New("unexpected plugin filters JSON: expected object")
	}

	filters := []OnlinePluginFilter{}
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("failed reading filter key: %w", err)
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, errors.New("unexpected non-string filter key")
		}

		var raw struct {
			Label   string                     `json:"label"`
			Type    string                     `json:"type"`
			Value   json.RawMessage            `json:"value"`
			Options []OnlinePluginFilterOption `json:"options"`
		}
		if err := dec.Decode(&raw); err != nil {
			return nil, fmt.Errorf("failed to decode filter %q: %w", key, err)
		}

		f := OnlinePluginFilter{
			Key:            key,
			Label:          raw.Label,
			Type:           raw.Type,
			Options:        raw.Options,
			DefaultList:    []string{},
			DefaultInclude: []string{},
			DefaultExclude: []string{},
		}
		if f.Label == "" {
			f.Label = key
		}
		if f.Options == nil {
			f.Options = []OnlinePluginFilterOption{}
		}

		valRaw := bytes.TrimSpace(raw.Value)
		if len(valRaw) > 0 && !bytes.Equal(valRaw, []byte("null")) {
			switch raw.Type {
			case "Text", "Picker":
				var strVal string
				if err := json.Unmarshal(valRaw, &strVal); err == nil {
					f.DefaultText = strVal
				}
			case "Switch":
				var boolVal bool
				if err := json.Unmarshal(valRaw, &boolVal); err == nil {
					f.DefaultBool = boolVal
				}
			case "Checkbox":
				var listVal []string
				if err := json.Unmarshal(valRaw, &listVal); err == nil && listVal != nil {
					f.DefaultList = listVal
				}
			case "XCheckbox":
				var xVal struct {
					Include []string `json:"include"`
					Exclude []string `json:"exclude"`
				}
				if err := json.Unmarshal(valRaw, &xVal); err == nil {
					if xVal.Include != nil {
						f.DefaultInclude = xVal.Include
					}
					if xVal.Exclude != nil {
						f.DefaultExclude = xVal.Exclude
					}
				}
			}
		}

		filters = append(filters, f)
	}

	return filters, nil
}

// GetOnlinePluginFilters returns the browse filter schema declared by a source plugin.
func (s *OnlineSourcesService) GetOnlinePluginFilters(pluginID string) ([]OnlinePluginFilter, error) {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return nil, errors.New("pluginID is required")
	}
	out, err := s.execLNReaderCLI(30*time.Second, "popular", "-p", id, "--filters", "--json")
	if err != nil {
		return nil, err
	}
	return parseOnlinePluginFiltersJSON(out)
}

// BrowseOnlinePlugin fetches popular or latest novels for a plugin, applying optional plugin filters in popular mode.
func (s *OnlineSourcesService) BrowseOnlinePlugin(pluginID string, latest bool, page int, filters []OnlineFilterInput) (OnlineBrowseResult, error) {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return OnlineBrowseResult{}, errors.New("pluginID is required")
	}
	if page < 1 {
		page = 1
	}

	args := []string{"popular", "-p", id, "--page", strconv.Itoa(page), "--json"}
	if latest {
		args = append(args, "--latest")
	} else {
		for _, f := range filters {
			k := strings.TrimSpace(f.Key)
			if k == "" {
				continue
			}
			args = append(args, "-f", k+"="+f.Value)
		}
	}
	out, err := s.execLNReaderCLI(30*time.Second, args...)
	if err != nil {
		if ce, ok := extractCLIError(err); ok {
			return OnlineBrowseResult{
				Items:     []OnlineNovelSummary{},
				ErrorCode: ce.Code,
				Error:     ce.Message,
				Hint:      ce.Hint,
			}, nil
		}
		return OnlineBrowseResult{}, err
	}
	var items []OnlineNovelSummary
	if err := json.Unmarshal(out, &items); err != nil {
		return OnlineBrowseResult{}, fmt.Errorf("failed to parse browse output: %w", err)
	}
	if items == nil {
		items = []OnlineNovelSummary{}
	}
	for i := range items {
		items[i].PluginID = id
	}
	return OnlineBrowseResult{Items: items}, nil
}

// SearchOnlinePlugins searches novels within a single source plugin.
func (s *OnlineSourcesService) SearchOnlinePlugins(query string, pluginID string, page int, limit int) ([]OnlinePluginSearchResult, error) {
	q := strings.TrimSpace(query)
	if q == "" {
		return nil, errors.New("search query is required")
	}
	trimmedPlugin := strings.TrimSpace(pluginID)
	if trimmedPlugin == "" {
		return nil, errors.New("pluginID is required")
	}
	if page < 1 {
		page = 1
	}
	if limit <= 0 {
		limit = 12
	}

	args := []string{"search", q, "-p", trimmedPlugin, "--page", strconv.Itoa(page), "--limit", strconv.Itoa(limit), "--json"}

	out, err := s.execLNReaderCLI(30*time.Second, args...)
	if err != nil {
		if ce, ok := extractCLIError(err); ok {
			return []OnlinePluginSearchResult{
				{
					Plugin:    trimmedPlugin,
					Results:   []OnlineNovelSummary{},
					ErrorCode: ce.Code,
					Error:     ce.Error(),
				},
			}, nil
		}
		return nil, err
	}
	var groups []OnlinePluginSearchResult
	if err := json.Unmarshal(out, &groups); err != nil {
		return nil, fmt.Errorf("failed to parse search output: %w", err)
	}
	if groups == nil {
		groups = []OnlinePluginSearchResult{}
	}
	for i := range groups {
		if groups[i].Results == nil {
			groups[i].Results = []OnlineNovelSummary{}
		}
		if groups[i].Error != "" && groups[i].ErrorCode == "" && looksLikeNeedsAuth(groups[i].Error) {
			groups[i].ErrorCode = "NEEDS_AUTH"
		}
		for j := range groups[i].Results {
			groups[i].Results[j].PluginID = groups[i].Plugin
		}
	}
	return groups, nil
}

func parseOnlineNovelDetailJSON(out []byte, fallbackPluginID string) (OnlineNovelDetail, error) {
	var raw struct {
		Name    string  `json:"name"`
		Path    string  `json:"path"`
		Cover   string  `json:"cover"`
		Genres  string  `json:"genres"`
		Summary string  `json:"summary"`
		Author  string  `json:"author"`
		Artist  string  `json:"artist"`
		Status  string  `json:"status"`
		Rating  float64 `json:"rating"`
		Plugin  struct {
			ID      string `json:"id"`
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"plugin"`
		URL          string `json:"url"`
		ChapterCount int    `json:"chapterCount"`
		Chapters     []struct {
			Name          string  `json:"name"`
			Path          string  `json:"path"`
			ReleaseTime   *string `json:"releaseTime"`
			ChapterNumber float64 `json:"chapterNumber"`
			Page          string  `json:"page"`
		} `json:"chapters"`
	}
	if err := json.Unmarshal(out, &raw); err != nil {
		return OnlineNovelDetail{}, fmt.Errorf("failed to parse novel info output: %w", err)
	}

	chapters := make([]OnlineChapter, 0, len(raw.Chapters))
	for _, ch := range raw.Chapters {
		rel := ""
		if ch.ReleaseTime != nil {
			rel = *ch.ReleaseTime
		}
		chapters = append(chapters, OnlineChapter{
			Name:          ch.Name,
			Path:          ch.Path,
			ReleaseTime:   rel,
			ChapterNumber: ch.ChapterNumber,
			Page:          ch.Page,
		})
	}

	pluginOutID := raw.Plugin.ID
	if pluginOutID == "" {
		pluginOutID = fallbackPluginID
	}

	return OnlineNovelDetail{
		Name:          raw.Name,
		Path:          raw.Path,
		Cover:         raw.Cover,
		Genres:        raw.Genres,
		Summary:       raw.Summary,
		Author:        raw.Author,
		Artist:        raw.Artist,
		Status:        raw.Status,
		Rating:        raw.Rating,
		PluginID:      pluginOutID,
		PluginName:    raw.Plugin.Name,
		PluginVersion: raw.Plugin.Version,
		URL:           raw.URL,
		ChapterCount:  raw.ChapterCount,
		Chapters:      chapters,
	}, nil
}

// GetOnlineNovelDetail fetches full novel metadata and chapters for a novel in a plugin.
func (s *OnlineSourcesService) GetOnlineNovelDetail(pluginID string, novelPath string, includeChapters bool) (OnlineNovelDetail, error) {
	id := strings.TrimSpace(pluginID)
	p := strings.TrimSpace(novelPath)
	if id == "" || p == "" {
		return OnlineNovelDetail{}, errors.New("pluginID and novelPath are required")
	}

	args := []string{"info", "-p", id, p, "--json"}
	if includeChapters {
		args = append(args, "--chapters")
	}
	out, err := s.execLNReaderCLI(30*time.Second, args...)
	if err != nil {
		if ce, ok := extractCLIError(err); ok {
			return OnlineNovelDetail{
				Path:      p,
				PluginID:  id,
				Chapters:  []OnlineChapter{},
				ErrorCode: ce.Code,
				Error:     ce.Message,
				Hint:      ce.Hint,
			}, nil
		}
		return OnlineNovelDetail{}, err
	}

	return parseOnlineNovelDetailJSON(out, id)
}

// ResolveOnlineNovelURL resolves a full web novel URL against configured plugins and returns novel details.
func (s *OnlineSourcesService) ResolveOnlineNovelURL(rawURL string, includeChapters bool) (OnlineNovelDetail, error) {
	cleanURL, err := validateHTTPURL(rawURL)
	if err != nil {
		return OnlineNovelDetail{}, err
	}

	args := []string{"info", cleanURL, "--json"}
	if includeChapters {
		args = append(args, "--chapters")
	}
	out, err := s.execLNReaderCLI(30*time.Second, args...)
	if err != nil {
		if ce, ok := extractCLIError(err); ok {
			return OnlineNovelDetail{
				PluginID:  extractPluginIDFromAuthHint(ce.Hint, ce.Message),
				URL:       cleanURL,
				Chapters:  []OnlineChapter{},
				ErrorCode: ce.Code,
				Error:     ce.Message,
				Hint:      ce.Hint,
			}, nil
		}
		return OnlineNovelDetail{}, err
	}

	return parseOnlineNovelDetailJSON(out, "")
}

var kvKeySelectedPlugin = []byte("online:selected_plugin")

func (s *OnlineSourcesService) queryPinnedPlugins() ([]string, error) {
	if s.db == nil {
		return []string{}, nil
	}
	rows, err := s.db.Query("SELECT plugin_id FROM pinned_online_plugins ORDER BY pinned_at DESC, plugin_id ASC")
	if err != nil {
		return nil, fmt.Errorf("failed to query pinned plugins: %w", err)
	}
	defer rows.Close()

	ids := []string{}
	for rows.Next() {
		var id string
		if scanErr := rows.Scan(&id); scanErr != nil {
			return nil, fmt.Errorf("failed to scan pinned plugin: %w", scanErr)
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("failed iterating pinned plugins: %w", err)
	}
	return ids, nil
}

// GetPinnedPlugins returns the list of pinned online source plugin IDs from SQLite.
func (s *OnlineSourcesService) GetPinnedPlugins() ([]string, error) {
	return s.queryPinnedPlugins()
}

// SetPluginPinned pins or unpins a source plugin ID in the pinned_online_plugins SQLite table.
func (s *OnlineSourcesService) SetPluginPinned(pluginID string, pinned bool) ([]string, error) {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return nil, errors.New("pluginID is required")
	}
	if s.db == nil {
		return nil, errors.New("sqlite db is not configured")
	}

	if pinned {
		_, err := s.db.Exec(`
			INSERT INTO pinned_online_plugins (plugin_id, pinned_at)
			VALUES (?, MAX(?, (SELECT COALESCE(MAX(pinned_at), 0) + 1 FROM pinned_online_plugins)))
			ON CONFLICT(plugin_id) DO UPDATE SET pinned_at = excluded.pinned_at
		`, id, time.Now().UnixNano())
		if err != nil {
			return nil, fmt.Errorf("failed to pin plugin %q: %w", id, err)
		}
	} else {
		if _, err := s.db.Exec("DELETE FROM pinned_online_plugins WHERE plugin_id = ?", id); err != nil {
			return nil, fmt.Errorf("failed to unpin plugin %q: %w", id, err)
		}
	}
	return s.queryPinnedPlugins()
}

// GetSelectedPlugin returns the last selected online source plugin ID from SQLite KV storage.
func (s *OnlineSourcesService) GetSelectedPlugin() (string, error) {
	if s.kv == nil {
		return "", nil
	}
	s.kvMu.Lock()
	defer s.kvMu.Unlock()

	raw, found, err := s.kv.Get(kvKeySelectedPlugin)
	if err != nil || !found {
		return "", err
	}
	return string(raw), nil
}

// SetSelectedPlugin persists the selected online source plugin ID in SQLite KV storage.
func (s *OnlineSourcesService) SetSelectedPlugin(pluginID string) error {
	if s.kv == nil {
		return errors.New("kv store is not configured")
	}
	id := strings.TrimSpace(pluginID)

	s.kvMu.Lock()
	defer s.kvMu.Unlock()

	if id == "" {
		return s.kv.Delete(kvKeySelectedPlugin)
	}
	return s.kv.Set(kvKeySelectedPlugin, []byte(id))
}

func (s *OnlineSourcesService) authBrowserArgsForOS(goos string) []string {
	browserPath := ""
	if s.configService != nil {
		browserPath = strings.TrimSpace(s.configService.GetConfigData().BrowserExecutablePath)
	}
	if browserPath != "" {
		return []string{"--browser-path", browserPath}
	}
	if goos == "windows" {
		return []string{"--browser", "msedge"}
	}
	return []string{}
}

// GetAuthBrowserArgs returns the CLI flags passed to `lnreader auth` for browser selection,
// defaulting to `--browser msedge` on Windows when browserExecutablePath is empty.
func (s *OnlineSourcesService) GetAuthBrowserArgs() []string {
	return s.authBrowserArgsForOS(runtime.GOOS)
}

// AuthenticateOnlinePlugin launches `lnreader auth <pluginID>` so the user can complete
// verification or sign in directly inside a visible browser window and persist cookies.
func (s *OnlineSourcesService) AuthenticateOnlinePlugin(pluginID string) OnlineAuthResult {
	id := strings.TrimSpace(pluginID)
	if id == "" {
		return OnlineAuthResult{Success: false, Error: "pluginID is required"}
	}

	slog.Default().With("component", "online").Info("starting browser authentication for plugin", "pluginId", id)

	if !s.authMu.TryLock() {
		return OnlineAuthResult{Success: false, Error: "another browser verification window is already open"}
	}
	defer s.authMu.Unlock()

	nodeRes, nodeErr := s.requireSupportedNode()
	if nodeErr != nil {
		return OnlineAuthResult{Success: false, Error: nodeErr.Error()}
	}
	cliStatus := s.CheckLNReaderCLI()
	if !cliStatus.Installed {
		return OnlineAuthResult{
			Success: false,
			Error:   "Both @lnreader/cli and @lnreader/cli-browser must be installed in Online Sources settings",
		}
	}
	cliPath, cliErr := s.resolveCLIScriptPath()
	if cliErr != nil {
		return OnlineAuthResult{Success: false, Error: cliErr.Error()}
	}

	args := []string{"--home", s.lnreaderDir, "--no-input", "auth", id}
	args = append(args, s.GetAuthBrowserArgs()...)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute+15*time.Second)
	defer cancel()

	stdout, stderr, err := s.runCLI(ctx, nodeRes.ExecutablePath, cliPath, args...)
	if err != nil {
		return OnlineAuthResult{
			Success: false,
			Error:   formatCLIError(stdout, stderr, err).Error(),
		}
	}

	msg := strings.TrimSpace(string(stdout))
	if msg == "" {
		msg = strings.TrimSpace(string(stderr))
	}
	if msg == "" {
		msg = fmt.Sprintf("Saved browser verification cookies for %s", id)
	}
	s.clearPluginPrefetchCooldown(id)
	return OnlineAuthResult{
		Success: true,
		Message: msg,
	}
}
