import { Tabs } from "@base-ui/react/tabs";
import { Dialogs, Events, System } from "@wailsio/runtime";
import {
  AlertCircleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  CheckIcon,
  CpuIcon,
  DownloadIcon,
  FolderOpenIcon,
  GlobeIcon,
  HardDriveIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  BookshelfService,
  ConfigService,
  FontService,
  LLMRuntimeService,
  OnlineSourcesService,
  TranslationService,
  TTSService,
  type LLMConfig,
  type LLMStatusResult,
  type LNReaderCLICheckResult,
  type LNReaderCLIUpdateResult,
  type NodeCheckResult,
  type SupportedTranslationLanguage,
  type TranslationConfig,
  type TranslationStatusResult,
  type TTSConfig,
  type TTSStatusResult,
} from "../../bindings/theia/internal/service";
import {
  formatFontFaceBadge,
  getCustomFontStack,
  toCustomFontValue,
  useCustomFonts,
} from "../hooks/use-custom-fonts";
import {
  DEFAULT_READING_APPEARANCE,
  normalizeReadingAppearance,
} from "../hooks/use-reading-appearance";
import { formatTTSVoiceLabel } from "../utils/dictionary-eligibility";
import {
  LOG_LEVEL_OPTIONS,
  logger,
  normalizeLogLevel,
  type LogLevelName,
} from "../utils/logger";
import {
  normalizeWebSearchEngine,
  WEB_SEARCH_ENGINES,
  type WebSearchEngine,
} from "../utils/web-search";
import { Button } from "./shared/button.component";
import { Modal } from "./shared/modal.component";
import {
  ReadingAppearanceControls,
  type ReadingAppearanceValue,
} from "./reading-appearance-controls.component";
import { ToggleSwitch } from "./shared/toggle-switch.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./settings-dialog.module.css";

export type SettingsTab = "general" | "reading" | "online" | "translation" | "storage";

interface TranslationDownloadProgressPayload {
  kind: string;
  active: boolean;
  downloaded: number;
  total: number;
  percent: number;
  message: string;
  error: string;
}

function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

const BACKEND_LABELS: Record<string, string> = {
  cpu: "CPU (Portable)",
  vulkan: "Vulkan GPU",
  cuda: "NVIDIA CUDA",
  metal: "Apple Metal",
  rocm: "AMD ROCm",
};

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
  const [webSearchEngine, setWebSearchEngine] = useState<WebSearchEngine>("google");
  const [logLevel, setLogLevel] = useState<LogLevelName>("info");
  const [configVersion, setConfigVersion] = useState("");
  const [paths, setPaths] = useState({
    configFile: "",
    dbPath: "",
    booksDir: "",
    coversDir: "",
    fontsDir: "",
    lnreaderDir: "",
    llmDir: "",
    logsDir: "",
  });
  const {
    customFonts,
    isImporting: isImportingFonts,
    importFonts,
    renameFontFamily,
    deleteFontFamily,
  } = useCustomFonts();
  const [fontStatusMessage, setFontStatusMessage] = useState("");
  const [fontError, setFontError] = useState("");
  const [editingFontId, setEditingFontId] = useState<string | null>(null);
  const [editingFontName, setEditingFontName] = useState("");
  const [busyFontId, setBusyFontId] = useState<string | null>(null);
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
  const [chapterPrefetchCount, setChapterPrefetchCount] = useState(1);
  const [pluginRepos, setPluginRepos] = useState<string[]>([]);
  const [isLoadingRepos, setIsLoadingRepos] = useState(false);
  const [newRepoUrl, setNewRepoUrl] = useState("");
  const [isSavingRepo, setIsSavingRepo] = useState(false);
  const [repoError, setRepoError] = useState("");

  // Shared Local AI (LLM Runtime + Translation + TTS) state
  const [llmStatus, setLLMStatus] = useState<LLMStatusResult | null>(null);
  const [translationStatus, setTranslationStatus] = useState<TranslationStatusResult | null>(null);
  const [ttsStatus, setTTSStatus] = useState<TTSStatusResult | null>(null);
  const [isCheckingTranslation, setIsCheckingTranslation] = useState(false);
  const [supportedLanguages, setSupportedLanguages] = useState<SupportedTranslationLanguage[]>([]);
  const [selectedBackend, setSelectedBackend] = useState("cpu");
  const [customModelPath, setCustomModelPath] = useState("");
  const [savedCustomModelPath, setSavedCustomModelPath] = useState("");
  const [customModelError, setCustomModelError] = useState("");
  const [customTTSModelPath, setCustomTTSModelPath] = useState("");
  const [savedCustomTTSModelPath, setSavedCustomTTSModelPath] = useState("");
  const [customTTSMMProjPath, setCustomTTSMMProjPath] = useState("");
  const [savedCustomTTSMMProjPath, setSavedCustomTTSMMProjPath] = useState("");
  const [customTTSError, setCustomTTSError] = useState("");
  const [isInstallingRuntime, setIsInstallingRuntime] = useState(false);
  const [isDownloadingModel, setIsDownloadingModel] = useState(false);
  const [isDeletingModel, setIsDeletingModel] = useState(false);
  const [isDownloadingTTS, setIsDownloadingTTS] = useState(false);
  const [isDeletingTTS, setIsDeletingTTS] = useState(false);
  const [translationError, setTranslationError] = useState("");
  const [ttsError, setTTSError] = useState("");
  const [downloadProgress, setDownloadProgress] =
    useState<TranslationDownloadProgressPayload | null>(null);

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

  const runTranslationCheck = useCallback(async () => {
    setIsCheckingTranslation(true);
    setTranslationError("");
    setTTSError("");
    try {
      const [llm, trStatus, nextTTS, langs] = await Promise.all([
        LLMRuntimeService.GetLLMStatus(),
        TranslationService.GetTranslationStatus(),
        TTSService.GetTTSStatus(),
        TranslationService.GetSupportedTranslationLanguages().catch(() => null),
      ]);
      setLLMStatus(llm);
      setTranslationStatus(trStatus);
      setTTSStatus(nextTTS);
      setSelectedBackend(llm.config.backend || llm.runtime.backend || "cpu");

      const nextCustom = trStatus.config.customModelPath ?? "";
      setCustomModelPath(nextCustom);
      setSavedCustomModelPath(nextCustom);
      setCustomModelError(trStatus.model.customModelError || "");

      const nextTTSModel = nextTTS.config.customModelPath ?? "";
      const nextTTSProj = nextTTS.config.customMmprojPath ?? "";
      setCustomTTSModelPath(nextTTSModel);
      setSavedCustomTTSModelPath(nextTTSModel);
      setCustomTTSMMProjPath(nextTTSProj);
      setSavedCustomTTSMMProjPath(nextTTSProj);
      setCustomTTSError(nextTTS.model.error || "");

      if (langs && langs.length > 0) {
        setSupportedLanguages(langs);
      }
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCheckingTranslation(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let unsub: (() => void) | undefined;
    try {
      unsub = Events.On("llm:download-progress", (ev) => {
        const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
        if (!raw || typeof raw !== "object") return;
        const p = raw as TranslationDownloadProgressPayload;
        if (!p.active && !p.error) {
          setDownloadProgress(null);
        } else {
          setDownloadProgress(p);
        }
      });
    } catch {
      // ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, [open]);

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
      ConfigService.GetLogsDir(),
      BookshelfService.GetDBPath(),
      BookshelfService.GetBooksDir(),
      BookshelfService.GetCoversDir(),
      FontService.GetFontsDir(),
      OnlineSourcesService.GetLNReaderDir(),
      LLMRuntimeService.GetLLMDir(),
    ])
      .then(([cfg, configFile, logsDir, dbPath, booksDir, coversDir, fontsDir, lnreaderDir, llmDir]) => {
        if (cancelled) return;
        setConfigVersion(cfg.version || "");
        if (cfg.readingAppearance) {
          setAppearance(normalizeReadingAppearance(cfg.readingAppearance, "paginated"));
        }
        setWebSearchEngine(normalizeWebSearchEngine(cfg.webSearchEngine));
        setLogLevel(normalizeLogLevel(cfg.logLevel));
        setPaths({ configFile, dbPath, booksDir, coversDir, fontsDir, lnreaderDir, llmDir, logsDir });
        setFontStatusMessage("");
        setFontError("");
        setEditingFontId(null);
        const nextBrowserPath = cfg.browserExecutablePath ?? "";
        setBrowserExecutablePath(nextBrowserPath);
        setSavedBrowserPath(nextBrowserPath);
        setBrowserPathError("");
        setChapterPrefetchCount(
          typeof cfg.chapterPrefetchCount === "number" ? cfg.chapterPrefetchCount : 1,
        );
      })
      .catch((err) => {
        logger.warn("settings", "Failed to load settings", err);
      });

    void runRuntimeChecks();
    void runTranslationCheck();

    return () => {
      cancelled = true;
      checkSeqRef.current += 1;
    };
  }, [open, initialTab, runRuntimeChecks, runTranslationCheck]);

  const handleAppearanceChange = (next: ReadingAppearanceValue) => {
    setAppearance(next);
    ConfigService.SetReadingAppearance(next).catch((err) => {
      logger.warn("settings", "Failed to save default reading appearance", err);
    });
  };

  const handleImportCustomFonts = async () => {
    setFontStatusMessage("");
    setFontError("");
    try {
      const res = await importFonts();
      if (!res) return;
      const parts: string[] = [];
      if (res.importedCount > 0) {
        parts.push(
          `Imported ${res.importedCount} font ${res.importedCount === 1 ? "file" : "files"}`,
        );
      }
      if (res.skippedCount > 0) {
        parts.push(`${res.skippedCount} already imported`);
      }
      if (parts.length > 0) {
        setFontStatusMessage(parts.join(" • "));
      }
      if (res.failedCount > 0) {
        const firstErr = res.items?.find((item) => item.error);
        setFontError(
          firstErr
            ? `${firstErr.fileName}: ${firstErr.error}`
            : `${res.failedCount} file(s) could not be imported.`,
        );
      }
    } catch (err) {
      setFontError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveRenameFont = async (familyId: string) => {
    const trimmed = editingFontName.trim();
    if (!trimmed) return;
    setBusyFontId(familyId);
    setFontError("");
    try {
      await renameFontFamily(familyId, trimmed);
      setEditingFontId(null);
      setEditingFontName("");
    } catch (err) {
      setFontError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyFontId(null);
    }
  };

  const handleDeleteCustomFont = async (familyId: string) => {
    setBusyFontId(familyId);
    setFontError("");
    setFontStatusMessage("");
    try {
      await deleteFontFamily(familyId);
      if (appearance.fontFamily === toCustomFontValue(familyId)) {
        setAppearance((prev) => ({ ...prev, fontFamily: "Literata" }));
      }
      if (editingFontId === familyId) {
        setEditingFontId(null);
        setEditingFontName("");
      }
    } catch (err) {
      setFontError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyFontId(null);
    }
  };

  const handleWebSearchEngineChange = (next: WebSearchEngine) => {
    setWebSearchEngine(next);
    ConfigService.SetWebSearchEngine(next).catch((err) => {
      logger.warn("settings", "Failed to save web search engine", err);
    });
  };

  const handleLogLevelChange = (next: LogLevelName) => {
    setLogLevel(next);
    ConfigService.SetLogLevel(next).catch((err) => {
      logger.warn("settings", "Failed to save log level", err);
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

  const handleChapterPrefetchChange = (nextCount: number) => {
    setChapterPrefetchCount(nextCount);
    ConfigService.SetChapterPrefetchCount(nextCount).catch((err) => {
      logger.warn("settings", "Failed to save chapter pre-fetch setting", err);
    });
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

  const updateLLMConfig = async (patch: Partial<LLMConfig>) => {
    const base: LLMConfig = llmStatus?.config ?? {
      backend: selectedBackend || "cpu",
      idleTimeoutMinutes: 5,
    };
    const next: LLMConfig = { ...base, ...patch };
    await ConfigService.SetLLMConfig(next);
    if (patch.idleTimeoutMinutes !== undefined) {
      await LLMRuntimeService.RefreshIdleTimers().catch(() => {});
    }
    await runTranslationCheck();
  };

  const updateTranslationConfig = async (patch: Partial<TranslationConfig>) => {
    const base: TranslationConfig = translationStatus?.config ?? {
      customModelPath: savedCustomModelPath,
      targetLanguage: "English",
      contextSize: 4096,
    };
    const next: TranslationConfig = { ...base, ...patch };
    await ConfigService.SetTranslationConfig(next);
    await runTranslationCheck();
  };

  const updateTTSConfig = async (patch: Partial<TTSConfig>) => {
    const base: TTSConfig = ttsStatus?.config ?? {
      customModelPath: savedCustomTTSModelPath,
      customMmprojPath: savedCustomTTSMMProjPath,
      voice: "",
      speed: 1.0,
      autoAdvance: true,
    };
    const next: TTSConfig = { ...base, ...patch };
    await ConfigService.SetTTSConfig(next);
    await runTranslationCheck();
  };

  const isAnyLLMDownloadActive = isInstallingRuntime || isDownloadingModel || isDownloadingTTS;

  const handleInstallTranslationRuntime = async (backend: string) => {
    if (isAnyLLMDownloadActive) return;
    setIsInstallingRuntime(true);
    setTranslationError("");
    setDownloadProgress({
      kind: "runtime",
      active: true,
      downloaded: 0,
      total: 0,
      percent: 0,
      message: `Downloading llama.cpp (${backend})…`,
      error: "",
    });
    try {
      await LLMRuntimeService.InstallRuntime(backend);
      await runTranslationCheck();
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
      await runTranslationCheck();
    } finally {
      setIsInstallingRuntime(false);
      setDownloadProgress(null);
    }
  };

  const handleDownloadTranslationModel = async () => {
    if (isAnyLLMDownloadActive) return;
    setIsDownloadingModel(true);
    setTranslationError("");
    setDownloadProgress({
      kind: "translation-model",
      active: true,
      downloaded: 0,
      total: translationStatus?.model.managedSizeBytes ?? 1348432160,
      percent: 0,
      message: "Starting Hy-MT3-1.8B-Q4_K_M.gguf download…",
      error: "",
    });
    try {
      await TranslationService.DownloadTranslationModel();
      await runTranslationCheck();
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
      await runTranslationCheck();
    } finally {
      setIsDownloadingModel(false);
      setDownloadProgress(null);
    }
  };

  const handleDeleteManagedModel = async () => {
    if (isDeletingModel || isAnyLLMDownloadActive) return;
    setIsDeletingModel(true);
    setTranslationError("");
    try {
      await TranslationService.DeleteManagedTranslationModel();
      await runTranslationCheck();
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsDeletingModel(false);
    }
  };

  const handleDownloadTTSModel = async () => {
    if (isAnyLLMDownloadActive) return;
    setIsDownloadingTTS(true);
    setTTSError("");
    setDownloadProgress({
      kind: "tts-model",
      active: true,
      downloaded: 0,
      total: ttsStatus?.model.managedSizeBytes ?? 270230752,
      percent: 0,
      message: "Starting Kokoro-82M download…",
      error: "",
    });
    try {
      await TTSService.DownloadTTSModel();
      await runTranslationCheck();
    } catch (err) {
      setTTSError(err instanceof Error ? err.message : String(err));
      await runTranslationCheck();
    } finally {
      setIsDownloadingTTS(false);
      setDownloadProgress(null);
    }
  };

  const handleDeleteManagedTTSModel = async () => {
    if (isDeletingTTS || isAnyLLMDownloadActive) return;
    setIsDeletingTTS(true);
    setTTSError("");
    try {
      await TTSService.DeleteManagedTTSModel();
      await runTranslationCheck();
    } catch (err) {
      setTTSError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsDeletingTTS(false);
    }
  };

  const saveCustomModelPath = async (rawPath: string) => {
    const trimmed = rawPath.trim();
    setCustomModelPath(trimmed);
    if (trimmed === savedCustomModelPath && !customModelError) return;
    setCustomModelError("");
    try {
      if (trimmed !== "") {
        const validation = await LLMRuntimeService.ValidateCustomGGUFPath(trimmed);
        if (!validation.valid) {
          setCustomModelError(validation.error || "Invalid GGUF model file.");
        }
      }
      await updateTranslationConfig({ customModelPath: trimmed });
      setSavedCustomModelPath(trimmed);
    } catch (err) {
      setCustomModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseCustomModel = async () => {
    try {
      const selected = await Dialogs.OpenFile({
        Title: "Select GGUF Translation Model",
        CanChooseFiles: true,
        AllowsMultipleSelection: false,
        Filters: [{ DisplayName: "GGUF Models", Pattern: "*.gguf" }],
      });
      if (typeof selected === "string" && selected.trim()) {
        await saveCustomModelPath(selected);
      }
    } catch (err) {
      setCustomModelError(err instanceof Error ? err.message : String(err));
    }
  };

  const saveCustomTTSPaths = async (rawModel: string, rawMMProj: string) => {
    const nextModel = rawModel.trim();
    const nextProj = rawMMProj.trim();
    setCustomTTSModelPath(nextModel);
    setCustomTTSMMProjPath(nextProj);
    if (
      nextModel === savedCustomTTSModelPath &&
      nextProj === savedCustomTTSMMProjPath &&
      !customTTSError
    ) {
      return;
    }
    setCustomTTSError("");
    try {
      await updateTTSConfig({
        customModelPath: nextModel,
        customMmprojPath: nextProj,
      });
      setSavedCustomTTSModelPath(nextModel);
      setSavedCustomTTSMMProjPath(nextProj);
    } catch (err) {
      setCustomTTSError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseCustomTTSFile = async (which: "model" | "mmproj") => {
    try {
      const selected = await Dialogs.OpenFile({
        Title: which === "model" ? "Select TTS Backbone GGUF Model" : "Select TTS mmproj Projector GGUF",
        CanChooseFiles: true,
        AllowsMultipleSelection: false,
        Filters: [{ DisplayName: "GGUF Models", Pattern: "*.gguf" }],
      });
      if (typeof selected === "string" && selected.trim()) {
        if (which === "model") {
          await saveCustomTTSPaths(selected, customTTSMMProjPath);
        } else {
          await saveCustomTTSPaths(customTTSModelPath, selected);
        }
      }
    } catch (err) {
      setCustomTTSError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUnloadAllModels = async () => {
    try {
      await LLMRuntimeService.UnloadAllModels();
      await runTranslationCheck();
    } catch (err) {
      setTranslationError(err instanceof Error ? err.message : String(err));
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
              <Tabs.Tab value="translation" className={styles.TabTrigger}>
                <CpuIcon size={14} />
                <span>Local AI</span>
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

                <div className={styles.RuntimeStack}>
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

                  <div className={styles.SettingRow}>
                    <div>
                      <p className={styles.SettingRowTitle}>Web Search Engine</p>
                      <p className={styles.SettingRowSub}>
                        Engine opened when using &ldquo;Search Web&rdquo; from reader text selection.
                      </p>
                    </div>
                    <select
                      className={styles.CompactSelect}
                      aria-label="Web search engine"
                      value={webSearchEngine}
                      onChange={(e) =>
                        handleWebSearchEngineChange(normalizeWebSearchEngine(e.target.value))
                      }
                    >
                      {WEB_SEARCH_ENGINES.map((engine) => (
                        <option key={engine.id} value={engine.id}>
                          {engine.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className={styles.SettingRow}>
                    <div>
                      <p className={styles.SettingRowTitle}>Log Level</p>
                      <p className={styles.SettingRowSub}>
                        Controls verbosity written to <code className={styles.InlineCode}>theia.log</code> (applies immediately).
                      </p>
                    </div>
                    <select
                      className={styles.CompactSelect}
                      aria-label="Log level"
                      value={logLevel}
                      onChange={(e) =>
                        handleLogLevelChange(normalizeLogLevel(e.target.value))
                      }
                    >
                      {LOG_LEVEL_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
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

                <div className={styles.CustomFontsSection}>
                  <div className={styles.RuntimeCard}>
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>Custom Fonts (.ttf, .otf)</p>
                        <p className={styles.SettingRowSub}>
                          Copied into ~/.theia-reader/fonts and grouped automatically by font family.
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void handleImportCustomFonts()}
                        disabled={isImportingFonts}
                      >
                        {isImportingFonts ? (
                          <LoaderCircleIcon size={12} className="theia-spin" />
                        ) : (
                          <PlusIcon size={12} />
                        )}
                        <span>{isImportingFonts ? "Importing…" : "Import Fonts"}</span>
                      </Button>
                    </div>

                    {fontStatusMessage && (
                      <p className={styles.RuntimeUpdateText}>{fontStatusMessage}</p>
                    )}
                    {fontError && <p className={styles.RuntimeError}>{fontError}</p>}

                    {customFonts.length === 0 ? (
                      <p className={styles.RuntimeHint}>
                        No custom fonts installed yet. Select one or more Regular, Italic, or Bold
                        .ttf / .otf files to add a typeface.
                      </p>
                    ) : (
                      <div className={styles.CustomFontList}>
                        {customFonts.map((fam) => {
                          const fontVal = toCustomFontValue(fam.id);
                          const isDefault = appearance.fontFamily === fontVal;
                          const isEditing = editingFontId === fam.id;
                          const isBusy = busyFontId === fam.id;
                          const faces = fam.faces ?? [];
                          const totalSize = faces.reduce((sum, f) => sum + (f.sizeBytes || 0), 0);

                          return (
                            <div key={fam.id} className={styles.CustomFontItem}>
                              <div className={styles.CustomFontMain}>
                                {isEditing ? (
                                  <div className={styles.FontRenameRow}>
                                    <input
                                      type="text"
                                      className={styles.FontRenameInput}
                                      value={editingFontName}
                                      onChange={(e) => setEditingFontName(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          void handleSaveRenameFont(fam.id);
                                        } else if (e.key === "Escape") {
                                          setEditingFontId(null);
                                          setEditingFontName("");
                                        }
                                      }}
                                      aria-label="Rename custom font family"
                                      autoFocus
                                    />
                                    <Button
                                      variant="primary"
                                      size="sm"
                                      disabled={isBusy || !editingFontName.trim()}
                                      onClick={() => void handleSaveRenameFont(fam.id)}
                                    >
                                      <CheckIcon size={12} />
                                    </Button>
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      disabled={isBusy}
                                      onClick={() => {
                                        setEditingFontId(null);
                                        setEditingFontName("");
                                      }}
                                    >
                                      <XIcon size={12} />
                                    </Button>
                                  </div>
                                ) : (
                                  <div className={styles.CustomFontTitleRow}>
                                    <span
                                      className={styles.CustomFontName}
                                      style={{ fontFamily: getCustomFontStack(fam) }}
                                    >
                                      {fam.name}
                                    </span>
                                    {isDefault && (
                                      <span className={`${styles.StatusPill} ${styles.StatusOk}`}>
                                        Default
                                      </span>
                                    )}
                                  </div>
                                )}

                                <p
                                  className={styles.CustomFontPreview}
                                  style={{ fontFamily: getCustomFontStack(fam) }}
                                >
                                  The quick brown fox jumps over the lazy dog.
                                </p>

                                <div className={styles.CustomFontMeta}>
                                  {faces.map((face) => (
                                    <span key={face.id} className={styles.FontFaceTag}>
                                      {formatFontFaceBadge(face.weight, face.style)}
                                    </span>
                                  ))}
                                  {totalSize > 0 && (
                                    <span className={styles.FontSizeMeta}>
                                      {formatByteSize(totalSize)}
                                    </span>
                                  )}
                                </div>
                              </div>

                              {!isEditing && (
                                <div className={styles.CustomFontActions}>
                                  {!isDefault && (
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      disabled={isBusy}
                                      onClick={() =>
                                        handleAppearanceChange({ ...appearance, fontFamily: fontVal })
                                      }
                                    >
                                      Use
                                    </Button>
                                  )}
                                  <Tooltip content="Rename font family">
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      disabled={isBusy}
                                      aria-label={`Rename ${fam.name}`}
                                      onClick={() => {
                                        setEditingFontId(fam.id);
                                        setEditingFontName(fam.name);
                                      }}
                                    >
                                      <PencilIcon size={12} />
                                    </Button>
                                  </Tooltip>
                                  <Tooltip content="Remove custom font">
                                    <Button
                                      variant="secondary"
                                      size="sm"
                                      disabled={isBusy}
                                      aria-label={`Delete ${fam.name}`}
                                      onClick={() => void handleDeleteCustomFont(fam.id)}
                                    >
                                      <Trash2Icon size={12} />
                                    </Button>
                                  </Tooltip>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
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

                  {/* Chapter Pre-fetch (Lookahead) */}
                  <div className={styles.RuntimeCard}>
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>Chapter Pre-fetch</p>
                        <p className={styles.SettingRowSub}>
                          Automatically download upcoming chapters in the background while reading
                          an online novel.
                        </p>
                      </div>
                    </div>

                    <div
                      className={styles.PrefetchPresetGroup}
                      role="radiogroup"
                      aria-label="Chapter pre-fetch lookahead"
                    >
                      {(
                        [
                          { value: 0, label: "Off" },
                          { value: 1, label: "1 chapter" },
                          { value: 2, label: "2 chapters" },
                          { value: 3, label: "3 chapters" },
                          { value: 5, label: "5 chapters" },
                        ] as const
                      ).map((opt) => {
                        const active = chapterPrefetchCount === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            className={`${styles.PrefetchPresetBtn} ${
                              active ? styles.PrefetchPresetBtnActive : ""
                            }`}
                            onClick={() => handleChapterPrefetchChange(opt.value)}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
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
                              <Tooltip content={repo}>
                                <span className={styles.RepoUrl}>
                                  {repo}
                                </span>
                              </Tooltip>
                              <Tooltip content="Remove repository">
                                <button
                                  type="button"
                                  className={styles.RepoRemoveBtn}
                                  disabled={isSavingRepo}
                                  onClick={() => void handleRemovePluginRepo(repo)}
                                  aria-label={`Remove repository ${repo}`}
                                >
                                  <Trash2Icon size={13} />
                                </button>
                              </Tooltip>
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

              <Tabs.Panel value="translation" className={styles.TabPanel}>
                <div className={styles.PanelHeader}>
                  <div>
                    <h4 className={styles.PanelTitle}>Local AI (Translation &amp; Read Aloud)</h4>
                    <p className={styles.PanelDesc}>
                      Offline chapter translation and Read Aloud TTS powered by a shared{" "}
                      <code className={styles.InlineCode}>yzma</code> (<code className={styles.InlineCode}>llama.cpp</code>) runtime.
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void runTranslationCheck()}
                    disabled={isCheckingTranslation || isAnyLLMDownloadActive}
                  >
                    <RotateCcwIcon size={12} />
                    <span>Re-check</span>
                  </Button>
                </div>

                <div className={styles.RuntimeStack}>
                  {/* Card 1: Shared llama.cpp Runtime */}
                  <div className={styles.RuntimeCard}>
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>Shared llama.cpp Runtime (yzma)</p>
                        <p className={styles.SettingRowSub}>
                          Shared <code className={styles.InlineCode}>libllama</code> +{" "}
                          <code className={styles.InlineCode}>libmtmd</code> library used by both Translation and Read Aloud.
                        </p>
                      </div>
                      {isCheckingTranslation && !llmStatus ? (
                        <span className={`${styles.StatusPill} ${styles.StatusMuted}`}>
                          <LoaderCircleIcon size={12} className="theia-spin" />
                          <span>Checking</span>
                        </span>
                      ) : llmStatus?.runtime.installed ? (
                        <span className={`${styles.StatusPill} ${styles.StatusOk}`}>
                          <CheckCircle2Icon size={12} />
                          <span>
                            {llmStatus.runtime.version
                              ? `${llmStatus.runtime.version} • ${llmStatus.runtime.backend}`
                              : "Ready"}
                          </span>
                        </span>
                      ) : (
                        <span className={`${styles.StatusPill} ${styles.StatusError}`}>
                          <AlertCircleIcon size={12} />
                          <span>Not Installed</span>
                        </span>
                      )}
                    </div>

                    <div className={styles.RuntimeDetails}>
                      <div className={styles.PathValue}>
                        {llmStatus?.runtime.libDir || paths.llmDir || "—"}
                      </div>

                      <div className={styles.RuntimeActionRow}>
                        <div className={styles.SelectInlineGroup}>
                          <label className={styles.InlineLabel} htmlFor="translation-backend-select">
                            Backend
                          </label>
                          <select
                            id="translation-backend-select"
                            className={styles.CompactSelect}
                            value={selectedBackend}
                            disabled={isAnyLLMDownloadActive}
                            onChange={(e) => setSelectedBackend(e.target.value)}
                          >
                            {(llmStatus?.runtime.availableBackends ?? ["cpu"]).map((b) => (
                              <option key={b} value={b}>
                                {BACKEND_LABELS[b] || b.toUpperCase()}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className={styles.SelectInlineGroup}>
                          <label className={styles.InlineLabel} htmlFor="llm-idle-select">
                            Auto-Unload
                          </label>
                          <select
                            id="llm-idle-select"
                            className={styles.CompactSelect}
                            value={llmStatus?.config.idleTimeoutMinutes ?? 5}
                            onChange={(e) =>
                              void updateLLMConfig({
                                idleTimeoutMinutes: Number(e.target.value),
                              })
                            }
                          >
                            <option value={1}>1 min</option>
                            <option value={5}>5 min</option>
                            <option value={15}>15 min</option>
                            <option value={30}>30 min</option>
                            <option value={60}>60 min</option>
                            <option value={-1}>Never</option>
                          </select>
                        </div>

                        <div className={styles.RuntimeActions}>
                          {llmStatus?.modelLoaded && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void handleUnloadAllModels()}
                            >
                              <span>Unload RAM</span>
                            </Button>
                          )}
                          {isInstallingRuntime ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void LLMRuntimeService.CancelDownload()}
                            >
                              <SquareIcon size={11} />
                              <span>Cancel</span>
                            </Button>
                          ) : (
                            <Button
                              variant={
                                !llmStatus?.runtime.installed ||
                                !llmStatus.runtime.supportsAudioGen ||
                                llmStatus.runtime.backend !== selectedBackend
                                  ? "primary"
                                  : "secondary"
                              }
                              size="sm"
                              disabled={isDownloadingModel || isDownloadingTTS}
                              onClick={() => void handleInstallTranslationRuntime(selectedBackend)}
                            >
                              <DownloadIcon size={13} />
                              <span>
                                {!llmStatus?.runtime.installed
                                  ? "Download Runtime"
                                  : !llmStatus.runtime.supportsAudioGen
                                    ? "Update Runtime"
                                    : llmStatus.runtime.backend !== selectedBackend
                                      ? `Switch to ${selectedBackend.toUpperCase()}`
                                      : "Reinstall"}
                              </span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {isInstallingRuntime && downloadProgress?.kind === "runtime" && (
                        <div className={styles.DownloadProgressBox}>
                          <div className={styles.DownloadProgressMeta}>
                            <span>{downloadProgress.message || "Downloading runtime…"}</span>
                            {downloadProgress.total > 0 && (
                              <span>
                                {downloadProgress.percent}% ({formatByteSize(downloadProgress.downloaded)} /{" "}
                                {formatByteSize(downloadProgress.total)})
                              </span>
                            )}
                          </div>
                          <div className={styles.DownloadProgressTrack}>
                            <div
                              className={styles.DownloadProgressFill}
                              style={{ width: `${Math.max(4, downloadProgress.percent)}%` }}
                            />
                          </div>
                        </div>
                      )}
                      {llmStatus?.runtime.error && (
                        <p className={styles.RuntimeError}>{llmStatus.runtime.error}</p>
                      )}
                    </div>
                  </div>

                  {/* Card 2: Translation Model (Managed Q4_K_M + Custom User GGUF + Defaults) */}
                  <div className={styles.RuntimeCard}>
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>Translation Model (GGUF)</p>
                        <p className={styles.SettingRowSub}>
                          <code className={styles.InlineCode}>Hy-MT3-1.8B-Q4_K_M.gguf</code> (~1.26 GB)
                          in <code className={styles.InlineCode}>llm/models/translation/</code> or your own local GGUF.
                        </p>
                      </div>
                      {isCheckingTranslation && !translationStatus ? (
                        <span className={`${styles.StatusPill} ${styles.StatusMuted}`}>
                          <LoaderCircleIcon size={12} className="theia-spin" />
                          <span>Checking</span>
                        </span>
                      ) : translationStatus?.model.ready ? (
                        <span className={`${styles.StatusPill} ${styles.StatusOk}`}>
                          <CheckCircle2Icon size={12} />
                          <span>
                            {translationStatus.model.source === "custom"
                              ? "Custom GGUF"
                              : "Hy-MT3 Q4_K_M"}
                          </span>
                        </span>
                      ) : translationStatus?.model.customModelPath ? (
                        <span className={`${styles.StatusPill} ${styles.StatusWarn}`}>
                          <AlertCircleIcon size={12} />
                          <span>Invalid Model</span>
                        </span>
                      ) : (
                        <span className={`${styles.StatusPill} ${styles.StatusError}`}>
                          <AlertCircleIcon size={12} />
                          <span>Not Installed</span>
                        </span>
                      )}
                    </div>

                    <div className={styles.RuntimeDetails}>
                      <div className={styles.RuntimeActionRow}>
                        <div className={styles.RuntimeStatusText}>
                          <p className={styles.RuntimeHint}>
                            <strong>Managed model:</strong>{" "}
                            {translationStatus?.model.managedInstalled
                              ? `Hy-MT3-1.8B-Q4_K_M.gguf (${formatByteSize(
                                  translationStatus.model.managedSizeBytes,
                                )})`
                              : "Hy-MT3-1.8B-Q4_K_M.gguf (~1.26 GB, 102 languages)"}
                          </p>
                        </div>
                        <div className={styles.RuntimeActions}>
                          {isDownloadingModel ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void LLMRuntimeService.CancelDownload()}
                            >
                              <SquareIcon size={11} />
                              <span>Cancel</span>
                            </Button>
                          ) : translationStatus?.model.managedInstalled ? (
                            <Button
                              variant="danger-outline"
                              size="sm"
                              disabled={isDeletingModel || isAnyLLMDownloadActive}
                              onClick={() => void handleDeleteManagedModel()}
                            >
                              <Trash2Icon size={12} />
                              <span>{isDeletingModel ? "Removing…" : "Remove"}</span>
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={isAnyLLMDownloadActive}
                              onClick={() => void handleDownloadTranslationModel()}
                            >
                              <DownloadIcon size={13} />
                              <span>Download Model</span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {isDownloadingModel && downloadProgress?.kind === "translation-model" && (
                        <div className={styles.DownloadProgressBox}>
                          <div className={styles.DownloadProgressMeta}>
                            <span>{downloadProgress.message || "Downloading model…"}</span>
                            {downloadProgress.total > 0 && (
                              <span>
                                {downloadProgress.percent}% ({formatByteSize(downloadProgress.downloaded)} /{" "}
                                {formatByteSize(downloadProgress.total)})
                              </span>
                            )}
                          </div>
                          <div className={styles.DownloadProgressTrack}>
                            <div
                              className={styles.DownloadProgressFill}
                              style={{ width: `${Math.max(2, downloadProgress.percent)}%` }}
                            />
                          </div>
                        </div>
                      )}

                      <div className={styles.CustomModelSection}>
                        <p className={styles.InlineLabel}>Custom Local GGUF Model (optional override)</p>
                        <div className={styles.PathInputRow}>
                          <input
                            type="text"
                            className={styles.PathInput}
                            value={customModelPath}
                            placeholder="Leave empty to use managed Hy-MT3-1.8B-Q4_K_M.gguf"
                            aria-label="Custom GGUF model path"
                            onChange={(e) => {
                              setCustomModelPath(e.target.value);
                              if (customModelError) setCustomModelError("");
                            }}
                            onBlur={() => void saveCustomModelPath(customModelPath)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void saveCustomModelPath(customModelPath);
                              }
                            }}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleBrowseCustomModel()}
                          >
                            <FolderOpenIcon size={12} />
                            <span>Browse…</span>
                          </Button>
                          {customModelPath.trim() !== "" && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void saveCustomModelPath("")}
                            >
                              <span>Clear</span>
                            </Button>
                          )}
                        </div>
                        {customModelError ? (
                          <p className={styles.RuntimeError}>{customModelError}</p>
                        ) : translationStatus?.model.source === "custom" ? (
                          <p className={styles.RuntimeHint}>
                            Active custom model: {translationStatus.model.modelName} (
                            {formatByteSize(translationStatus.model.sizeBytes)})
                          </p>
                        ) : null}
                      </div>

                      <div className={styles.DefaultsRow}>
                        <div className={styles.SelectInlineGroup}>
                          <label className={styles.InlineLabel} htmlFor="translation-lang-select">
                            Default Target Language
                          </label>
                          <select
                            id="translation-lang-select"
                            className={styles.CompactSelect}
                            value={translationStatus?.config.targetLanguage || "English"}
                            onChange={(e) =>
                              void updateTranslationConfig({ targetLanguage: e.target.value })
                            }
                          >
                            {(supportedLanguages.length > 0
                              ? supportedLanguages
                              : [{ code: "en", name: "English", chineseName: "英语" }]
                            ).map((lang) => (
                              <option key={lang.code} value={lang.name}>
                                {lang.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className={styles.SelectInlineGroup}>
                          <label className={styles.InlineLabel} htmlFor="translation-ctx-select">
                            Context Size
                          </label>
                          <select
                            id="translation-ctx-select"
                            className={styles.CompactSelect}
                            value={translationStatus?.config.contextSize || 4096}
                            onChange={(e) =>
                              void updateTranslationConfig({ contextSize: Number(e.target.value) })
                            }
                          >
                            <option value={2048}>2048 tokens</option>
                            <option value={4096}>4096 tokens (Recommended)</option>
                            <option value={8192}>8192 tokens</option>
                          </select>
                        </div>
                      </div>

                      {translationError && <p className={styles.RuntimeError}>{translationError}</p>}
                    </div>
                  </div>

                  {/* Card 3: Read Aloud (TTS) Model (ggml-org/Kokoro-82M-GGUF + Custom GGUF pair) */}
                  <div className={styles.RuntimeCard}>
                    <div className={styles.RuntimeCardHeader}>
                      <div>
                        <p className={styles.SettingRowTitle}>Read Aloud / TTS Model (GGUF + mmproj)</p>
                        <p className={styles.SettingRowSub}>
                          <code className={styles.InlineCode}>ggml-org/Kokoro-82M-GGUF</code> (~258 MB, English)
                          in <code className={styles.InlineCode}>llm/models/tts/</code> or your own TTS GGUF pair.
                        </p>
                      </div>
                      {isCheckingTranslation && !ttsStatus ? (
                        <span className={`${styles.StatusPill} ${styles.StatusMuted}`}>
                          <LoaderCircleIcon size={12} className="theia-spin" />
                          <span>Checking</span>
                        </span>
                      ) : ttsStatus?.model.ready ? (
                        <span className={`${styles.StatusPill} ${styles.StatusOk}`}>
                          <CheckCircle2Icon size={12} />
                          <span>
                            {ttsStatus.model.source === "custom" ? "Custom TTS" : "Kokoro-82M"}
                          </span>
                        </span>
                      ) : ttsStatus?.model.customModelPath || ttsStatus?.model.customMmprojPath ? (
                        <span className={`${styles.StatusPill} ${styles.StatusWarn}`}>
                          <AlertCircleIcon size={12} />
                          <span>Invalid Pair</span>
                        </span>
                      ) : (
                        <span className={`${styles.StatusPill} ${styles.StatusError}`}>
                          <AlertCircleIcon size={12} />
                          <span>Not Installed</span>
                        </span>
                      )}
                    </div>

                    <div className={styles.RuntimeDetails}>
                      <div className={styles.RuntimeActionRow}>
                        <div className={styles.RuntimeStatusText}>
                          <p className={styles.RuntimeHint}>
                            <strong>Managed pair:</strong>{" "}
                            {ttsStatus?.model.managedInstalled
                              ? `Kokoro-82M (${formatByteSize(ttsStatus.model.managedSizeBytes)})`
                              : "Kokoro-82M-F32.gguf + mmproj-Kokoro-82M-F16.gguf (~258 MB)"}
                          </p>
                        </div>
                        <div className={styles.RuntimeActions}>
                          {isDownloadingTTS ? (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void LLMRuntimeService.CancelDownload()}
                            >
                              <SquareIcon size={11} />
                              <span>Cancel</span>
                            </Button>
                          ) : ttsStatus?.model.managedInstalled ? (
                            <Button
                              variant="danger-outline"
                              size="sm"
                              disabled={isDeletingTTS || isAnyLLMDownloadActive}
                              onClick={() => void handleDeleteManagedTTSModel()}
                            >
                              <Trash2Icon size={12} />
                              <span>{isDeletingTTS ? "Removing…" : "Remove"}</span>
                            </Button>
                          ) : (
                            <Button
                              variant="primary"
                              size="sm"
                              disabled={isAnyLLMDownloadActive}
                              onClick={() => void handleDownloadTTSModel()}
                            >
                              <DownloadIcon size={13} />
                              <span>Download Kokoro-82M</span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {isDownloadingTTS && downloadProgress?.kind === "tts-model" && (
                        <div className={styles.DownloadProgressBox}>
                          <div className={styles.DownloadProgressMeta}>
                            <span>{downloadProgress.message || "Downloading TTS model…"}</span>
                            {downloadProgress.total > 0 && (
                              <span>
                                {downloadProgress.percent}% ({formatByteSize(downloadProgress.downloaded)} /{" "}
                                {formatByteSize(downloadProgress.total)})
                              </span>
                            )}
                          </div>
                          <div className={styles.DownloadProgressTrack}>
                            <div
                              className={styles.DownloadProgressFill}
                              style={{ width: `${Math.max(2, downloadProgress.percent)}%` }}
                            />
                          </div>
                        </div>
                      )}

                      <div className={styles.CustomModelSection}>
                        <p className={styles.InlineLabel}>Custom TTS Backbone &amp; Projector GGUF (optional override)</p>
                        <div className={styles.PathInputRow}>
                          <input
                            type="text"
                            className={styles.PathInput}
                            value={customTTSModelPath}
                            placeholder="Backbone .gguf (leave empty for managed Kokoro-82M)"
                            aria-label="Custom TTS backbone GGUF path"
                            onChange={(e) => {
                              setCustomTTSModelPath(e.target.value);
                              if (customTTSError) setCustomTTSError("");
                            }}
                            onBlur={() => void saveCustomTTSPaths(customTTSModelPath, customTTSMMProjPath)}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleBrowseCustomTTSFile("model")}
                          >
                            <FolderOpenIcon size={12} />
                            <span>Model…</span>
                          </Button>
                        </div>
                        <div className={styles.PathInputRow}>
                          <input
                            type="text"
                            className={styles.PathInput}
                            value={customTTSMMProjPath}
                            placeholder="Audio projector mmproj-*.gguf"
                            aria-label="Custom TTS mmproj GGUF path"
                            onChange={(e) => {
                              setCustomTTSMMProjPath(e.target.value);
                              if (customTTSError) setCustomTTSError("");
                            }}
                            onBlur={() => void saveCustomTTSPaths(customTTSModelPath, customTTSMMProjPath)}
                          />
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleBrowseCustomTTSFile("mmproj")}
                          >
                            <FolderOpenIcon size={12} />
                            <span>mmproj…</span>
                          </Button>
                          {(customTTSModelPath.trim() !== "" || customTTSMMProjPath.trim() !== "") && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => void saveCustomTTSPaths("", "")}
                            >
                              <span>Clear</span>
                            </Button>
                          )}
                        </div>
                        {customTTSError && <p className={styles.RuntimeError}>{customTTSError}</p>}
                      </div>

                      <div className={styles.DefaultsRow}>
                        <div className={styles.SelectInlineGroup}>
                          <label className={styles.InlineLabel} htmlFor="tts-speed-select">
                            Playback Speed
                          </label>
                          <select
                            id="tts-speed-select"
                            className={styles.CompactSelect}
                            value={ttsStatus?.config.speed ?? 1.0}
                            onChange={(e) =>
                              void updateTTSConfig({ speed: Number(e.target.value) })
                            }
                          >
                            <option value={0.75}>0.75×</option>
                            <option value={0.9}>0.9×</option>
                            <option value={1}>1.0× (Normal)</option>
                            <option value={1.15}>1.15×</option>
                            <option value={1.25}>1.25×</option>
                            <option value={1.5}>1.5×</option>
                            <option value={1.75}>1.75×</option>
                            <option value={2}>2.0×</option>
                          </select>
                        </div>

                        {ttsStatus && ttsStatus.voices && ttsStatus.voices.length > 0 && (
                          <div className={styles.SelectInlineGroup}>
                            <label className={styles.InlineLabel} htmlFor="tts-voice-select">
                              Voice
                            </label>
                            <select
                              id="tts-voice-select"
                              className={styles.CompactSelect}
                              value={ttsStatus.config.voice || ttsStatus.voices[0]}
                              onChange={(e) => void updateTTSConfig({ voice: e.target.value })}
                            >
                              {ttsStatus.voices.map((v) => (
                                <option key={v} value={v}>
                                  {formatTTSVoiceLabel(v)}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}

                        <div className={styles.SelectInlineGroup}>
                          <label className={styles.InlineLabel}>Auto-Advance</label>
                          <ToggleSwitch
                            checked={ttsStatus?.config.autoAdvance ?? true}
                            onCheckedChange={(checked) =>
                              void updateTTSConfig({ autoAdvance: checked })
                            }
                            ariaLabel="Auto-advance Read Aloud across chapters"
                          />
                        </div>
                      </div>

                      {ttsError && <p className={styles.RuntimeError}>{ttsError}</p>}
                    </div>
                  </div>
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
                    <div className={styles.PathLabel}>Managed Book Files</div>
                    <div className={styles.PathValue}>{paths.booksDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Cover Thumbnails (.webp)</div>
                    <div className={styles.PathValue}>{paths.coversDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Custom Fonts (.ttf, .otf)</div>
                    <div className={styles.PathValue}>{paths.fontsDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Online Sources (@lnreader/cli)</div>
                    <div className={styles.PathValue}>{paths.lnreaderDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Local AI (yzma Runtime &amp; GGUF Models)</div>
                    <div className={styles.PathValue}>{paths.llmDir || "—"}</div>
                  </div>
                  <div className={styles.PathCard}>
                    <div className={styles.PathLabel}>Log Files (theia.log)</div>
                    <div className={styles.PathValue}>{paths.logsDir || "—"}</div>
                  </div>
                </div>
              </Tabs.Panel>
            </div>
      </Tabs.Root>
    </Modal>
  );
}
