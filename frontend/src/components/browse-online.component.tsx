import { Dialog } from "@base-ui/react/dialog";
import {
  AlertCircleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  FlameIcon,
  GlobeIcon,
  LoaderCircleIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SettingsIcon,
  ShieldAlertIcon,
  StarIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  OnlineSourcesService,
  type LNReaderCLICheckResult,
  type NodeCheckResult,
  type OnlineNovelDetail,
  type OnlineNovelSummary,
  type OnlinePlugin,
} from "../../bindings/theia/internal/service";
import type { Bookshelf, OnlineSourceBook } from "./bookshelf.types";
import styles from "./browse-online.module.css";

const COVER_PALETTE = [
  "#2b3a42",
  "#72351f",
  "#5a4000",
  "#5e2235",
  "#1c3b47",
  "#6b2424",
  "#374b41",
  "#4a3832",
  "#8c4a32",
  "#36443c",
];

type BrowseMode = "popular" | "latest" | "search";

function coverBgFromKey(key: string): string {
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) | 0;
  }
  return COVER_PALETTE[Math.abs(hash) % COVER_PALETTE.length];
}

function novelKey(pluginId: string, path: string): string {
  return `${pluginId}::${path}`;
}

function parseGenres(genres: string): string[] {
  if (!genres) return [];
  return genres
    .split(",")
    .map((g) => g.trim())
    .filter(Boolean);
}

interface CoverVisualProps {
  src?: string;
  referer?: string;
  title: string;
  subtitle?: string;
  fallbackBg: string;
  className?: string;
}

function CoverVisual({ src, referer, title, subtitle, fallbackBg, className }: CoverVisualProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [proxySrc, setProxySrc] = useState<{ orig: string; url: string } | null>(null);
  const attemptedProxyRef = useRef<string | null>(null);

  const effectiveSrc =
    proxySrc && proxySrc.orig === src ? proxySrc.url : src;
  const showImage = Boolean(
    effectiveSrc && effectiveSrc.trim() && failedSrc !== effectiveSrc,
  );

  const handleImgError = () => {
    if (
      src &&
      effectiveSrc === src &&
      attemptedProxyRef.current !== src &&
      (src.startsWith("http://") || src.startsWith("https://"))
    ) {
      attemptedProxyRef.current = src;
      OnlineSourcesService.FetchOnlineImage(src, referer ?? "")
        .then((b64) => {
          if (b64) {
            setProxySrc({ orig: src, url: `data:image/*;base64,${b64}` });
          } else {
            setFailedSrc(src);
          }
        })
        .catch(() => {
          setFailedSrc(src);
        });
      return;
    }
    setFailedSrc(effectiveSrc ?? null);
  };

  if (showImage) {
    return (
      <div className={`${styles.CoverImageFrame} ${className ?? ""}`}>
        <img
          src={effectiveSrc}
          alt={title}
          loading="lazy"
          className={styles.CoverImage}
          onError={handleImgError}
        />
      </div>
    );
  }

  return (
    <div className={`${styles.Cover} ${className ?? ""}`} style={{ background: fallbackBg }}>
      <div className={styles.Spine} />
      <h4 className={styles.CoverTitle}>{title}</h4>
      {subtitle && <p className={styles.CoverAuthor}>{subtitle}</p>}
    </div>
  );
}

export interface BrowseOnlineProps {
  activeShelf: Bookshelf | null;
  onImportBook: (book: OnlineSourceBook) => Promise<void> | void;
  onOpenChapter?: (book: OnlineSourceBook, chapterPath: string) => Promise<void> | void;
  importedBookIds: Set<string>;
  runtimeRefreshKey?: number;
  onOpenOnlineSettings?: () => void;
}

export function BrowseOnline({
  activeShelf,
  onImportBook,
  onOpenChapter,
  importedBookIds,
  runtimeRefreshKey = 0,
  onOpenOnlineSettings,
}: BrowseOnlineProps) {
  // Runtime readiness state
  const [isCheckingRuntime, setIsCheckingRuntime] = useState(true);
  const [nodeCheck, setNodeCheck] = useState<NodeCheckResult | null>(null);
  const [cliCheck, setCliCheck] = useState<LNReaderCLICheckResult | null>(null);

  // Plugin catalog state
  const [plugins, setPlugins] = useState<OnlinePlugin[]>([]);
  const [isLoadingPlugins, setIsLoadingPlugins] = useState(false);
  const [pluginsError, setPluginsError] = useState("");
  const [pluginFilterText, setPluginFilterText] = useState("");
  const [selectedLang, setSelectedLang] = useState<string>("English");
  const [pinnedPluginIds, setPinnedPluginIds] = useState<string[]>([]);
  const [selectedPluginId, setSelectedPluginId] = useState<string>("");

  // Browse / search state
  const [mode, setMode] = useState<BrowseMode>("popular");
  const [searchInput, setSearchInput] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [searchAllInLang, setSearchAllInLang] = useState(false);
  const [page, setPage] = useState(1);
  const [novels, setNovels] = useState<OnlineNovelSummary[]>([]);
  const [isLoadingNovels, setIsLoadingNovels] = useState(false);
  const [novelsError, setNovelsError] = useState("");
  const [novelsNeedsAuthPluginId, setNovelsNeedsAuthPluginId] = useState("");
  const [novelsAuthHint, setNovelsAuthHint] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [authStatusError, setAuthStatusError] = useState("");

  // Novel detail modal state
  const [selectedNovel, setSelectedNovel] = useState<OnlineNovelSummary | null>(null);
  const [novelDetail, setNovelDetail] = useState<OnlineNovelDetail | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailNeedsAuthPluginId, setDetailNeedsAuthPluginId] = useState("");
  const [chapterFilter, setChapterFilter] = useState("");
  const [isImportingDetail, setIsImportingDetail] = useState(false);
  const [openingChapterPath, setOpeningChapterPath] = useState<string | null>(null);

  const searchInputId = useId();
  const runtimeSeqRef = useRef(0);
  const pluginsSeqRef = useRef(0);
  const novelsSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const nodeReady = Boolean(nodeCheck?.found && nodeCheck?.isSupported);
  const runtimeReady = Boolean(nodeReady && cliCheck?.installed);

  const pluginMap = useMemo(() => {
    const map = new Map<string, OnlinePlugin>();
    for (const p of plugins) {
      map.set(p.id, p);
    }
    return map;
  }, [plugins]);

  const loadPlugins = useCallback(async (refresh: boolean) => {
    const seq = ++pluginsSeqRef.current;
    setIsLoadingPlugins(true);
    setPluginsError("");
    try {
      const [listRaw, pinnedRaw, savedSelected] = await Promise.all([
        OnlineSourcesService.ListOnlinePlugins(refresh),
        OnlineSourcesService.GetPinnedPlugins().catch(() => null),
        OnlineSourcesService.GetSelectedPlugin().catch(() => ""),
      ]);
      if (pluginsSeqRef.current !== seq) return;

      const list = listRaw ?? [];
      setPlugins(list);
      if (pinnedRaw) {
        setPinnedPluginIds(pinnedRaw);
      }

      // Pick default language if current selection has no matches
      setSelectedLang((prev) => {
        if (prev === "All") return "All";
        const hasPrev = list.some((p) => p.lang === prev);
        if (hasPrev) return prev;
        if (list.some((p) => p.lang === "English")) return "English";
        return "All";
      });

      // Restore saved plugin if still valid, otherwise fall back to first English/available plugin
      setSelectedPluginId((prev) => {
        const candidate = prev || savedSelected;
        if (candidate && list.some((p) => p.id === candidate)) {
          return candidate;
        }
        const firstEnglish = list.find((p) => p.lang === "English");
        const fallbackId = firstEnglish?.id ?? list[0]?.id ?? "";
        if (fallbackId) {
          OnlineSourcesService.SetSelectedPlugin(fallbackId).catch((err) => {
            console.warn("Failed to persist default selected plugin:", err);
          });
        }
        return fallbackId;
      });
    } catch (err) {
      if (pluginsSeqRef.current !== seq) return;
      setPluginsError(err instanceof Error ? err.message : String(err));
    } finally {
      if (pluginsSeqRef.current === seq) {
        setIsLoadingPlugins(false);
      }
    }
  }, []);

  const checkRuntimeAndLoad = useCallback(async () => {
    const seq = ++runtimeSeqRef.current;
    setIsCheckingRuntime(true);
    try {
      const nodeRes = await OnlineSourcesService.CheckNode();
      if (runtimeSeqRef.current !== seq) return;
      setNodeCheck(nodeRes);

      if (nodeRes.found && nodeRes.isSupported) {
        const cliRes = await OnlineSourcesService.CheckLNReaderCLI();
        if (runtimeSeqRef.current !== seq) return;
        setCliCheck(cliRes);
        setIsCheckingRuntime(false);
        if (cliRes.installed) {
          void loadPlugins(false);
        }
      } else {
        setCliCheck(null);
        setIsCheckingRuntime(false);
      }
    } catch {
      if (runtimeSeqRef.current !== seq) return;
      setIsCheckingRuntime(false);
    }
  }, [loadPlugins]);

  useEffect(() => {
    void checkRuntimeAndLoad();
    return () => {
      runtimeSeqRef.current += 1;
      pluginsSeqRef.current += 1;
      novelsSeqRef.current += 1;
      detailSeqRef.current += 1;
    };
  }, [checkRuntimeAndLoad, runtimeRefreshKey]);

  const togglePinPlugin = async (pluginId: string) => {
    const wasPinned = pinnedPluginIds.includes(pluginId);
    const nextPinned = !wasPinned;
    const prevSnapshot = pinnedPluginIds;

    const optimistic = nextPinned
      ? [pluginId, ...prevSnapshot.filter((id) => id !== pluginId)]
      : prevSnapshot.filter((id) => id !== pluginId);
    setPinnedPluginIds(optimistic);

    try {
      const persisted = await OnlineSourcesService.SetPluginPinned(pluginId, nextPinned);
      if (persisted) {
        setPinnedPluginIds(persisted);
      }
    } catch (err) {
      console.warn("Failed to update pinned plugin in SQLite:", err);
      setPinnedPluginIds(prevSnapshot);
    }
  };

  const languages = useMemo(() => {
    const set = new Set<string>();
    for (const p of plugins) {
      if (p.lang) set.add(p.lang);
    }
    return ["All", ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }, [plugins]);

  const filteredPlugins = useMemo(() => {
    const q = pluginFilterText.trim().toLowerCase();
    const pinnedSet = new Set(pinnedPluginIds);

    return plugins
      .filter((p) => {
        if (selectedLang !== "All" && p.lang !== selectedLang) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          p.id.toLowerCase().includes(q) ||
          p.site.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aPinned = pinnedSet.has(a.id);
        const bPinned = pinnedSet.has(b.id);
        if (aPinned !== bPinned) return aPinned ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
  }, [plugins, selectedLang, pluginFilterText, pinnedPluginIds]);

  const activePlugin = selectedPluginId ? pluginMap.get(selectedPluginId) ?? null : null;

  const fetchNovels = useCallback(async () => {
    if (!runtimeReady) return;
    if (mode !== "search" && !selectedPluginId) return;
    if (mode === "search" && !submittedQuery.trim()) {
      setNovels([]);
      setNovelsError("");
      setNovelsNeedsAuthPluginId("");
      setNovelsAuthHint("");
      return;
    }

    const seq = ++novelsSeqRef.current;
    setIsLoadingNovels(true);
    setNovelsError("");
    setNovelsNeedsAuthPluginId("");
    setNovelsAuthHint("");
    setAuthStatusError("");

    try {
      if (mode === "search") {
        const targetPlugin = searchAllInLang ? "" : selectedPluginId;
        const targetLang = searchAllInLang && selectedLang !== "All" ? selectedLang : "";
        const groups =
          (await OnlineSourcesService.SearchOnlinePlugins(
            submittedQuery.trim(),
            targetPlugin,
            targetLang,
            page,
            12
          )) ?? [];
        if (novelsSeqRef.current !== seq) return;

        const flat: OnlineNovelSummary[] = [];
        const errors: string[] = [];
        let firstAuthPlugin = "";
        let firstAuthError = "";
        for (const group of groups) {
          if (group.results) {
            flat.push(...group.results);
          }
          if (group.errorCode === "NEEDS_AUTH" && !firstAuthPlugin) {
            firstAuthPlugin = group.plugin || targetPlugin;
            firstAuthError = group.error;
          }
          if (group.error) {
            errors.push(`${group.plugin}: ${group.error}`);
          }
        }
        setNovels(flat);
        if (flat.length === 0 && errors.length > 0) {
          if (firstAuthPlugin) {
            setNovelsNeedsAuthPluginId(firstAuthPlugin);
            setNovelsError(firstAuthError || errors[0]);
          } else {
            setNovelsError(errors[0]);
          }
        }
      } else {
        const res = await OnlineSourcesService.BrowseOnlinePlugin(
          selectedPluginId,
          mode === "latest",
          page
        );
        if (novelsSeqRef.current !== seq) return;
        if (res.errorCode || res.error) {
          setNovels([]);
          setNovelsError(res.error || "Failed to load novels.");
          if (res.errorCode === "NEEDS_AUTH") {
            setNovelsNeedsAuthPluginId(selectedPluginId);
            setNovelsAuthHint(res.hint || "");
          }
        } else {
          setNovels(res.items ?? []);
        }
      }
    } catch (err) {
      if (novelsSeqRef.current !== seq) return;
      setNovels([]);
      setNovelsError(err instanceof Error ? err.message : String(err));
    } finally {
      if (novelsSeqRef.current === seq) {
        setIsLoadingNovels(false);
      }
    }
  }, [runtimeReady, mode, selectedPluginId, submittedQuery, searchAllInLang, selectedLang, page]);

  useEffect(() => {
    void fetchNovels();
  }, [fetchNovels]);

  const handleAuthenticatePlugin = async (pluginId: string, onSuccessRetry: () => void) => {
    if (!pluginId || isAuthenticating) return;
    setIsAuthenticating(true);
    setAuthStatusError("");
    try {
      const res = await OnlineSourcesService.AuthenticateOnlinePlugin(pluginId);
      if (res.success) {
        onSuccessRetry();
      } else {
        setAuthStatusError(res.error || "Browser verification did not complete.");
      }
    } catch (err) {
      setAuthStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleSelectPlugin = (pluginId: string) => {
    setSelectedPluginId(pluginId);
    setPage(1);
    setSearchAllInLang(false);
    if (mode === "search" && !submittedQuery.trim()) {
      setMode("popular");
    }
    OnlineSourcesService.SetSelectedPlugin(pluginId).catch((err) => {
      console.warn("Failed to persist selected plugin in SQLite:", err);
    });
  };

  const handleModeChange = (nextMode: BrowseMode) => {
    setMode(nextMode);
    setPage(1);
    if (nextMode !== "search") {
      setNovelsError("");
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = searchInput.trim();
    if (!trimmed) return;
    setSubmittedQuery(trimmed);
    setMode("search");
    setPage(1);
  };

  const handleOpenNovelDetail = async (novel: OnlineNovelSummary) => {
    const seq = ++detailSeqRef.current;
    setSelectedNovel(novel);
    setNovelDetail(null);
    setDetailError("");
    setDetailNeedsAuthPluginId("");
    setAuthStatusError("");
    setChapterFilter("");
    setIsLoadingDetail(true);

    try {
      const detail = await OnlineSourcesService.GetOnlineNovelDetail(
        novel.pluginId,
        novel.path,
        true
      );
      if (detailSeqRef.current !== seq) return;
      if (detail.errorCode || detail.error) {
        setNovelDetail(null);
        setDetailError(detail.error || "Failed to load novel details.");
        if (detail.errorCode === "NEEDS_AUTH") {
          setDetailNeedsAuthPluginId(detail.pluginId || novel.pluginId);
        }
      } else {
        setNovelDetail(detail);
      }
    } catch (err) {
      if (detailSeqRef.current !== seq) return;
      setDetailError(err instanceof Error ? err.message : String(err));
    } finally {
      if (detailSeqRef.current === seq) {
        setIsLoadingDetail(false);
      }
    }
  };

  const buildOnlineSourceBook = (): OnlineSourceBook | null => {
    if (!selectedNovel) return null;
    const id = novelKey(selectedNovel.pluginId, selectedNovel.path);
    const title = novelDetail?.name || selectedNovel.name;
    const author = novelDetail?.author || activePlugin?.name || selectedNovel.pluginId;
    const sourceName =
      novelDetail?.pluginName ||
      pluginMap.get(selectedNovel.pluginId)?.name ||
      selectedNovel.pluginId;
    const genres = parseGenres(novelDetail?.genres || "");
    const tags = genres.length > 0 ? genres : [sourceName];
    const coverUrl = novelDetail?.cover || selectedNovel.cover || "";

    return {
      id,
      pluginId: selectedNovel.pluginId,
      novelPath: selectedNovel.path,
      sourceUrl: novelDetail?.url || "",
      title,
      author,
      source: sourceName,
      tags,
      coverBg: coverBgFromKey(id),
      coverUrl,
      chapters: novelDetail?.chapters ?? [],
    };
  };

  const handleAddNovelToShelf = async () => {
    const payload = buildOnlineSourceBook();
    if (!payload || isImportingDetail) return;
    setIsImportingDetail(true);
    try {
      await onImportBook(payload);
    } finally {
      setIsImportingDetail(false);
    }
  };

  const handleOpenChapterFromDetail = async (chapterPath: string) => {
    const payload = buildOnlineSourceBook();
    if (!payload || isImportingDetail || !onOpenChapter) return;
    setIsImportingDetail(true);
    setOpeningChapterPath(chapterPath);
    try {
      await onOpenChapter(payload, chapterPath);
    } finally {
      setIsImportingDetail(false);
      setOpeningChapterPath(null);
    }
  };

  const filteredChapters = useMemo(() => {
    const chapters = novelDetail?.chapters ?? [];
    const q = chapterFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((ch) => ch.name.toLowerCase().includes(q));
  }, [novelDetail, chapterFilter]);

  // ── Setup / Runtime Gate ──────────────────────────────────────────────
  if (isCheckingRuntime) {
    return (
      <main className={styles.BrowseRoot}>
        <div className={styles.GateContainer}>
          <LoaderCircleIcon size={28} className={styles.SpinIcon} />
          <p className={styles.EmptyDescription}>Checking online sources runtime…</p>
        </div>
      </main>
    );
  }

  if (!runtimeReady) {
    return (
      <main className={styles.BrowseRoot}>
        <div className={styles.GateContainer}>
          <div className={styles.EmptyIconWrapper}>
            <GlobeIcon size={28} />
          </div>
          <h2 className={styles.EmptyTitle}>Set up Online Sources</h2>
          <p className={styles.EmptyDescription}>
            Browse Online Sources is powered by <code className={styles.InlineCode}>@lnreader/cli</code>{" "}
            and requires Node.js 22 or newer on your local PATH.
          </p>

          <div className={styles.GateChecklist}>
            <div className={styles.GateCheckItem}>
              {nodeReady ? (
                <CheckCircle2Icon size={16} className={styles.GateIconOk} />
              ) : (
                <AlertCircleIcon size={16} className={styles.GateIconWarn} />
              )}
              <span>
                Node.js &ge; 22 on PATH{" "}
                {nodeCheck?.version ? `(${nodeCheck.version})` : "(Not found)"}
              </span>
            </div>
            <div className={styles.GateCheckItem}>
              {cliCheck?.installed ? (
                <CheckCircle2Icon size={16} className={styles.GateIconOk} />
              ) : (
                <AlertCircleIcon size={16} className={styles.GateIconWarn} />
              )}
              <span>
                @lnreader/cli &amp; @lnreader/cli-browser{" "}
                {cliCheck?.installed
                  ? `(v${cliCheck.version} / v${cliCheck.browserVersion})`
                  : "(Not installed)"}
              </span>
            </div>
          </div>

          <div className={styles.GateActions}>
            {onOpenOnlineSettings && (
              <button
                type="button"
                className={styles.EmptyResetBtn}
                onClick={onOpenOnlineSettings}
              >
                <SettingsIcon size={14} />
                <span>Open Online Sources Settings</span>
              </button>
            )}
            <button
              type="button"
              className={styles.SecondaryBtn}
              onClick={() => void checkRuntimeAndLoad()}
            >
              <RefreshCwIcon size={14} />
              <span>Re-check</span>
            </button>
          </div>
        </div>
      </main>
    );
  }

  const selectedDetailKey = selectedNovel
    ? novelKey(selectedNovel.pluginId, selectedNovel.path)
    : "";
  const isDetailAdded = selectedDetailKey ? importedBookIds.has(selectedDetailKey) : false;

  return (
    <main className={styles.BrowseRoot}>
      <div className={styles.Workspace}>
        {/* ── Left Source Rail ── */}
        <aside className={styles.SourceRail} aria-label="Online sources">
          <div className={styles.RailHeader}>
            <span className={styles.RailTitle}>
              Sources ({filteredPlugins.length})
            </span>
            <button
              type="button"
              className={styles.IconBtn}
              onClick={() => void loadPlugins(true)}
              disabled={isLoadingPlugins}
              title="Refresh plugin catalog"
              aria-label="Refresh plugin catalog"
            >
              <RefreshCwIcon
                size={13}
                className={isLoadingPlugins ? styles.SpinIcon : undefined}
              />
            </button>
          </div>

          <div className={styles.RailControls}>
            <select
              className={styles.LangSelect}
              aria-label="Filter sources by language"
              value={selectedLang}
              onChange={(e) => setSelectedLang(e.target.value)}
            >
              {languages.map((lang) => (
                <option key={lang} value={lang}>
                  {lang === "All" ? "All Languages" : lang}
                </option>
              ))}
            </select>

            <div className={styles.RailSearchWrap}>
              <SearchIcon size={13} className={styles.RailSearchIcon} />
              <input
                type="search"
                className={styles.RailSearchInput}
                placeholder="Filter sources…"
                value={pluginFilterText}
                onChange={(e) => setPluginFilterText(e.target.value)}
              />
            </div>
          </div>

          <div className={styles.PluginList}>
            {isLoadingPlugins && plugins.length === 0 ? (
              <div className={styles.RailStatus}>
                <LoaderCircleIcon size={16} className={styles.SpinIcon} />
                <span>Loading sources…</span>
              </div>
            ) : pluginsError && plugins.length === 0 ? (
              <div className={styles.RailError}>
                <p>{pluginsError}</p>
                <button
                  type="button"
                  className={styles.SecondaryBtn}
                  onClick={() => void loadPlugins(true)}
                >
                  Retry
                </button>
              </div>
            ) : filteredPlugins.length === 0 ? (
              <div className={styles.RailStatus}>No matching sources.</div>
            ) : (
              filteredPlugins.map((plugin) => {
                const isSelected = plugin.id === selectedPluginId;
                const isPinned = pinnedPluginIds.includes(plugin.id);

                return (
                  <div
                    key={plugin.id}
                    className={`${styles.PluginItem} ${
                      isSelected ? styles.PluginItemActive : ""
                    }`}
                  >
                    <button
                      type="button"
                      className={styles.PluginSelectBtn}
                      onClick={() => handleSelectPlugin(plugin.id)}
                      title={`${plugin.name} (${plugin.lang})`}
                    >
                      {plugin.iconUrl ? (
                        <img
                          src={plugin.iconUrl}
                          alt=""
                          className={styles.PluginIcon}
                          loading="lazy"
                        />
                      ) : (
                        <span className={styles.PluginIconFallback}>
                          <GlobeIcon size={13} />
                        </span>
                      )}
                      <span className={styles.PluginText}>
                        <span className={styles.PluginName}>{plugin.name}</span>
                        <span className={styles.PluginMeta}>{plugin.lang}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className={`${styles.PinBtn} ${isPinned ? styles.PinBtnActive : ""}`}
                      onClick={() => void togglePinPlugin(plugin.id)}
                      title={isPinned ? "Unpin source" : "Pin source to top"}
                      aria-label={isPinned ? `Unpin ${plugin.name}` : `Pin ${plugin.name}`}
                    >
                      <PinIcon size={12} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </aside>

        {/* ── Right Catalog Area ── */}
        <section className={styles.CatalogMain}>
          <header className={styles.Header}>
            <div className={styles.HeaderTopRow}>
              <div className={styles.HeaderTitleGroup}>
                <h1 className={styles.BrowseHeading}>
                  {activePlugin ? activePlugin.name : "Browse Online Sources"}
                </h1>
                <p className={styles.BrowseSubtitle}>
                  {activePlugin
                    ? `${activePlugin.site} • ${activePlugin.lang} • v${activePlugin.version}`
                    : "Select a source on the left to browse popular titles, latest updates, or search."}
                </p>
              </div>

              <div className={styles.HeaderActions}>
                {activePlugin && (
                  <button
                    type="button"
                    className={styles.SecondaryBtn}
                    onClick={() =>
                      void handleAuthenticatePlugin(activePlugin.id, () => void fetchNovels())
                    }
                    disabled={isAuthenticating}
                    title={`Open browser to sign in or verify ${activePlugin.name}`}
                  >
                    {isAuthenticating ? (
                      <LoaderCircleIcon size={13} className={styles.SpinIcon} />
                    ) : (
                      <ShieldAlertIcon size={13} />
                    )}
                    <span>{isAuthenticating ? "Verifying…" : "Verify"}</span>
                  </button>
                )}

                <div className={styles.ModeTabs} role="group" aria-label="Browse mode">
                <button
                  type="button"
                  className={`${styles.ModeTab} ${mode === "popular" ? styles.ModeTabActive : ""}`}
                  onClick={() => handleModeChange("popular")}
                  disabled={!selectedPluginId}
                >
                  <FlameIcon size={13} />
                  <span>Popular</span>
                </button>
                <button
                  type="button"
                  className={`${styles.ModeTab} ${mode === "latest" ? styles.ModeTabActive : ""}`}
                  onClick={() => handleModeChange("latest")}
                  disabled={!selectedPluginId}
                >
                  <ClockIcon size={13} />
                  <span>Latest</span>
                </button>
                <button
                  type="button"
                  className={`${styles.ModeTab} ${mode === "search" ? styles.ModeTabActive : ""}`}
                  onClick={() => handleModeChange("search")}
                >
                  <SearchIcon size={13} />
                  <span>Search</span>
                </button>
              </div>
              </div>
            </div>

            <form className={styles.SearchBarRow} onSubmit={handleSearchSubmit}>
              <div className={styles.SearchWrapper}>
                <SearchIcon size={16} className={styles.SearchIcon} />
                <input
                  id={searchInputId}
                  type="search"
                  className={styles.SearchInput}
                  placeholder={
                    searchAllInLang
                      ? `Search across ${selectedLang === "All" ? "all" : selectedLang} sources…`
                      : `Search ${activePlugin?.name ?? "selected source"}…`
                  }
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
                {searchInput && (
                  <button
                    type="button"
                    className={styles.ClearSearchBtn}
                    onClick={() => {
                      setSearchInput("");
                      setSubmittedQuery("");
                      if (mode === "search") {
                        setNovels([]);
                      }
                    }}
                    title="Clear search"
                  >
                    <XIcon size={14} />
                  </button>
                )}
              </div>

              <button type="submit" className={styles.SearchSubmitBtn} disabled={!searchInput.trim()}>
                Search
              </button>

              <label className={styles.SearchScopeToggle}>
                <input
                  type="checkbox"
                  checked={searchAllInLang}
                  onChange={(e) => {
                    setSearchAllInLang(e.target.checked);
                    setPage(1);
                  }}
                />
                <span>
                  All {selectedLang === "All" ? "sources" : `${selectedLang} sources`}
                </span>
              </label>
            </form>
          </header>

          {/* ── Results Meta & Pagination ── */}
          <div className={styles.ResultsMeta}>
            <span className={styles.ResultsCount}>
              {mode === "search"
                ? submittedQuery
                  ? `${novels.length} results for "${submittedQuery}"`
                  : "Enter a query to search"
                : `${novels.length} ${mode === "latest" ? "latest" : "popular"} titles`}
              {activeShelf ? ` • Target shelf: "${activeShelf.name}"` : " • No shelf selected"}
            </span>

            <div className={styles.PaginationControls}>
              <button
                type="button"
                className={styles.PageBtn}
                disabled={page <= 1 || isLoadingNovels}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeftIcon size={14} />
                <span>Prev</span>
              </button>
              <span className={styles.PageLabel}>Page {page}</span>
              <button
                type="button"
                className={styles.PageBtn}
                disabled={isLoadingNovels || novels.length === 0}
                onClick={() => setPage((p) => p + 1)}
              >
                <span>Next</span>
                <ChevronRightIcon size={14} />
              </button>
            </div>
          </div>

          {/* ── Scrollable Results Grid ── */}
          <div className={styles.ScrollArea}>
            {isLoadingNovels ? (
              <div className={styles.StateCenter}>
                <LoaderCircleIcon size={26} className={styles.SpinIcon} />
                <p className={styles.EmptyDescription}>
                  {mode === "search"
                    ? "Searching online sources…"
                    : `Loading ${mode} novels from ${activePlugin?.name ?? "source"}…`}
                </p>
              </div>
            ) : novelsError ? (
              <div className={styles.EmptyContainer}>
                <div className={styles.EmptyIconWrapper}>
                  {novelsNeedsAuthPluginId ? (
                    <ShieldAlertIcon size={26} />
                  ) : (
                    <AlertCircleIcon size={26} />
                  )}
                </div>
                <h3 className={styles.EmptyTitle}>
                  {novelsNeedsAuthPluginId
                    ? "Browser verification required"
                    : "Could not load novels"}
                </h3>
                <p className={styles.EmptyDescription}>{novelsError}</p>
                {novelsAuthHint && !novelsNeedsAuthPluginId && (
                  <p className={styles.EmptyDescription}>{novelsAuthHint}</p>
                )}
                {authStatusError && <p className={styles.InlineError}>{authStatusError}</p>}
                <div className={styles.GateActions}>
                  {novelsNeedsAuthPluginId && (
                    <button
                      type="button"
                      className={styles.EmptyResetBtn}
                      disabled={isAuthenticating}
                      onClick={() =>
                        void handleAuthenticatePlugin(novelsNeedsAuthPluginId, () =>
                          void fetchNovels()
                        )
                      }
                    >
                      {isAuthenticating ? (
                        <>
                          <LoaderCircleIcon size={14} className={styles.SpinIcon} />
                          <span>Waiting for browser…</span>
                        </>
                      ) : (
                        <>
                          <ShieldAlertIcon size={14} />
                          <span>Open Browser to Verify</span>
                        </>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    className={
                      novelsNeedsAuthPluginId ? styles.SecondaryBtn : styles.EmptyResetBtn
                    }
                    onClick={() => void fetchNovels()}
                    disabled={isAuthenticating}
                  >
                    <RefreshCwIcon size={14} />
                    <span>Retry</span>
                  </button>
                  {novelsNeedsAuthPluginId && onOpenOnlineSettings && (
                    <button
                      type="button"
                      className={styles.SecondaryBtn}
                      onClick={onOpenOnlineSettings}
                      disabled={isAuthenticating}
                    >
                      <SettingsIcon size={14} />
                      <span>Browser Settings</span>
                    </button>
                  )}
                </div>
              </div>
            ) : novels.length > 0 ? (
              <div className={styles.ResultsGrid}>
                {novels.map((novel) => {
                  const key = novelKey(novel.pluginId, novel.path);
                  const isAdded = importedBookIds.has(key);
                  const sourceLabel = pluginMap.get(novel.pluginId)?.name ?? novel.pluginId;

                  return (
                    <article
                      key={key}
                      className={styles.NovelCard}
                      onClick={() => void handleOpenNovelDetail(novel)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void handleOpenNovelDetail(novel);
                        }
                      }}
                    >
                      <div className={styles.NovelCoverWrap}>
                        <CoverVisual
                          src={novel.cover}
                          referer={pluginMap.get(novel.pluginId)?.url}
                          title={novel.name}
                          subtitle={sourceLabel}
                          fallbackBg={coverBgFromKey(key)}
                        />
                        {isAdded && (
                          <span className={styles.AddedBadge} title="Added to shelf">
                            <CheckIcon size={11} />
                            <span>Saved</span>
                          </span>
                        )}
                      </div>
                      <div className={styles.NovelCardMeta}>
                        <span className={styles.SourceTag}>{sourceLabel}</span>
                        <h3 className={styles.NovelCardTitle}>{novel.name}</h3>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className={styles.EmptyContainer}>
                <div className={styles.EmptyIconWrapper}>
                  <SearchIcon size={26} />
                </div>
                <h3 className={styles.EmptyTitle}>
                  {mode === "search" && !submittedQuery
                    ? "Search LNReader Sources"
                    : "No novels found"}
                </h3>
                <p className={styles.EmptyDescription}>
                  {mode === "search" && !submittedQuery
                    ? "Type a title or keyword above and press Search."
                    : "No titles returned for this page or query. Try another source, mode, or search term."}
                </p>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ── Novel Detail Modal ── */}
      <Dialog.Root
        open={Boolean(selectedNovel)}
        onOpenChange={(open) => {
          if (!open) {
            detailSeqRef.current += 1;
            setSelectedNovel(null);
            setNovelDetail(null);
            setDetailError("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className={styles.DetailBackdrop} />
          <Dialog.Popup className={styles.DetailPopup}>
            <div className={styles.DetailHeader}>
              <Dialog.Title className={styles.DetailDialogTitle}>
                {novelDetail?.name || selectedNovel?.name || "Novel Details"}
              </Dialog.Title>
              <Dialog.Close className={styles.DetailCloseBtn} aria-label="Close novel details">
                <XIcon size={16} />
              </Dialog.Close>
            </div>

            <div className={styles.DetailBody}>
              {isLoadingDetail ? (
                <div className={styles.StateCenter}>
                  <LoaderCircleIcon size={24} className={styles.SpinIcon} />
                  <p className={styles.EmptyDescription}>Fetching novel info &amp; chapters…</p>
                </div>
              ) : detailError ? (
                <div className={styles.DetailErrorBox}>
                  <AlertCircleIcon size={18} />
                  <div className={styles.DetailErrorBody}>
                    <p className={styles.DetailErrorTitle}>
                      {detailNeedsAuthPluginId
                        ? "Browser verification required"
                        : "Failed to load novel details"}
                    </p>
                    <p className={styles.EmptyDescription}>{detailError}</p>
                    {authStatusError && <p className={styles.InlineError}>{authStatusError}</p>}
                  </div>
                  <div className={styles.DetailErrorActions}>
                    {detailNeedsAuthPluginId && selectedNovel && (
                      <button
                        type="button"
                        className={styles.EmptyResetBtn}
                        disabled={isAuthenticating}
                        onClick={() =>
                          void handleAuthenticatePlugin(detailNeedsAuthPluginId, () =>
                            void handleOpenNovelDetail(selectedNovel)
                          )
                        }
                      >
                        {isAuthenticating ? (
                          <>
                            <LoaderCircleIcon size={14} className={styles.SpinIcon} />
                            <span>Waiting…</span>
                          </>
                        ) : (
                          <>
                            <ShieldAlertIcon size={14} />
                            <span>Verify in Browser</span>
                          </>
                        )}
                      </button>
                    )}
                    {selectedNovel && (
                      <button
                        type="button"
                        className={styles.SecondaryBtn}
                        onClick={() => void handleOpenNovelDetail(selectedNovel)}
                        disabled={isAuthenticating}
                      >
                        Retry
                      </button>
                    )}
                  </div>
                </div>
              ) : novelDetail ? (
                <>
                  <div className={styles.DetailHero}>
                    <div className={styles.DetailCoverBox}>
                      <CoverVisual
                        src={novelDetail.cover || selectedNovel?.cover}
                        referer={novelDetail.url || pluginMap.get(novelDetail.pluginId)?.url}
                        title={novelDetail.name}
                        subtitle={novelDetail.author}
                        fallbackBg={coverBgFromKey(selectedDetailKey)}
                      />
                    </div>
                    <div className={styles.DetailInfo}>
                      <div className={styles.DetailBadges}>
                        <span className={styles.SourceTag}>
                          {novelDetail.pluginName || novelDetail.pluginId}
                        </span>
                        {novelDetail.status && (
                          <span className={styles.MetaBadge}>{novelDetail.status}</span>
                        )}
                        {novelDetail.rating > 0 && (
                          <span className={styles.MetaBadge}>
                            <StarIcon size={11} />
                            <span>{novelDetail.rating}</span>
                          </span>
                        )}
                      </div>
                      <h2 className={styles.DetailTitle}>{novelDetail.name}</h2>
                      <p className={styles.DetailAuthor}>
                        {[novelDetail.author, novelDetail.artist]
                          .filter(Boolean)
                          .join(" • ") || "Unknown author"}
                      </p>

                      {parseGenres(novelDetail.genres).length > 0 && (
                        <div className={styles.GenreChips}>
                          {parseGenres(novelDetail.genres).map((g) => (
                            <span key={g} className={styles.GenrePill}>
                              {g}
                            </span>
                          ))}
                        </div>
                      )}

                      {novelDetail.summary && (
                        <p className={styles.DetailSummary}>{novelDetail.summary}</p>
                      )}
                    </div>
                  </div>

                  <div className={styles.ChaptersSection}>
                    <div className={styles.ChaptersHeader}>
                      <h3 className={styles.ChaptersHeading}>
                        <BookOpenIcon size={14} />
                        <span>Chapters ({novelDetail.chapterCount})</span>
                      </h3>
                      {(novelDetail.chapters?.length ?? 0) > 0 && (
                        <input
                          type="search"
                          className={styles.ChapterFilterInput}
                          placeholder="Filter chapters…"
                          value={chapterFilter}
                          onChange={(e) => setChapterFilter(e.target.value)}
                        />
                      )}
                    </div>

                    <div className={styles.ChaptersList}>
                      {filteredChapters.length === 0 ? (
                        <p className={styles.ChaptersEmpty}>
                          {novelDetail.chapterCount === 0
                            ? "No chapters listed."
                            : "No chapters match your filter."}
                        </p>
                      ) : (
                        filteredChapters.map((ch, idx) => {
                          const isOpeningThis = openingChapterPath === ch.path;
                          return (
                            <button
                              key={`${ch.path}-${idx}`}
                              type="button"
                              className={styles.ChapterRowBtn}
                              disabled={isImportingDetail || !onOpenChapter}
                              onClick={() => void handleOpenChapterFromDetail(ch.path)}
                              title={`Open "${ch.name}" in reader`}
                            >
                              <span className={styles.ChapterName}>{ch.name}</span>
                              <span className={styles.ChapterRowRight}>
                                {ch.releaseTime && (
                                  <span className={styles.ChapterDate}>{ch.releaseTime}</span>
                                )}
                                {isOpeningThis ? (
                                  <LoaderCircleIcon size={13} className={styles.SpinIcon} />
                                ) : (
                                  onOpenChapter && (
                                    <span className={styles.ChapterOpenHint}>Read</span>
                                  )
                                )}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </>
              ) : null}
            </div>

            <div className={styles.DetailFooter}>
              <span className={styles.DetailShelfNote}>
                {activeShelf
                  ? `Target shelf: "${activeShelf.name}" • Saves cover & chapter playlist`
                  : "Will add to default shelf • Saves cover & chapter playlist"}
              </span>
              <div className={styles.DetailFooterActions}>
                {onOpenChapter && (novelDetail?.chapters?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    className={styles.SecondaryBtn}
                    disabled={!selectedNovel || isLoadingDetail || isImportingDetail}
                    onClick={() => {
                      const first = novelDetail?.chapters?.[0];
                      if (first) void handleOpenChapterFromDetail(first.path);
                    }}
                  >
                    <BookOpenIcon size={14} />
                    <span>Read First Chapter</span>
                  </button>
                )}
                <button
                  type="button"
                  className={`${styles.DetailImportBtn} ${
                    isDetailAdded ? styles.ImportBtnSuccess : ""
                  }`}
                  onClick={() => void handleAddNovelToShelf()}
                  disabled={!selectedNovel || isLoadingDetail || isDetailAdded || isImportingDetail}
                >
                  {isImportingDetail ? (
                    <>
                      <LoaderCircleIcon size={14} className={styles.SpinIcon} />
                      <span>Saving…</span>
                    </>
                  ) : isDetailAdded ? (
                    <>
                      <CheckIcon size={14} />
                      <span>Added to Shelf</span>
                    </>
                  ) : (
                    <>
                      <PlusIcon size={14} />
                      <span>Add to Shelf</span>
                    </>
                  )}
                </button>
                <Dialog.Close className={styles.SecondaryBtn}>Close</Dialog.Close>
              </div>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </main>
  );
}
