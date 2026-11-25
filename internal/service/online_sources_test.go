package service

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestCheckNode(t *testing.T) {
	cases := []struct {
		name          string
		lookPath      func(string) (string, error)
		runVersion    func(context.Context, string) (string, error)
		wantFound     bool
		wantSupported bool
		wantMajor     int
		wantVersion   string
		wantErrSubstr string
	}{
		{
			name: "node 22 supported",
			lookPath: func(file string) (string, error) {
				if file == "node" {
					return "/usr/local/bin/node", nil
				}
				return "/usr/local/bin/npm", nil
			},
			runVersion: func(context.Context, string) (string, error) {
				return "v22.14.0", nil
			},
			wantFound:     true,
			wantSupported: true,
			wantMajor:     22,
			wantVersion:   "v22.14.0",
		},
		{
			name: "node 24 supported (>= 22)",
			lookPath: func(file string) (string, error) {
				return "/opt/node/bin/" + file, nil
			},
			runVersion: func(context.Context, string) (string, error) {
				return "v24.1.0", nil
			},
			wantFound:     true,
			wantSupported: true,
			wantMajor:     24,
			wantVersion:   "v24.1.0",
		},
		{
			name: "node 20 unsupported",
			lookPath: func(file string) (string, error) {
				return "/usr/bin/" + file, nil
			},
			runVersion: func(context.Context, string) (string, error) {
				return "v20.18.1", nil
			},
			wantFound:     true,
			wantSupported: false,
			wantMajor:     20,
			wantVersion:   "v20.18.1",
		},
		{
			name: "node missing on PATH",
			lookPath: func(string) (string, error) {
				return "", exec.ErrNotFound
			},
			runVersion:    func(context.Context, string) (string, error) { return "", nil },
			wantFound:     false,
			wantSupported: false,
			wantErrSubstr: "not found on PATH",
		},
		{
			name: "node execution error",
			lookPath: func(file string) (string, error) {
				return "/usr/bin/" + file, nil
			},
			runVersion: func(context.Context, string) (string, error) {
				return "bad binary", errors.New("exit status 1")
			},
			wantFound:     true,
			wantSupported: false,
			wantErrSubstr: "failed to check node version",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc, err := NewOnlineSourcesServiceWithDir(t.TempDir())
			if err != nil {
				t.Fatalf("failed to init service: %v", err)
			}
			svc.lookPath = tc.lookPath
			svc.runNodeVersion = tc.runVersion

			res := svc.CheckNode()
			if res.Found != tc.wantFound {
				t.Fatalf("Found = %v, want %v (err=%q)", res.Found, tc.wantFound, res.Error)
			}
			if res.IsSupported != tc.wantSupported {
				t.Fatalf("IsSupported = %v, want %v", res.IsSupported, tc.wantSupported)
			}
			if res.MajorVersion != tc.wantMajor {
				t.Fatalf("MajorVersion = %d, want %d", res.MajorVersion, tc.wantMajor)
			}
			if res.Version != tc.wantVersion {
				t.Fatalf("Version = %q, want %q", res.Version, tc.wantVersion)
			}
			if tc.wantErrSubstr != "" && res.Error == "" {
				t.Fatalf("expected error containing %q, got empty", tc.wantErrSubstr)
			}
		})
	}
}

func TestCheckAndInstallLNReaderCLI(t *testing.T) {
	dir := filepath.Join(t.TempDir(), LNReaderCLIDirName)
	svc, err := NewOnlineSourcesServiceWithDir(dir)
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	if svc.GetLNReaderDir() != dir {
		t.Fatalf("GetLNReaderDir() = %q, want %q", svc.GetLNReaderDir(), dir)
	}

	// Initially not installed.
	initial := svc.CheckLNReaderCLI()
	if initial.Installed {
		t.Fatalf("expected Installed=false before install")
	}

	svc.lookPath = func(file string) (string, error) {
		return "/usr/local/bin/" + file, nil
	}
	svc.runNodeVersion = func(context.Context, string) (string, error) {
		return "v22.11.0", nil
	}

	calledInstall := false
	svc.runNPMInstall = func(_ context.Context, npmPath string, installDir string, pkgs ...string) (string, error) {
		calledInstall = true
		if npmPath != "/usr/local/bin/npm" {
			t.Fatalf("unexpected npmPath %q", npmPath)
		}
		if installDir != dir {
			t.Fatalf("unexpected installDir %q", installDir)
		}
		if len(pkgs) != 2 || pkgs[0] != LNReaderCLIPackageName || pkgs[1] != LNReaderCLIBrowserPackageName {
			t.Fatalf("unexpected packages %v", pkgs)
		}
		// Verify package.json was initialized to prevent upward traversal.
		if _, statErr := os.Stat(filepath.Join(dir, "package.json")); statErr != nil {
			t.Fatalf("expected package.json in %s: %v", dir, statErr)
		}
		writeInstalledLNReaderPackage(t, installDir, "1.2.3")
		writeInstalledLNReaderBrowserPackage(t, installDir, "0.1.0")
		return "added 2 packages", nil
	}

	// Only @lnreader/cli present -> Installed must remain false until @lnreader/cli-browser is also installed.
	writeInstalledLNReaderPackage(t, dir, "1.2.3")
	partial := svc.CheckLNReaderCLI()
	if partial.Installed || !partial.CLIInstalled || partial.BrowserInstalled {
		t.Fatalf("expected Installed=false when @lnreader/cli-browser is missing, got %+v", partial)
	}

	installed, err := svc.InstallLNReaderCLI()
	if err != nil {
		t.Fatalf("InstallLNReaderCLI failed: %v", err)
	}
	if !calledInstall {
		t.Fatalf("expected runNPMInstall to be called")
	}
	if !installed.Installed || !installed.CLIInstalled || !installed.BrowserInstalled || installed.Version != "1.2.3" || installed.BrowserVersion != "0.1.0" {
		t.Fatalf("unexpected install result: %+v", installed)
	}
}

func TestInstallLNReaderCLIRejectsUnsupportedNode(t *testing.T) {
	svc, err := NewOnlineSourcesServiceWithDir(t.TempDir())
	if err != nil {
		t.Fatalf("failed to create service: %v", err)
	}
	svc.lookPath = func(file string) (string, error) {
		return "/usr/local/bin/" + file, nil
	}
	svc.runNodeVersion = func(context.Context, string) (string, error) {
		return "v20.10.0", nil
	}

	if _, installErr := svc.InstallLNReaderCLI(); installErr == nil {
		t.Fatalf("expected error when node < 22")
	}
}

func TestCompareSemver(t *testing.T) {
	cases := []struct {
		a    string
		b    string
		want int
	}{
		{"1.2.3", "1.2.3", 0},
		{"v1.2.4", "1.2.3", 1},
		{"1.10.0", "1.2.9", 1},
		{"2.0.0", "1.99.99", 1},
		{"1.2.3", "1.2.3-beta.1", 1},
		{"1.2.3-beta.2", "1.2.3-beta.10", -1},
		{"1.2.2", "1.2.3", -1},
	}
	for _, tc := range cases {
		sa, _, errA := parseSemver(tc.a)
		sb, _, errB := parseSemver(tc.b)
		if errA != nil || errB != nil {
			t.Fatalf("parseSemver failed for (%q, %q): %v / %v", tc.a, tc.b, errA, errB)
		}
		if got := compareSemver(sa, sb); got != tc.want {
			t.Errorf("compareSemver(%q, %q) = %d, want %d", tc.a, tc.b, got, tc.want)
		}
	}
}

func writeInstalledLNReaderPackage(t *testing.T, dir string, version string) {
	t.Helper()
	pkgDir := filepath.Join(dir, "node_modules", "@lnreader", "cli")
	if err := os.MkdirAll(pkgDir, 0755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	content := `{"name":"@lnreader/cli","version":"` + version + `"}`
	if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(content), 0644); err != nil {
		t.Fatalf("write package.json failed: %v", err)
	}
}

func writeInstalledLNReaderBrowserPackage(t *testing.T, dir string, version string) {
	t.Helper()
	pkgDir := filepath.Join(dir, "node_modules", "@lnreader", "cli-browser")
	if err := os.MkdirAll(pkgDir, 0755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	content := `{"name":"@lnreader/cli-browser","version":"` + version + `"}`
	if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(content), 0644); err != nil {
		t.Fatalf("write package.json failed: %v", err)
	}
}

func writeInstalledBothPackages(t *testing.T, dir, cliVer, browserVer string) {
	t.Helper()
	writeInstalledLNReaderPackage(t, dir, cliVer)
	writeInstalledLNReaderBrowserPackage(t, dir, browserVer)
}

func TestCheckLNReaderCLIUpdate(t *testing.T) {
	t.Run("not installed when missing browser package", func(t *testing.T) {
		dir := t.TempDir()
		writeInstalledLNReaderPackage(t, dir, "1.4.0")
		svc, err := NewOnlineSourcesServiceWithDir(dir)
		if err != nil {
			t.Fatalf("init failed: %v", err)
		}
		res := svc.CheckLNReaderCLIUpdate()
		if res.Installed || res.UpdateAvailable {
			t.Fatalf("expected Installed=false when browser package missing: %+v", res)
		}
	})

	t.Run("both up to date", func(t *testing.T) {
		dir := t.TempDir()
		writeInstalledBothPackages(t, dir, "1.4.0", "0.1.0")
		svc, err := NewOnlineSourcesServiceWithDir(dir)
		if err != nil {
			t.Fatalf("init failed: %v", err)
		}
		svc.lookPath = func(file string) (string, error) { return "/usr/local/bin/" + file, nil }
		svc.runNodeVersion = func(context.Context, string) (string, error) { return "v22.14.0", nil }
		svc.runNPMViewVersion = func(_ context.Context, _ string, pkg string) (string, error) {
			if pkg == LNReaderCLIBrowserPackageName {
				return "0.1.0", nil
			}
			return "1.4.0", nil
		}

		res := svc.CheckLNReaderCLIUpdate()
		if !res.Installed || res.UpdateAvailable || res.CLIUpdateAvailable || res.BrowserUpdateAvailable || res.Error != "" {
			t.Fatalf("expected both up to date, got %+v", res)
		}
		if res.CurrentVersion != "1.4.0" || res.LatestVersion != "1.4.0" || res.CurrentBrowserVersion != "0.1.0" || res.LatestBrowserVersion != "0.1.0" {
			t.Fatalf("unexpected versions: %+v", res)
		}
	})

	t.Run("cli update available", func(t *testing.T) {
		dir := t.TempDir()
		writeInstalledBothPackages(t, dir, "1.4.0", "0.1.0")
		svc, err := NewOnlineSourcesServiceWithDir(dir)
		if err != nil {
			t.Fatalf("init failed: %v", err)
		}
		svc.lookPath = func(file string) (string, error) { return "/usr/local/bin/" + file, nil }
		svc.runNodeVersion = func(context.Context, string) (string, error) { return "v22.14.0", nil }
		svc.runNPMViewVersion = func(_ context.Context, _ string, pkg string) (string, error) {
			if pkg == LNReaderCLIBrowserPackageName {
				return "0.1.0", nil
			}
			return "2.0.0", nil
		}

		res := svc.CheckLNReaderCLIUpdate()
		if !res.Installed || !res.UpdateAvailable || !res.CLIUpdateAvailable || res.BrowserUpdateAvailable || res.Error != "" {
			t.Fatalf("expected CLI update available, got %+v", res)
		}
	})

	t.Run("browser update available", func(t *testing.T) {
		dir := t.TempDir()
		writeInstalledBothPackages(t, dir, "1.4.0", "0.1.0")
		svc, err := NewOnlineSourcesServiceWithDir(dir)
		if err != nil {
			t.Fatalf("init failed: %v", err)
		}
		svc.lookPath = func(file string) (string, error) { return "/usr/local/bin/" + file, nil }
		svc.runNodeVersion = func(context.Context, string) (string, error) { return "v22.14.0", nil }
		svc.runNPMViewVersion = func(_ context.Context, _ string, pkg string) (string, error) {
			if pkg == LNReaderCLIBrowserPackageName {
				return "0.2.0", nil
			}
			return "1.4.0", nil
		}

		res := svc.CheckLNReaderCLIUpdate()
		if !res.Installed || !res.UpdateAvailable || res.CLIUpdateAvailable || !res.BrowserUpdateAvailable || res.Error != "" {
			t.Fatalf("expected browser update available, got %+v", res)
		}
	})

	t.Run("npm view failure", func(t *testing.T) {
		dir := t.TempDir()
		writeInstalledBothPackages(t, dir, "1.4.0", "0.1.0")
		svc, err := NewOnlineSourcesServiceWithDir(dir)
		if err != nil {
			t.Fatalf("init failed: %v", err)
		}
		svc.lookPath = func(file string) (string, error) { return "/usr/local/bin/" + file, nil }
		svc.runNodeVersion = func(context.Context, string) (string, error) { return "v22.14.0", nil }
		svc.runNPMViewVersion = func(context.Context, string, string) (string, error) {
			return "network timeout", errors.New("exit status 1")
		}

		res := svc.CheckLNReaderCLIUpdate()
		if !res.Installed || res.UpdateAvailable || res.Error == "" {
			t.Fatalf("expected error on npm view failure, got %+v", res)
		}
	})
}

func TestUpdateLNReaderCLI(t *testing.T) {
	dir := t.TempDir()
	writeInstalledBothPackages(t, dir, "1.4.0", "0.1.0")
	svc, err := NewOnlineSourcesServiceWithDir(dir)
	if err != nil {
		t.Fatalf("init failed: %v", err)
	}
	svc.lookPath = func(file string) (string, error) { return "/usr/local/bin/" + file, nil }
	svc.runNodeVersion = func(context.Context, string) (string, error) { return "v22.14.0", nil }
	svc.runNPMInstall = func(_ context.Context, _ string, installDir string, pkgs ...string) (string, error) {
		if len(pkgs) != 2 || pkgs[0] != LNReaderCLIPackageName+"@latest" || pkgs[1] != LNReaderCLIBrowserPackageName+"@latest" {
			t.Fatalf("expected @latest specs for both packages, got %v", pkgs)
		}
		writeInstalledBothPackages(t, installDir, "2.0.0", "0.2.0")
		return "updated 2 packages", nil
	}

	res, err := svc.UpdateLNReaderCLI()
	if err != nil {
		t.Fatalf("UpdateLNReaderCLI failed: %v", err)
	}
	if !res.Installed || res.Version != "2.0.0" || res.BrowserVersion != "0.2.0" {
		t.Fatalf("expected upgraded versions (2.0.0 / 0.2.0), got %+v", res)
	}
}

func setupMockInstalledCLI(t *testing.T, dir string) *OnlineSourcesService {
	t.Helper()
	pkgDir := filepath.Join(dir, "node_modules", "@lnreader", "cli")
	distDir := filepath.Join(pkgDir, "dist")
	if err := os.MkdirAll(distDir, 0755); err != nil {
		t.Fatalf("mkdir failed: %v", err)
	}
	pkgJSON := `{"name":"@lnreader/cli","version":"0.1.1","bin":{"lnreader":"./dist/index.js"}}`
	if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(pkgJSON), 0644); err != nil {
		t.Fatalf("write package.json failed: %v", err)
	}
	if err := os.WriteFile(filepath.Join(distDir, "index.js"), []byte("// mock"), 0644); err != nil {
		t.Fatalf("write index.js failed: %v", err)
	}

	svc, err := NewOnlineSourcesServiceWithDir(dir)
	if err != nil {
		t.Fatalf("init failed: %v", err)
	}
	svc.lookPath = func(file string) (string, error) { return "/usr/local/bin/" + file, nil }
	svc.runNodeVersion = func(context.Context, string) (string, error) { return "v22.14.0", nil }
	return svc
}

func TestOnlineSourcesCLICommands(t *testing.T) {
	dir := t.TempDir()
	svc := setupMockInstalledCLI(t, dir)

	t.Run("ListOnlinePlugins", func(t *testing.T) {
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			return []byte(`[{"id":"royalroad","name":"Royal Road","site":"https://www.royalroad.com","lang":"English","version":"2.1.0","url":"https://example.com/rr.js","iconUrl":"https://example.com/rr.png","repo":"default"}]`), nil, nil
		}
		plugins, err := svc.ListOnlinePlugins(false)
		if err != nil {
			t.Fatalf("ListOnlinePlugins failed: %v", err)
		}
		if len(plugins) != 1 || plugins[0].ID != "royalroad" || plugins[0].Lang != "English" {
			t.Fatalf("unexpected plugins: %+v", plugins)
		}
	})

	t.Run("BrowseOnlinePlugin", func(t *testing.T) {
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			hasLatest := false
			for _, a := range args {
				if a == "--latest" {
					hasLatest = true
				}
			}
			if !hasLatest {
				t.Fatalf("expected --latest flag in args %v", args)
			}
			return []byte(`[{"name":"Mother of Learning","path":"fiction/21220","cover":"https://example.com/cover.jpg"}]`), nil, nil
		}
		res, err := svc.BrowseOnlinePlugin("royalroad", true, 2, nil)
		if err != nil {
			t.Fatalf("BrowseOnlinePlugin failed: %v", err)
		}
		if res.ErrorCode != "" || len(res.Items) != 1 || res.Items[0].PluginID != "royalroad" || res.Items[0].Name != "Mother of Learning" {
			t.Fatalf("unexpected browse result: %+v", res)
		}
	})

	t.Run("BrowseOnlinePluginWithFilters", func(t *testing.T) {
		var capturedArgs []string
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			capturedArgs = args
			return []byte(`[{"name":"Filtered Novel","path":"fiction/999","cover":""}]`), nil, nil
		}
		res, err := svc.BrowseOnlinePlugin("royalroad", false, 1, []OnlineFilterInput{
			{Key: "status", Value: "COMPLETED"},
			{Key: "genres", Value: "fantasy,-harem"},
		})
		if err != nil {
			t.Fatalf("BrowseOnlinePlugin with filters failed: %v", err)
		}
		if len(res.Items) != 1 || res.Items[0].Name != "Filtered Novel" {
			t.Fatalf("unexpected browse result: %+v", res)
		}
		foundStatus := false
		foundGenres := false
		for i := 0; i < len(capturedArgs)-1; i++ {
			if capturedArgs[i] == "-f" && capturedArgs[i+1] == "status=COMPLETED" {
				foundStatus = true
			}
			if capturedArgs[i] == "-f" && capturedArgs[i+1] == "genres=fantasy,-harem" {
				foundGenres = true
			}
		}
		if !foundStatus || !foundGenres {
			t.Fatalf("expected -f filter args in %v", capturedArgs)
		}
	})

	t.Run("GetOnlinePluginFilters", func(t *testing.T) {
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			return []byte(`{
				"keyword":{"label":"Keyword","type":"Text","value":"dragon"},
				"completed":{"label":"Completed Only","type":"Switch","value":true},
				"sort":{"label":"Sort By","type":"Picker","value":"popular","options":[{"label":"Popular","value":"popular"},{"label":"Rating","value":"rating"}]},
				"tags":{"label":"Tags","type":"Checkbox","value":["action"],"options":[{"label":"Action","value":"action"},{"label":"Sci-Fi","value":"scifi"}]},
				"genres":{"label":"Genres","type":"XCheckbox","value":{"include":["fantasy"],"exclude":["harem"]},"options":[{"label":"Fantasy","value":"fantasy"},{"label":"Harem","value":"harem"}]}
			}`), nil, nil
		}
		filters, err := svc.GetOnlinePluginFilters("royalroad")
		if err != nil {
			t.Fatalf("GetOnlinePluginFilters failed: %v", err)
		}
		if len(filters) != 5 {
			t.Fatalf("expected 5 filters in declaration order, got %d: %+v", len(filters), filters)
		}
		if filters[0].Key != "keyword" || filters[0].DefaultText != "dragon" {
			t.Fatalf("unexpected text filter: %+v", filters[0])
		}
		if filters[1].Key != "completed" || !filters[1].DefaultBool {
			t.Fatalf("unexpected switch filter: %+v", filters[1])
		}
		if filters[2].Key != "sort" || filters[2].DefaultText != "popular" || len(filters[2].Options) != 2 {
			t.Fatalf("unexpected picker filter: %+v", filters[2])
		}
		if filters[3].Key != "tags" || len(filters[3].DefaultList) != 1 || filters[3].DefaultList[0] != "action" {
			t.Fatalf("unexpected checkbox filter: %+v", filters[3])
		}
		if filters[4].Key != "genres" || len(filters[4].DefaultInclude) != 1 || filters[4].DefaultInclude[0] != "fantasy" || len(filters[4].DefaultExclude) != 1 || filters[4].DefaultExclude[0] != "harem" {
			t.Fatalf("unexpected xcheckbox filter: %+v", filters[4])
		}

		// Empty stdout (plugin has no filters) should return empty slice without error
		svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
			return []byte{}, []byte("Source has no filters"), nil
		}
		emptyFilters, err := svc.GetOnlinePluginFilters("simple")
		if err != nil || len(emptyFilters) != 0 {
			t.Fatalf("expected empty slice for plugin without filters, got %+v (err=%v)", emptyFilters, err)
		}
	})

	t.Run("PluginRepos", func(t *testing.T) {
		repos := []string{"https://example.com/default/plugins.min.json"}
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			for i, a := range args {
				if a == "repo" && i+1 < len(args) {
					switch args[i+1] {
					case "list":
						out := "["
						for idx, r := range repos {
							if idx > 0 {
								out += ","
							}
							out += `"` + r + `"`
						}
						out += "]"
						return []byte(out), nil, nil
					case "add":
						repos = append(repos, args[i+2])
						return nil, nil, nil
					case "remove":
						target := args[i+2]
						next := make([]string, 0, len(repos))
						for _, r := range repos {
							if r != target {
								next = append(next, r)
							}
						}
						repos = next
						return nil, nil, nil
					}
				}
			}
			return nil, nil, errors.New("unexpected args")
		}

		if _, err := svc.AddOnlinePluginRepo("not-a-url"); err == nil {
			t.Fatalf("expected validation error for invalid repo URL")
		}
		got, err := svc.AddOnlinePluginRepo("https://example.com/custom/plugins.min.json")
		if err != nil || len(got) != 2 {
			t.Fatalf("AddOnlinePluginRepo failed: %v (repos=%v)", err, got)
		}
		got, err = svc.RemoveOnlinePluginRepo("https://example.com/custom/plugins.min.json")
		if err != nil || len(got) != 1 {
			t.Fatalf("RemoveOnlinePluginRepo failed: %v (repos=%v)", err, got)
		}
	})

	t.Run("ResolveOnlineNovelURL", func(t *testing.T) {
		if _, err := svc.ResolveOnlineNovelURL("ftp://invalid", true); err == nil {
			t.Fatalf("expected validation error for non-http URL")
		}

		var capturedArgs []string
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			capturedArgs = args
			return []byte(`{
				"name":"Mother of Learning",
				"path":"fiction/21220",
				"plugin":{"id":"royalroad","name":"Royal Road","version":"2.1.0"},
				"url":"https://www.royalroad.com/fiction/21220",
				"chapterCount":1,
				"chapters":[{"name":"Chapter 1","path":"ch/1","chapterNumber":1}]
			}`), nil, nil
		}
		detail, err := svc.ResolveOnlineNovelURL("https://www.royalroad.com/fiction/21220", true)
		if err != nil {
			t.Fatalf("ResolveOnlineNovelURL failed: %v", err)
		}
		if detail.PluginID != "royalroad" || detail.Path != "fiction/21220" || len(detail.Chapters) != 1 {
			t.Fatalf("unexpected resolved detail: %+v", detail)
		}
		for _, a := range capturedArgs {
			if a == "-p" {
				t.Fatalf("expected no -p flag for URL resolution, got %v", capturedArgs)
			}
		}

		// NEEDS_AUTH should infer pluginID from hint
		svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
			return []byte(`{"error":{"code":"NEEDS_AUTH","message":"Cloudflare blocked","hint":"A person has to run ` + "`lnreader auth novelfire`" + ` in a terminal to pass it"}}`), nil, errors.New("exit status 1")
		}
		authRes, err := svc.ResolveOnlineNovelURL("https://novelfire.net/book/foo", true)
		if err != nil {
			t.Fatalf("expected structured NEEDS_AUTH detail, got err=%v", err)
		}
		if authRes.ErrorCode != "NEEDS_AUTH" || authRes.PluginID != "novelfire" {
			t.Fatalf("expected inferred pluginID 'novelfire', got %+v", authRes)
		}
	})

	t.Run("SearchOnlinePlugins", func(t *testing.T) {
		var capturedArgs []string
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			capturedArgs = args
			return []byte(`[{"plugin":"royalroad","results":[{"name":"Mother of Learning","path":"fiction/21220","cover":""}]}]`), nil, nil
		}
		groups, err := svc.SearchOnlinePlugins("mother", "royalroad", 1, 10)
		if err != nil {
			t.Fatalf("SearchOnlinePlugins failed: %v", err)
		}
		if len(groups) != 1 || len(groups[0].Results) != 1 || groups[0].Results[0].PluginID != "royalroad" {
			t.Fatalf("unexpected search groups: %+v", groups)
		}
		hasPluginFlag := false
		for i := 0; i < len(capturedArgs); i++ {
			if capturedArgs[i] == "--lang" {
				t.Fatalf("unexpected --lang flag in args %v", capturedArgs)
			}
			if capturedArgs[i] == "-p" && i+1 < len(capturedArgs) && capturedArgs[i+1] == "royalroad" {
				hasPluginFlag = true
			}
		}
		if !hasPluginFlag {
			t.Fatalf("expected -p royalroad in args %v", capturedArgs)
		}

		if _, err := svc.SearchOnlinePlugins("mother", "   ", 1, 10); err == nil {
			t.Fatalf("expected error when pluginID is empty")
		}
	})

	t.Run("GetOnlineNovelDetail", func(t *testing.T) {
		svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
			return []byte(`{
				"name":"Mother of Learning",
				"path":"fiction/21220",
				"cover":"https://example.com/cover.jpg",
				"genres":"Fantasy, Time Loop",
				"summary":"Zorian is a teenage mage.",
				"author":"nobody103",
				"status":"Completed",
				"rating":4.9,
				"plugin":{"id":"royalroad","name":"Royal Road","version":"2.1.0"},
				"url":"https://www.royalroad.com/fiction/21220",
				"chapterCount":106,
				"chapters":[{"name":"Chapter 1","path":"ch/1","releaseTime":null,"chapterNumber":1}]
			}`), nil, nil
		}
		detail, err := svc.GetOnlineNovelDetail("royalroad", "fiction/21220", true)
		if err != nil {
			t.Fatalf("GetOnlineNovelDetail failed: %v", err)
		}
		if detail.PluginID != "royalroad" || detail.ChapterCount != 106 || len(detail.Chapters) != 1 {
			t.Fatalf("unexpected detail: %+v", detail)
		}
	})

	t.Run("StructuredCLIError", func(t *testing.T) {
		svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
			return []byte(`{"error":{"code":"NEEDS_AUTH","message":"Cloudflare blocked request","hint":"Run lnreader auth royalroad"}}`), nil, errors.New("exit status 2")
		}
		browseRes, err := svc.BrowseOnlinePlugin("royalroad", false, 1, nil)
		if err != nil {
			t.Fatalf("expected structured browse error without Go error, got %v", err)
		}
		if browseRes.ErrorCode != "NEEDS_AUTH" || browseRes.Error != "Cloudflare blocked request" || browseRes.Hint != "Run lnreader auth royalroad" {
			t.Fatalf("unexpected structured browse error: %+v", browseRes)
		}

		detailRes, err := svc.GetOnlineNovelDetail("royalroad", "fiction/21220", true)
		if err != nil {
			t.Fatalf("expected structured detail error without Go error, got %v", err)
		}
		if detailRes.ErrorCode != "NEEDS_AUTH" || detailRes.Error != "Cloudflare blocked request" {
			t.Fatalf("unexpected structured detail error: %+v", detailRes)
		}
	})

	t.Run("SearchNeedsAuthInference", func(t *testing.T) {
		svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
			return []byte(`[{"plugin":"royalroad","results":[],"error":"www.royalroad.com answered with a browser check (Cloudflare or similar)"}]`), nil, nil
		}
		groups, err := svc.SearchOnlinePlugins("mother", "royalroad", 1, 10)
		if err != nil {
			t.Fatalf("SearchOnlinePlugins failed: %v", err)
		}
		if len(groups) != 1 || groups[0].ErrorCode != "NEEDS_AUTH" {
			t.Fatalf("expected NEEDS_AUTH inference on search group, got %+v", groups)
		}
	})
}

func TestOnlineSourcesPersistence(t *testing.T) {
	bookshelfSvc, err := NewBookshelfServiceWithPath(":memory:")
	if err != nil {
		t.Fatalf("NewBookshelfServiceWithPath failed: %v", err)
	}
	defer bookshelfSvc.Close()

	kv, err := NewKVStore(":memory:")
	if err != nil {
		t.Fatalf("NewKVStore failed: %v", err)
	}
	defer kv.Close()

	svc, err := NewOnlineSourcesServiceWithDirAndStores(t.TempDir(), bookshelfSvc.db, kv)
	if err != nil {
		t.Fatalf("NewOnlineSourcesServiceWithDirAndStores failed: %v", err)
	}

	// Empty initial state
	pinned, err := svc.GetPinnedPlugins()
	if err != nil || len(pinned) != 0 {
		t.Fatalf("expected empty pinned plugins, got %v (err=%v)", pinned, err)
	}
	selected, err := svc.GetSelectedPlugin()
	if err != nil || selected != "" {
		t.Fatalf("expected empty selected plugin, got %q (err=%v)", selected, err)
	}

	// Pinning validation and ordering in pinned_online_plugins table
	if _, err := svc.SetPluginPinned("   ", true); err == nil {
		t.Fatalf("expected error for empty pluginID")
	}
	pinned, err = svc.SetPluginPinned("royalroad", true)
	if err != nil || len(pinned) != 1 || pinned[0] != "royalroad" {
		t.Fatalf("unexpected pinned after first pin: %v (err=%v)", pinned, err)
	}
	pinned, err = svc.SetPluginPinned("novelfull", true)
	if err != nil || len(pinned) != 2 || pinned[0] != "novelfull" || pinned[1] != "royalroad" {
		t.Fatalf("unexpected pinned after second pin: %v (err=%v)", pinned, err)
	}
	// Idempotent re-pin updates pinned_at without duplicating
	pinned, err = svc.SetPluginPinned("royalroad", true)
	if err != nil || len(pinned) != 2 || pinned[0] != "royalroad" || pinned[1] != "novelfull" {
		t.Fatalf("unexpected pinned after re-pin: %v (err=%v)", pinned, err)
	}
	// Unpin
	pinned, err = svc.SetPluginPinned("royalroad", false)
	if err != nil || len(pinned) != 1 || pinned[0] != "novelfull" {
		t.Fatalf("unexpected pinned after unpin: %v (err=%v)", pinned, err)
	}

	// Selected plugin in KVStore
	if err := svc.SetSelectedPlugin("novelfull"); err != nil {
		t.Fatalf("SetSelectedPlugin failed: %v", err)
	}
	selected, err = svc.GetSelectedPlugin()
	if err != nil || selected != "novelfull" {
		t.Fatalf("expected selected 'novelfull', got %q (err=%v)", selected, err)
	}
	if err := svc.SetSelectedPlugin(""); err != nil {
		t.Fatalf("clearing selected plugin failed: %v", err)
	}
	selected, err = svc.GetSelectedPlugin()
	if err != nil || selected != "" {
		t.Fatalf("expected cleared selected plugin, got %q (err=%v)", selected, err)
	}
}

func TestAuthBrowserArgs(t *testing.T) {
	cs, err := NewConfigServiceWithDir(t.TempDir())
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}
	svc, err := NewOnlineSourcesServiceWithDirAndDeps(t.TempDir(), nil, nil, cs)
	if err != nil {
		t.Fatalf("NewOnlineSourcesServiceWithDirAndDeps failed: %v", err)
	}

	// Empty browserExecutablePath defaults to --browser msedge on Windows, empty elsewhere.
	winArgs := svc.authBrowserArgsForOS("windows")
	if len(winArgs) != 2 || winArgs[0] != "--browser" || winArgs[1] != "msedge" {
		t.Fatalf("expected [--browser msedge] on windows, got %v", winArgs)
	}
	macArgs := svc.authBrowserArgsForOS("darwin")
	if len(macArgs) != 0 {
		t.Fatalf("expected empty args on darwin when unset, got %v", macArgs)
	}
	linuxArgs := svc.authBrowserArgsForOS("linux")
	if len(linuxArgs) != 0 {
		t.Fatalf("expected empty args on linux when unset, got %v", linuxArgs)
	}

	// Custom browserExecutablePath overrides OS default with --browser-path.
	customPath := `C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe`
	if err := cs.SetBrowserExecutablePath(customPath); err != nil {
		t.Fatalf("SetBrowserExecutablePath failed: %v", err)
	}
	for _, goos := range []string{"windows", "darwin", "linux"} {
		args := svc.authBrowserArgsForOS(goos)
		if len(args) != 2 || args[0] != "--browser-path" || args[1] != customPath {
			t.Fatalf("expected [--browser-path %s] on %s, got %v", customPath, goos, args)
		}
	}
}

func TestAuthenticateOnlinePlugin(t *testing.T) {
	dir := t.TempDir()
	svc := setupMockInstalledCLI(t, dir)
	writeInstalledLNReaderBrowserPackage(t, dir, "0.1.0")

	cs, err := NewConfigServiceWithDir(t.TempDir())
	if err != nil {
		t.Fatalf("NewConfigServiceWithDir failed: %v", err)
	}
	if err := cs.SetBrowserExecutablePath("/custom/browser"); err != nil {
		t.Fatalf("SetBrowserExecutablePath failed: %v", err)
	}
	svc.configService = cs

	var capturedArgs []string
	svc.runCLI = func(_ context.Context, _ string, _ string, args ...string) ([]byte, []byte, error) {
		capturedArgs = args
		return []byte("Saved 2 cookies and the browser's User-Agent for royalroad"), nil, nil
	}

	res := svc.AuthenticateOnlinePlugin("royalroad")
	if !res.Success || res.Error != "" {
		t.Fatalf("expected auth success, got %+v", res)
	}
	expected := []string{"--home", dir, "--no-input", "auth", "royalroad", "--browser-path", "/custom/browser"}
	if len(capturedArgs) != len(expected) {
		t.Fatalf("capturedArgs = %v, want %v", capturedArgs, expected)
	}
	for i := range expected {
		if capturedArgs[i] != expected[i] {
			t.Fatalf("capturedArgs[%d] = %q, want %q (all=%v)", i, capturedArgs[i], expected[i], capturedArgs)
		}
	}

	svc.runCLI = func(_ context.Context, _ string, _ string, _ ...string) ([]byte, []byte, error) {
		return nil, []byte("The browser had no cookies for this site; nothing saved"), errors.New("exit status 1")
	}
	failRes := svc.AuthenticateOnlinePlugin("royalroad")
	if failRes.Success || failRes.Error == "" {
		t.Fatalf("expected auth failure, got %+v", failRes)
	}
}
