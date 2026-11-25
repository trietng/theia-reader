import { Tabs } from "@base-ui/react/tabs";
import { Dialogs, System } from "@wailsio/runtime";
import {
  AlertCircleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  DownloadIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  LoaderCircleIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookshelfService,
  ConfigService,
  OnlineSourcesService,
  type LNReaderCLICheckResult,
  type LNReaderCLIUpdateResult,
  type NodeCheckResult,
} from "../../bindings/theia/internal/service";
import {
  DEFAULT_READING_APPEARANCE,
  normalizeReadingAppearance,
} from "../hooks/use-reading-appearance";
import { Button } from "./button.component";
import { Modal } from "./modal.component";
import {
  ReadingAppearanceControls,
  type ReadingAppearanceValue,
} from "./reading-appearance-controls.component";
import { ToggleSwitch } from "./toggle-switch.component";
import styles from "./settings-dialog.module.css";

export type SettingsTab = "general" | "reading" | "online" | "storage";

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isDarkMode: boolean;
  onDarkModeChange: (dark: boolean) => void;
  initialTab?: SettingsTab;
}

export function SettingsDialog({
  open,
  onOpenChange,
  isDarkMode,
  onDarkModeChange,
  initialTab = "general",
}: SettingsDialogProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [appearance, setAppearance] = useState<ReadingAppearanceValue>(DEFAULT_READING_APPEARANCE);
  const [configVersion, setConfigVersion] = useState("");
  const [paths, setPaths] = useState({
    configFile: "",
    dbPath: "",
    booksDir: "",
    coversDir: "",
    lnreaderDir: "",
  });
  const [nodeCheck, setNodeCheck] = useState<NodeCheckResult | null>(null);
  const [isCheckingNode, setIsCheckingNode] = useState(false);
  const [cliCheck, setCliCheck] = useState<LNReaderCLICheckResult | null>(null);
  const [isCheckingCLI, setIsCheckingCLI] = useState(false);
  const [isInstallingCLI, setIsInstallingCLI] = useState(false);
  const [updateCheck, setUpdateCheck] = useState<LNReaderCLIUpdateResult | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState(false);
  const [isUpdatingCLI, setIsUpdatingCLI] = useState(false);
  const [installError, setInstallError] = useState("");
  const [browserExecutablePath, setBrowserExecutablePath] = useState("");
  const [savedBrowserPath, setSavedBrowserPath] = useState("");
  const [browserPathError, setBrowserPathError] = useState("");
  const [pluginRepos, setPluginRepos] = useState<string[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [newRepoUrl, setNewRepoUrl] = useState("");
  const [isSavingRepo, setIsSavingRepo] = useState(false);
  const [repoError, setRepoError] = useState("");
  const checkSeqRef = useRef(0);

  let isWindows = false;
  try {
    isWindows = System.IsWindows();
  } catch {
    isWindows = typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");
  }

  const loadPluginRepos = useCallback(async (seq: number) => {
    setIsLoadingRepos(true);
    setRepoError("");
    try {
      const repos = await OnlineSourcesService.ListOnlinePluginRepos();
      if (checkSeqRef.current !== seq) return;
      setPluginRepos(repos ?? []);
    } catch (err) {
      if (checkSeqRef.current !== seq) return;
      setRepoError(err instanceof Error ? err.message : String(err));
    } finally {
      if (checkSeqRef.current === seq) {
        setIsLoadingRepos(false);
      }
    }
  }, []);

  const runRuntimeChecks = useCallback(async () => {
    const seq = ++checkSeqRef.current;
    setIsCheckingNode(true);
    setInstallError("");
    setUpdateCheck(null);
    setIsCheckingUpdate(false);

    try {
      const nodeRes = await OnlineSourcesService.CheckNode();
      if (checkSeqRef.current !== seq) return;
      setNodeCheck(nodeRes);
      setIsCheckingNode(false);

      if (nodeRes.found && nodeRes.isSupported) {
        setIsCheckingCLI(true);
        try {
          const cliRes = await OnlineSourcesService.CheckLNReaderCLI();
          if (checkSeqRef.current !== seq) return;
          setCliCheck(cliRes);
          if (cliRes.installed) {
            void loadPluginRepos(seq);
          } else {
            setPluginRepos([]);
          }
        } catch (err) {
          if (checkSeqRef.current !== seq) return;
          setCliCheck({
            installed: false,
            version: "",
            cliInstalled: false,
            browserInstalled: false,
            browserVersion: "",
            installDir: "",
            error: err instanceof Error ? err.message : String(err),
          });
        } finally {
          if (checkSeqRef.current === seq) {
            setIsCheckingCLI(false);
          }
        }
      } else {
        setCliCheck(null);
        setPluginRepos([]);
        setIsCheckingCLI(false);
      }
    } catch (err) {
      if (checkSeqRef.current !== seq) return;
      setNodeCheck({
        found: false,
        isSupported: false,
        version: "",
        majorVersion: 0,
        executablePath: "",
        npmPath: "",
        error: err instanceof Error ? err.message : String(err),
      });
      setCliCheck(null);
      setPluginRepos([]);
      setIsCheckingNode(false);
      setIsCheckingCLI(false);
    }
  }, [loadPluginRepos]);

  useEffect(() => {
    if (!open) {
      checkSeqRef.current += 1;
      return;
    }
    setActiveTab(initialTab);
    let cancelled = false;

    Promise.all([
      ConfigService.GetConfigData(),
      ConfigService.GetConfigFilePath(),
      BookshelfService.GetDBPath(),
      BookshelfService.GetBooksDir(),
      BookshelfService.GetCoversDir(),
      OnlineSourcesService.GetLNReaderDir(),
    ])
      .then(([cfg, configFile, dbPath, booksDir, coversDir, lnreaderDir]) => {
        if (cancelled) return;
        setConfigVersion(cfg.version || "");
        if (cfg.readingAppearance) {
          setAppearance(normalizeReadingAppearance(cfg.readingAppearance, "paginated"));
        }
        setPaths({ configFile, dbPath, booksDir, coversDir, lnreaderDir });
        const nextBrowserPath = cfg.browserExecutablePath ?? "";
        setBrowserExecutablePath(nextBrowserPath);
        setSavedBrowserPath(nextBrowserPath);
        setBrowserPathError("");
      })
      .catch((err) => {
        console.warn("Failed to load settings:", err);
      });

    void runRuntimeChecks();

    return () => {
      cancelled = true;
      checkSeqRef.current += 1;
    };
  }, [open, initialTab, runRuntimeChecks]);

  const handleAppearanceChange = (next: ReadingAppearanceValue) => {
    setAppearance(next);
    ConfigService.SetReadingAppearance(next).catch((err) => {
      console.warn("Failed to save default reading appearance:", err);
    });
  };

  const saveBrowserPath = async (rawPath: string) => {
    const trimmed = rawPath.trim();
    setBrowserExecutablePath(trimmed);
    if (trimmed === savedBrowserPath) return;
    setBrowserPathError("");
    try {
      await ConfigService.SetBrowserExecutablePath(trimmed);
      setSavedBrowserPath(trimmed);
    } catch (err) {
      setBrowserPathError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseBrowserExecutable = async () => {
    try {
      const selected = await Dialogs.OpenFile({
        Title: "Select Browser Executable",
        CanChooseFiles: true,
        AllowsMultipleSelection: false,
        ...(isWindows
          ? { Filters: [{ DisplayName: "Executables", Pattern: "*.exe" }] }
          : {}),
      });
      if (typeof selected === "string" && selected.trim()) {
        await saveBrowserPath(selected);
      }
    } catch (err) {
      setBrowserPathError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckLNReaderCLIUpdate = async () => {
    if (isCheckingUpdate || isUpdatingCLI || isInstallingCLI) return;
    const seq = checkSeqRef.current;
    setIsCheckingUpdate(true);
    setInstallError("");
    try {
      const res = await OnlineSourcesService.CheckLNReaderCLIUpdate();
      if (checkSeqRef.current !== seq) return;
      setUpdateCheck(res);
    } catch (err) {
      if (checkSeqRef.current !== seq) return;
      setUpdateCheck({
        installed: Boolean(cliCheck?.installed),
        currentVersion: cliCheck?.version || "",
        latestVersion: "",
        currentBrowserVersion: cliCheck?.browserVersion || "",
        latestBrowserVersion: "",
        cliUpdateAvailable: false,
        browserUpdateAvailable: false,
        updateAvailable: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (checkSeqRef.current === seq) {
        setIsCheckingUpdate(false);
      }
    }
  };

  const handlePackageAction = async (action: "install" | "update") => {
    if (isInstallingCLI || isUpdatingCLI || isCheckingUpdate) return;
    const setBusy = action === "install" ? setIsInstallingCLI : setIsUpdatingCLI;
    setBusy(true);
    setInstallError("");
    try {
      const res =
        action === "install"
          ? await OnlineSourcesService.InstallLNReaderCLI()
          : await OnlineSourcesService.UpdateLNReaderCLI();
      setCliCheck(res);
      if (res.installed) {
        void loadPluginRepos(checkSeqRef.current);
      }
      if (action === "update" && res.installed) {
        setUpdateCheck({
          installed: true,
          currentVersion: res.version,
          latestVersion: res.version,
          currentBrowserVersion: res.browserVersion,
          latestBrowserVersion: res.browserVersion,
          cliUpdateAvailable: false,
          browserUpdateAvailable: false,
          updateAvailable: false,
          error: "",
        });
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
      try {
        const refreshed = await OnlineSourcesService.CheckLNReaderCLI();
        setCliCheck(refreshed);
      } catch {
        // Keep existing cliCheck state if refresh also fails.
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAddPluginRepo = async () => {
    const trimmed = newRepoUrl.trim();
    if (!trimmed || isSavingRepo) return;
    setIsSavingRepo(true);
    setRepoError("");
    try {
      const updated = await OnlineSourcesService.AddOnlinePluginRepo(trimmed);
      setPluginRepos(updated ?? []);
      setNewRepoUrl("");
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSavingRepo(false);
    }
  };

  const handleRemovePluginRepo = async (repoUrl: string) => {
    if (isSavingRepo) return;
    setIsSavingRepo(true);
    setRepoError("");
    try {
      const updated = await OnlineSourcesService.RemoveOnlinePluginRepo(repoUrl);
      setPluginRepos(updated ?? []);
    } catch (err) {
      setRepoError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSavingRepo(false);
    }
  };

  const nodeReady = Boolean(nodeCheck?.found && nodeCheck?.isSupported);
  const updateSummaryParts: string[] = [];
  if (updateCheck?.cliUpdateAvailable && updateCheck.latestVersion) {
    updateSummaryParts.push(`@lnreader/cli v${updateCheck.latestVersion}`);
  }
  if (updateCheck?.browserUpdateAvailable && updateCheck.latestBrowserVersion) {
    updateSummaryParts.push(`@lnreader/cli-browser v${updateCheck.latestBrowserVersion}`);
  }
  const missingPackages: string[] = [];
  if (cliCheck && !cliCheck.installed) {
    if (!cliCheck.cliInstalled) missingPackages.push("@lnreader/cli");
    if (!cliCheck.browserInstalled) missingPackages.push("@lnreader/cli-browser");
  }

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Settings"
      closeLabel="Close settings"
      size="md"
      noBodyPadding
      popupClassName={styles.SettingsPopup}
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      }
    >
      <Tabs.Root
            value={activeTab}
            onValueChange={(nextVal) => setActiveTab(nextVal as SettingsTab)}
            orientation="vertical"
            className={styles.TabsRoot}
          >
            <Tabs.List className={styles.TabsList} aria-label="Settings sections">
              <Tabs.Tab value="general" className={styles.TabTrigger}>
                <SlidersHorizontalIcon size={14} />
                <span>General</span>
              </Tabs.Tab>
              <Tabs.Tab value="reading" className={styles.TabTrigger}>
                <BookOpenIcon size={14} />
                <span>Reading Defaults</span>
              </Tabs.Tab>
              <Tabs.Tab value="online" className={styles.TabTrigger}>
                <GlobeIcon size={14} />
                <span>Online Sources</span>
              </Tabs.Tab>
              <Tabs.Tab value="storage" className={styles.TabTrigger}>
                <HardDriveIcon size={14} />
                <span>Storage &amp; Data</span>
              </Tabs.Tab>
            </Tabs.List>

            <div className={styles.TabPanels}>
              <Tabs.Panel value="general" className={styles.TabPanel}>
                <div className={styles.PanelHeader}>
                  <div>
                    <h4 className={styles.PanelTitle}>Application Appearance</h4>
                    <p className={styles.PanelDesc}>
                      Configure window chrome and workspace theme.
                    </p>
                  </div>
                </div>

                <div className={styles.SettingRow}>
                  <div>
                    <p className={styles.SettingRowTitle}>Dark Mode</p>
                    <p className={styles.SettingRowSub}>
                      Switch workspace chrome between Light and Obsidian Velvet Dark.
                    </p>
                  </div>
                  <ToggleSwitch
                    checked={isDarkMode}
                    onCheckedChange={onDarkModeChange}
                    ariaLabel="Toggle dark mode"
                  />
                </div>
              </Tabs.Panel>

              <Tabs.Panel
                value="reading"
                keepMounted
                className={`${styles.TabPanel} ${styles.ReadingPanel}`}
              >
                <div className={styles.PanelHeader}>
                  <div>
                    <h4 className={styles.PanelTitle}>Default Reading Appearance</h4>
                    <p className={styles.PanelDesc}>
                      Saved to config.json and inherited by newly imported books.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleAppearanceChange(DEFAULT_READING_APPEARANCE)}
                  >
                    <RotateCcwIcon size={12} />
                    <span>Reset</span>
                  </Button>
                </div>

                <ReadingAppearanceControls
                  value={appearance}
                  onChange={handleAppearanceChange}
                />
              </Tabs.Panel>

              <Tabs.Panel value="online" className={styles.TabPanel}>
                <div className={styles.PanelHeader}>
                  <div>
                    <h4 className={styles.PanelTitle}>Online Sources</h4>
                    <p className={styles.PanelDesc}>
                      Configure runtime dependencies required to browse and fetch online sources.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void runRuntimeChecks()}
                    disabled={
                      isCheckingNode ||
                      isCheckingCLI ||
                      isInstallingCLI ||
                      isCheckingUpdate ||
                      isUpdatingCLI
                    }
                  >
                    <RotateCcwIcon size={12} />
                    <span>Re-check</span>
                  </Button>
                </div>

                <div className={styles.RuntimeStack}>
                  {/* Top card: Node.js >= 22 check on PATH */}
                  <div className={styles.RuntimeCard}>
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>Node.js Runtime (&ge; v22)</p>
                        <p className={styles.SettingRowSub}>
                          Checks for <code className={styles.InlineCode}>node</code> version 22 or newer on local PATH.
                        </p>
                      </div>
                      {isCheckingNode ? (
                        <span className={`${styles.StatusPill} ${styles.StatusMuted}`}>
                          <LoaderCircleIcon size={12} className="theia-spin" />
                          <span>Checking</span>
                        </span>
                      ) : nodeReady ? (
                        <span className={`${styles.StatusPill} ${styles.StatusOk}`}>
                          <CheckCircle2Icon size={12} />
                          <span>{nodeCheck?.version || "Ready"}</span>
                        </span>
                      ) : nodeCheck?.found ? (
                        <span className={`${styles.StatusPill} ${styles.StatusWarn}`}>
                          <AlertCircleIcon size={12} />
                          <span>{nodeCheck.version || "Unsupported"}</span>
                        </span>
                      ) : (
                        <span className={`${styles.StatusPill} ${styles.StatusError}`}>
                          <AlertCircleIcon size={12} />
                          <span>Not Found</span>
                        </span>
                      )}
                    </div>

                    {!isCheckingNode && nodeCheck && (
                      <div className={styles.RuntimeDetails}>
                        {nodeCheck.executablePath && (
                          <div className={styles.PathValue}>{nodeCheck.executablePath}</div>
                        )}
                        {!nodeReady && (
                          <p className={styles.RuntimeHint}>
                            {nodeCheck.error
                              ? nodeCheck.error
                              : nodeCheck.found
                                ? `Detected ${nodeCheck.version}; Node.js v22 or newer is required.`
                                : "Node.js >= 22 was not found on PATH."}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* @lnreader/cli + @lnreader/cli-browser check & install inside ~/.theia-reader/lnreader */}
                  <div
                    className={`${styles.RuntimeCard} ${!nodeReady ? styles.RuntimeCardDisabled : ""}`}
                  >
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>@lnreader/cli Packages</p>
                        <p className={styles.SettingRowSub}>
                          Installs <code className={styles.InlineCode}>@lnreader/cli</code> and{" "}
                          <code className={styles.InlineCode}>@lnreader/cli-browser</code> in{" "}
                          <code className={styles.InlineCode}>lnreader</code>.
                        </p>
                      </div>
                      {!nodeReady ? (
                        <span className={`${styles.StatusPill} ${styles.StatusMuted}`}>
                          <span>Requires Node &ge; 22</span>
                        </span>
                      ) : isCheckingCLI ? (
                        <span className={`${styles.StatusPill} ${styles.StatusMuted}`}>
                          <LoaderCircleIcon size={12} className="theia-spin" />
                          <span>Checking</span>
                        </span>
                      ) : cliCheck?.installed ? (
                        <span className={`${styles.StatusPill} ${styles.StatusOk}`}>
                          <CheckCircle2Icon size={12} />
                          <span>
                            {cliCheck.version
                              ? `cli v${cliCheck.version} • browser v${cliCheck.browserVersion || "?"}`
                              : "Installed"}
                          </span>
                        </span>
                      ) : (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => void handlePackageAction("install")}
                          disabled={isInstallingCLI || !nodeCheck?.npmPath}
                        >
                          {isInstallingCLI ? (
                            <>
                              <LoaderCircleIcon size={13} className="theia-spin" />
                              <span>Installing…</span>
                            </>
                          ) : (
                            <>
                              <DownloadIcon size={13} />
                              <span>Install Packages</span>
                            </>
                          )}
                        </Button>
                      )}
                    </div>

                    <div className={styles.RuntimeDetails}>
                      <div className={styles.PathValue}>
                        {cliCheck?.installDir || paths.lnreaderDir || "—"}
                      </div>
                      {nodeReady && cliCheck && !cliCheck.installed && missingPackages.length > 0 && (
                        <p className={styles.RuntimeHint}>
                          Missing: {missingPackages.join(", ")}
                        </p>
                      )}
                      {nodeReady && cliCheck?.installed && (
                        <div className={styles.RuntimeActionRow}>
                          <div className={styles.RuntimeStatusText}>
                            {updateCheck?.error ? (
                              <p className={styles.RuntimeError}>{updateCheck.error}</p>
                            ) : updateCheck?.updateAvailable ? (
                              <p className={styles.RuntimeUpdateText}>
                                Update available: {updateSummaryParts.join(", ")}
                              </p>
                            ) : updateCheck ? (
                              <p className={styles.RuntimeHint}>Both packages are up to date</p>
                            ) : (
                              <p className={styles.RuntimeHint}>
                                Check npm for newer releases.
                              </p>
                            )}
                          </div>
                          <div className={styles.RuntimeActions}>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleCheckLNReaderCLIUpdate()}
                              disabled={
                                isCheckingUpdate || isUpdatingCLI || !nodeCheck?.npmPath
                              }
                            >
                              {isCheckingUpdate ? (
                                <>
                                  <LoaderCircleIcon size={12} className="theia-spin" />
                                  <span>Checking…</span>
                                </>
                              ) : (
                                <>
                                  <RotateCcwIcon size={12} />
                                  <span>Check for Updates</span>
                                </>
                              )}
                            </Button>
                            {updateCheck?.updateAvailable && (
                              <Button
                                variant="primary"
                                size="sm"
                                onClick={() => void handlePackageAction("update")}
                                disabled={isUpdatingCLI || !nodeCheck?.npmPath}
                              >
                                {isUpdatingCLI ? (
                                  <>
                                    <LoaderCircleIcon size={13} className="theia-spin" />
                                    <span>Updating…</span>
                                  </>
                                ) : (
                                  <>
                                    <DownloadIcon size={13} />
                                    <span>Update</span>
                                  </>
                                )}
                              </Button>
                            )}
                          </div>
                        </div>
                      )}
                      {nodeReady && !nodeCheck?.npmPath && !cliCheck?.installed && (
                        <p className={styles.RuntimeHint}>
                          npm was not found on PATH alongside Node.js.
                        </p>
                      )}
                      {cliCheck?.error && <p className={styles.RuntimeError}>{cliCheck.error}</p>}
                      {installError && <p className={styles.RuntimeError}>{installError}</p>}
                    </div>
                  </div>

                  {/* Browser executable path for @lnreader/cli-browser auth (only when both packages installed) */}
                  {nodeReady && cliCheck?.installed && (
                    <div className={styles.RuntimeCard}>
                      <div className={styles.RuntimeCardHeader}>
                        <div>
                          <p className={styles.SettingRowTitle}>Authentication Browser Path</p>
                          <p className={styles.SettingRowSub}>
                            Optional Chromium browser executable for{" "}
                            <code className={styles.InlineCode}>--browser-path</code>.{" "}
                            {isWindows
                              ? "Defaults to Microsoft Edge (--browser msedge) when left empty."
                              : "Defaults to Google Chrome (--browser chrome) when left empty."}
                          </p>
                        </div>
                      </div>

                      <div className={styles.PathInputRow}>
                        <input
                          type="text"
                          className={styles.PathInput}
                          value={browserExecutablePath}
                          placeholder={
                            isWindows
                              ? "Default: Microsoft Edge (--browser msedge)"
                              : "Default: Google Chrome (--browser chrome)"
                          }
                          aria-label="Browser executable path"
                          onChange={(e) => {
                            setBrowserExecutablePath(e.target.value);
                            if (browserPathError) setBrowserPathError("");
                          }}
                          onBlur={() => void saveBrowserPath(browserExecutablePath)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void saveBrowserPath(browserExecutablePath);
                            }
                          }}
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleBrowseBrowserExecutable()}
                        >
                          <FolderOpenIcon size={12} />
                          <span>Browse…</span>
                        </Button>
                        {browserExecutablePath.trim() !== "" && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void saveBrowserPath("")}
                          >
                            <span>Clear</span>
                          </Button>
                        )}
                      </div>

                      {browserPathError && (
                        <p className={styles.RuntimeError}>{browserPathError}</p>
                      )}
                    </div>
                  )}

                  {/* Custom Plugin Repositories (only when both packages installed) */}
                  {nodeReady && cliCheck?.installed && (
                    <div className={styles.RuntimeCard}>
                      <div className={styles.RuntimeCardHeader}>
                        <div>
                          <p className={styles.SettingRowTitle}>Plugin Repositories</p>
                          <p className={styles.SettingRowSub}>
                            Manage <code className={styles.InlineCode}>plugins.min.json</code> index
                            URLs. Removing the last repository restores the default LNReader repo.
                          </p>
                        </div>
                      </div>

                      {isLoadingRepos ? (
                        <p className={styles.RuntimeHint}>Loading repositories…</p>
                      ) : pluginRepos.length > 0 ? (
                        <div className={styles.RepoList}>
                          {pluginRepos.map((repo) => (
                            <div key={repo} className={styles.RepoRow}>
                              <span className={styles.RepoUrl} title={repo}>
                                {repo}
                              </span>
                              <button
                                type="button"
                                className={styles.RepoRemoveBtn}
                                disabled={isSavingRepo}
                                onClick={() => void handleRemovePluginRepo(repo)}
                                title="Remove repository"
                                aria-label={`Remove repository ${repo}`}
                              >
                                <Trash2Icon size={13} />
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className={styles.RuntimeHint}>No custom repositories configured.</p>
                      )}

                      <div className={styles.PathInputRow}>
                        <input
                          type="url"
                          className={styles.PathInput}
                          value={newRepoUrl}
                          placeholder="https://…/plugins.min.json"
                          aria-label="New plugin repository URL"
                          disabled={isSavingRepo}
                          onChange={(e) => {
                            setNewRepoUrl(e.target.value);
                            if (repoError) setRepoError("");
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void handleAddPluginRepo();
                            }
                          }}
                        />
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={isSavingRepo || !newRepoUrl.trim()}
                          onClick={() => void handleAddPluginRepo()}
                        >
                          {isSavingRepo ? (
                            <LoaderCircleIcon size={12} className="theia-spin" />
                          ) : (
                            <PlusIcon size={12} />
                          )}
                          <span>Add</span>
                        </Button>
                      </div>

                      {repoError && <p className={styles.RuntimeError}>{repoError}</p>}
                    </div>
                  )}
                </div>
              </Tabs.Panel>

              <Tabs.Panel value="storage" className={styles.TabPanel}>
                <div className={styles.PanelHeader}>
                  <div>
                    <h4 className={styles.PanelTitle}>App Data Locations</h4>
                    <p className={styles.PanelDesc}>
                      All library metadata, books, covers, and settings are stored locally.
                    </p>
                  </div>
                </div>

                <div className={styles.PathList}>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Configuration ({configVersion || "0.1.0"})</div>
                    <div className={styles.PathValue}>{paths.configFile || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Library Database</div>
                    <div className={styles.PathValue}>{paths.dbPath || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Managed EPUB Files</div>
                    <div className={styles.PathValue}>{paths.booksDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Cover Thumbnails (.webp)</div>
                    <div className={styles.PathValue}>{paths.coversDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Online Sources (@lnreader/cli)</div>
                    <div className={styles.PathValue}>{paths.lnreaderDir || "—"}</div>
                  </div>
                </div>
              </Tabs.Panel>
            </div>
      </Tabs.Root>
    </Modal>
  );
}
