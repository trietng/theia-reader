import { Menubar } from "@base-ui/react";
import { Menu } from "@base-ui/react/menu";
import { Dialogs, Events, Window } from "@wailsio/runtime";
import {
  CheckIcon,
  ChevronRightIcon,
  CpuIcon,
  MaximizeIcon,
  Minimize2Icon,
  MinimizeIcon,
  MinusIcon,
  MoonIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelTopCloseIcon,
  PanelTopOpenIcon,
  SquareIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ConfigService } from "../../bindings/theia/internal/service";
import { detectIsMac, getShortcutHint } from "../utils/shortcuts";
import styles from "./app-bar.module.css";
import type { Book } from "./bookshelf.types";
import type { ActiveReaderCommands } from "./reader-commands.types";
import type { SettingsTab } from "./settings-dialog.component";
import { Tooltip } from "./shared/tooltip.component";

export interface AppBarProps {
  isDarkMode?: boolean;
  onDarkModeChange?: (dark: boolean) => void;
  onOpenSettings?: (tab?: SettingsTab) => void;

  // Plan 1 — File menu
  onImportEpub?: () => void;
  onOpenGeneralReader?: () => void;
  onNewShelf?: () => void;
  recentBooks?: Book[];
  onOpenBook?: (book: Book) => void;
  onClearRecentBooks?: () => void;
  hasActiveTab?: boolean;
  tabCount?: number;
  onCloseActiveTab?: () => void;
  onCloseOtherTabs?: () => void;
  onCloseAllTabs?: () => void;

  // Plan 2 — View menu & active reader controls
  isSidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  isTopChromeVisible?: boolean;
  onToggleTopChrome?: () => void;
  onSelectBrowse?: () => void;
  activeReaderCommands?: ActiveReaderCommands | null;

  // Plan 3 — Tools menu
  onOpenDictionary?: () => void;
  isTranslationModelLoaded?: boolean;
  onUnloadTranslationModel?: () => void;
  onToolsMenuOpen?: () => void;
  onReloadLibrary?: () => void;

  // Plan 4 — Help menu
  onOpenShortcuts?: () => void;
  onOpenAbout?: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function AppBar({
  isDarkMode: controlledDarkMode,
  onDarkModeChange,
  onOpenSettings,
  onImportEpub,
  onOpenGeneralReader,
  onNewShelf,
  recentBooks = [],
  onOpenBook,
  onClearRecentBooks,
  hasActiveTab = false,
  tabCount = 0,
  onCloseActiveTab,
  onCloseOtherTabs,
  onCloseAllTabs,
  isSidebarOpen = true,
  onToggleSidebar,
  isTopChromeVisible = true,
  onToggleTopChrome,
  onSelectBrowse,
  activeReaderCommands = null,
  onOpenDictionary,
  isTranslationModelLoaded = false,
  onUnloadTranslationModel,
  onToolsMenuOpen,
  onReloadLibrary,
  onOpenShortcuts,
  onOpenAbout,
}: AppBarProps = {}) {
  const [isMaximized, setMaximized] = useState(false);
  const [isFullscreen, setFullscreen] = useState(false);
  const [internalDarkMode, setInternalDarkMode] = useState<boolean>();
  const isDarkMode = controlledDarkMode !== undefined ? controlledDarkMode : internalDarkMode;

  const isMac = detectIsMac();
  const hint = (id: Parameters<typeof getShortcutHint>[0]) => getShortcutHint(id, isMac);

  // Apply and persist dark mode when managed internally
  useEffect(() => {
    if (controlledDarkMode !== undefined || internalDarkMode === undefined) return;
    const root = document.documentElement;
    if (internalDarkMode) {
      root.setAttribute("data-theme", "dark");
      root.classList.add("dark");
    } else {
      root.setAttribute("data-theme", "light");
      root.classList.remove("dark");
    }
    ConfigService.SetDarkMode(internalDarkMode).catch((err) => {
      console.warn("Failed to persist darkMode:", err);
    });
  }, [controlledDarkMode, internalDarkMode]);

  const toggleFullscreen = useCallback(() => {
    Window.ToggleFullscreen().catch(() => {
      // Browser fallback for development preview
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    });
  }, []);

  // Window state sync (Maximise, Fullscreen)
  useEffect(() => {
    if (controlledDarkMode === undefined) {
      ConfigService.GetConfigData()
        .then((configData) => setInternalDarkMode(configData.darkMode))
        .catch(() => {});
    }

    const syncState = () => {
      Window.IsMaximised().then(setMaximized).catch(() => {});
      Window.IsFullscreen().then(setFullscreen).catch(() => {});
    };

    syncState();

    const listeners: (() => void)[] = [
      Events.On("common:WindowMaximise", () => setMaximized(true)),
      Events.On("common:WindowUnMaximise", () => setMaximized(false)),
      Events.On("common:WindowRestore", () => setMaximized(false)),
      Events.On("common:WindowToggleMaximise", () => setMaximized((prev) => !prev)),
      Events.On("common:WindowFullscreen", () => setFullscreen(true)),
      Events.On("common:WindowUnFullscreen", () => setFullscreen(false)),
      Events.On("common:WindowDidResize", syncState),
    ];

    const onFullscreenChange = () => {
      if (document.fullscreenElement) {
        setFullscreen(true);
      } else {
        Window.IsFullscreen()
          .then(setFullscreen)
          .catch(() => setFullscreen(false));
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);

    return () => {
      listeners.forEach((unsub) => unsub());
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [controlledDarkMode]);

  // Global keyboard shortcuts matching menubar items
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      if (e.key === "F11") {
        e.preventDefault();
        if (e.shiftKey && activeReaderCommands) {
          activeReaderCommands.toggleFocusMode();
        } else if (!e.shiftKey) {
          toggleFullscreen();
        }
        return;
      }

      const modPressed = e.ctrlKey || e.metaKey;
      if (!modPressed || e.altKey) return;

      const key = e.key.toLowerCase();

      if (key === "," && !e.shiftKey) {
        e.preventDefault();
        onOpenSettings?.("general");
        return;
      }

      if (isEditableTarget(e.target)) return;

      if (key === "o" && !e.shiftKey && onImportEpub) {
        e.preventDefault();
        onImportEpub();
      } else if (key === "o" && e.shiftKey && onOpenGeneralReader) {
        e.preventDefault();
        onOpenGeneralReader();
      } else if (key === "n" && e.shiftKey && onNewShelf) {
        e.preventDefault();
        onNewShelf();
      } else if (key === "w" && !e.shiftKey && hasActiveTab && onCloseActiveTab) {
        e.preventDefault();
        onCloseActiveTab();
      } else if (key === "b" && !e.shiftKey && onToggleSidebar) {
        e.preventDefault();
        onToggleSidebar();
      } else if (key === "b" && e.shiftKey && onSelectBrowse) {
        e.preventDefault();
        onSelectBrowse();
      } else if (key === "d" && !e.shiftKey && activeReaderCommands?.toggleBookmark) {
        e.preventDefault();
        activeReaderCommands.toggleBookmark();
      } else if (key === "d" && e.shiftKey && onOpenDictionary) {
        e.preventDefault();
        onOpenDictionary();
      } else if (key === "r" && e.shiftKey && onReloadLibrary) {
        e.preventDefault();
        onReloadLibrary();
      } else if (key === "h" && e.shiftKey && onToggleTopChrome) {
        e.preventDefault();
        onToggleTopChrome();
      } else if ((e.key === "/" || e.key === "?") && !e.shiftKey && onOpenShortcuts) {
        e.preventDefault();
        onOpenShortcuts();
      } else if (activeReaderCommands && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        activeReaderCommands.increaseFontSize();
      } else if (activeReaderCommands && e.key === "-") {
        e.preventDefault();
        activeReaderCommands.decreaseFontSize();
      } else if (activeReaderCommands && e.key === "0") {
        e.preventDefault();
        activeReaderCommands.resetFontSize();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeReaderCommands,
    hasActiveTab,
    onCloseActiveTab,
    onImportEpub,
    onNewShelf,
    onOpenDictionary,
    onOpenGeneralReader,
    onOpenSettings,
    onOpenShortcuts,
    onReloadLibrary,
    onSelectBrowse,
    onToggleSidebar,
    onToggleTopChrome,
    toggleFullscreen,
  ]);

  const closeWindow = () => Window.Close();
  const minimiseWindow = () => Window.Minimise();
  const toggleMaximise = () => {
    if (isMaximized) {
      Window.UnMaximise();
    } else {
      Window.Maximise();
    }
  };

  const toggleTheme = () => {
    const next = !isDarkMode;
    if (onDarkModeChange) {
      onDarkModeChange(next);
    } else {
      setInternalDarkMode(next);
    }
  };

  const handleOpenAbout = async () => {
    if (onOpenAbout) {
      onOpenAbout();
      return;
    }
    let version = "0.1.0";
    try {
      const cfg = await ConfigService.GetConfigData();
      if (cfg?.version) {
        version = cfg.version;
      }
    } catch {
      // fall back to default version
    }

    const message = [
      `Theia Reader v${version}`,
      "Local-first EPUB and webnovel desktop reader.",
      "",
      "Built with Wails v3, Foliate.js, SQLite, llama.cpp (yzma), and @lnreader/cli.",
      "License: GPLv3",
    ].join("\n");

    try {
      await Dialogs.Info({
        Title: "About Theia Reader",
        Message: message,
      });
    } catch {
      window.alert(message);
    }
  };

  const showFloatingToolbar = isFullscreen || !isTopChromeVisible;

  return (
    <>
      <div
        className={`${styles.AppBar} ${isTopChromeVisible ? "" : styles.AppBarHidden}`}
        aria-hidden={!isTopChromeVisible}
      >
      <div className={styles.Start}>
        <div className={styles.AppIcon}>
          <img
            src="/theia.svg"
            alt="app icon"
            width={24}
            height={24}
            loading="lazy"
            decoding="async"
          />
        </div>

        <Menubar className={styles.MenuBar}>
          {/* ── File Menu ── */}
          <Menu.Root>
            <Menu.Trigger className={styles.MenuTrigger}>File</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className={styles.MenuPositioner} sideOffset={4} align="start">
                <Menu.Popup className={styles.MenuPopup}>
                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onImportEpub}
                    onClick={() => onImportEpub?.()}
                  >
                    <span className={styles.MenuItemText}>Import EPUB…</span>
                    <span className={styles.MenuShortcut}>{hint("importEpub")}</span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onOpenGeneralReader}
                    onClick={() => onOpenGeneralReader?.()}
                  >
                    <span className={styles.MenuItemText}>Open Standalone EPUB Reader</span>
                    <span className={styles.MenuShortcut}>{hint("openStandaloneReader")}</span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onNewShelf}
                    onClick={() => onNewShelf?.()}
                  >
                    <span className={styles.MenuItemText}>New Bookshelf…</span>
                    <span className={styles.MenuShortcut}>{hint("newShelf")}</span>
                  </Menu.Item>

                  <Menu.SubmenuRoot>
                    <Menu.SubmenuTrigger className={styles.MenuItem}>
                      <span className={styles.MenuItemText}>Recently Read</span>
                      <ChevronRightIcon size={13} className={styles.MenuSubmenuChevron} />
                    </Menu.SubmenuTrigger>
                    <Menu.Portal>
                      <Menu.Positioner
                        className={styles.MenuPositioner}
                        sideOffset={-4}
                        alignOffset={-4}
                      >
                        <Menu.Popup className={styles.MenuPopup}>
                          {recentBooks.length > 0 ? (
                            <>
                              {recentBooks.map((book) => (
                                <Tooltip
                                  key={book.id}
                                  content={`${book.title} — ${book.author}`}
                                  side="right"
                                >
                                  <Menu.Item
                                    className={styles.MenuItem}
                                    onClick={() => onOpenBook?.(book)}
                                  >
                                    <span className={styles.MenuItemText}>{book.title}</span>
                                    <span className={styles.MenuShortcut}>{book.progress}%</span>
                                  </Menu.Item>
                                </Tooltip>
                              ))}
                              {onClearRecentBooks && (
                                <>
                                  <Menu.Separator className={styles.MenuSeparator} />
                                  <Menu.Item
                                    className={styles.MenuItem}
                                    onClick={() => onClearRecentBooks()}
                                  >
                                    <span className={styles.MenuItemText}>Clear Recently Read</span>
                                  </Menu.Item>
                                </>
                              )}
                            </>
                          ) : (
                            <div className={styles.MenuEmptyState}>No recent books</div>
                          )}
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.SubmenuRoot>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!hasActiveTab || !onCloseActiveTab}
                    onClick={() => onCloseActiveTab?.()}
                  >
                    <span className={styles.MenuItemText}>Close Active Tab</span>
                    <span className={styles.MenuShortcut}>{hint("closeTab")}</span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!hasActiveTab || tabCount <= 1 || !onCloseOtherTabs}
                    onClick={() => onCloseOtherTabs?.()}
                  >
                    <span className={styles.MenuItemText}>Close Other Tabs</span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={tabCount === 0 || !onCloseAllTabs}
                    onClick={() => onCloseAllTabs?.()}
                  >
                    <span className={styles.MenuItemText}>Close All Tabs</span>
                  </Menu.Item>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.Item
                    className={styles.MenuItem}
                    onClick={() => onOpenSettings?.("general")}
                  >
                    <span className={styles.MenuItemText}>Settings…</span>
                    <span className={styles.MenuShortcut}>{hint("settings")}</span>
                  </Menu.Item>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.Item className={styles.MenuItem} onClick={closeWindow}>
                    <span className={styles.MenuItemText}>Exit</span>
                    <span className={styles.MenuShortcut}>{hint("exit")}</span>
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>

          {/* ── View Menu ── */}
          <Menu.Root>
            <Menu.Trigger className={styles.MenuTrigger}>View</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className={styles.MenuPositioner} sideOffset={4} align="start">
                <Menu.Popup className={styles.MenuPopup}>
                  <Menu.CheckboxItem
                    className={styles.MenuItem}
                    checked={isSidebarOpen}
                    disabled={!onToggleSidebar}
                    onCheckedChange={() => onToggleSidebar?.()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot}>
                        <Menu.CheckboxItemIndicator>
                          <CheckIcon size={13} />
                        </Menu.CheckboxItemIndicator>
                      </span>
                      <span className={styles.MenuItemText}>Show Sidebar</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("toggleSidebar")}</span>
                  </Menu.CheckboxItem>

                  <Menu.CheckboxItem
                    className={styles.MenuItem}
                    checked={isTopChromeVisible}
                    disabled={!onToggleTopChrome}
                    onCheckedChange={() => onToggleTopChrome?.()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot}>
                        <Menu.CheckboxItemIndicator>
                          <CheckIcon size={13} />
                        </Menu.CheckboxItemIndicator>
                      </span>
                      <span className={styles.MenuItemText}>Show Top Bar & Tabs</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("toggleTopChrome")}</span>
                  </Menu.CheckboxItem>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onSelectBrowse}
                    onClick={() => onSelectBrowse?.()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot} />
                      <span className={styles.MenuItemText}>Browse Online Sources</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("browseOnline")}</span>
                  </Menu.Item>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.CheckboxItem
                    className={styles.MenuItem}
                    checked={Boolean(isDarkMode)}
                    onCheckedChange={() => toggleTheme()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot}>
                        <Menu.CheckboxItemIndicator>
                          <CheckIcon size={13} />
                        </Menu.CheckboxItemIndicator>
                      </span>
                      <span className={styles.MenuItemText}>Dark Mode</span>
                    </span>
                  </Menu.CheckboxItem>

                  <Menu.CheckboxItem
                    className={styles.MenuItem}
                    checked={isFullscreen}
                    onCheckedChange={() => toggleFullscreen()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot}>
                        <Menu.CheckboxItemIndicator>
                          <CheckIcon size={13} />
                        </Menu.CheckboxItemIndicator>
                      </span>
                      <span className={styles.MenuItemText}>Fullscreen</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("fullscreen")}</span>
                  </Menu.CheckboxItem>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.CheckboxItem
                    className={styles.MenuItem}
                    checked={Boolean(activeReaderCommands?.isFocusMode)}
                    disabled={!activeReaderCommands}
                    onCheckedChange={() => activeReaderCommands?.toggleFocusMode()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot}>
                        <Menu.CheckboxItemIndicator>
                          <CheckIcon size={13} />
                        </Menu.CheckboxItemIndicator>
                      </span>
                      <span className={styles.MenuItemText}>Focus Mode</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("focusMode")}</span>
                  </Menu.CheckboxItem>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!activeReaderCommands}
                    onClick={() => activeReaderCommands?.toggleContentsSidebar()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot} />
                      <span className={styles.MenuItemText}>Toggle Book Contents</span>
                    </span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!activeReaderCommands}
                    onClick={() => activeReaderCommands?.openFind()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot} />
                      <span className={styles.MenuItemText}>Find in Book / Chapter…</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("find")}</span>
                  </Menu.Item>

                  <Menu.CheckboxItem
                    className={styles.MenuItem}
                    checked={Boolean(activeReaderCommands?.isBookmarked)}
                    disabled={!activeReaderCommands?.toggleBookmark}
                    onCheckedChange={() => activeReaderCommands?.toggleBookmark?.()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot}>
                        <Menu.CheckboxItemIndicator>
                          <CheckIcon size={13} />
                        </Menu.CheckboxItemIndicator>
                      </span>
                      <span className={styles.MenuItemText}>Bookmark Current Page</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("bookmark")}</span>
                  </Menu.CheckboxItem>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!activeReaderCommands}
                    onClick={() => activeReaderCommands?.increaseFontSize()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot} />
                      <span className={styles.MenuItemText}>Increase Font Size</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("fontIncrease")}</span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!activeReaderCommands}
                    onClick={() => activeReaderCommands?.decreaseFontSize()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot} />
                      <span className={styles.MenuItemText}>Decrease Font Size</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("fontDecrease")}</span>
                  </Menu.Item>

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!activeReaderCommands}
                    onClick={() => activeReaderCommands?.resetFontSize()}
                  >
                    <span className={styles.MenuItemLabel}>
                      <span className={styles.MenuCheckSlot} />
                      <span className={styles.MenuItemText}>Reset Font Size</span>
                    </span>
                    <span className={styles.MenuShortcut}>{hint("fontReset")}</span>
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>

          {/* ── Tools Menu ── */}
          <Menu.Root
            onOpenChange={(open) => {
              if (open) onToolsMenuOpen?.();
            }}
          >
            <Menu.Trigger className={styles.MenuTrigger}>Tools</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className={styles.MenuPositioner} sideOffset={4} align="start">
                <Menu.Popup className={styles.MenuPopup}>
                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onOpenDictionary}
                    onClick={() => onOpenDictionary?.()}
                  >
                    <span className={styles.MenuItemText}>Dictionary Lookup…</span>
                    <span className={styles.MenuShortcut}>{hint("dictionary")}</span>
                  </Menu.Item>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.SubmenuRoot>
                    <Menu.SubmenuTrigger className={styles.MenuItem}>
                      <span className={styles.MenuItemText}>Local Translation</span>
                      <ChevronRightIcon size={13} className={styles.MenuSubmenuChevron} />
                    </Menu.SubmenuTrigger>
                    <Menu.Portal>
                      <Menu.Positioner
                        className={styles.MenuPositioner}
                        sideOffset={-4}
                        alignOffset={-4}
                      >
                        <Menu.Popup className={styles.MenuPopup}>
                          <Menu.Item
                            className={styles.MenuItem}
                            onClick={() => onOpenSettings?.("translation")}
                          >
                            <span className={styles.MenuItemText}>Translation Settings…</span>
                          </Menu.Item>
                          <Menu.Item
                            className={styles.MenuItem}
                            disabled={!isTranslationModelLoaded || !onUnloadTranslationModel}
                            onClick={() => onUnloadTranslationModel?.()}
                          >
                            <span className={styles.MenuItemText}>Unload Model from Memory</span>
                          </Menu.Item>
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.SubmenuRoot>

                  <Menu.SubmenuRoot>
                    <Menu.SubmenuTrigger className={styles.MenuItem}>
                      <span className={styles.MenuItemText}>Online Sources</span>
                      <ChevronRightIcon size={13} className={styles.MenuSubmenuChevron} />
                    </Menu.SubmenuTrigger>
                    <Menu.Portal>
                      <Menu.Positioner
                        className={styles.MenuPositioner}
                        sideOffset={-4}
                        alignOffset={-4}
                      >
                        <Menu.Popup className={styles.MenuPopup}>
                          <Menu.Item
                            className={styles.MenuItem}
                            disabled={!onSelectBrowse}
                            onClick={() => onSelectBrowse?.()}
                          >
                            <span className={styles.MenuItemText}>Browse Online Sources</span>
                          </Menu.Item>
                          <Menu.Item
                            className={styles.MenuItem}
                            onClick={() => onOpenSettings?.("online")}
                          >
                            <span className={styles.MenuItemText}>Manage Plugins &amp; Runtime…</span>
                          </Menu.Item>
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.SubmenuRoot>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onReloadLibrary}
                    onClick={() => onReloadLibrary?.()}
                  >
                    <span className={styles.MenuItemText}>Reload Library</span>
                    <span className={styles.MenuShortcut}>{hint("reloadLibrary")}</span>
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>

          {/* ── Help Menu ── */}
          <Menu.Root>
            <Menu.Trigger className={styles.MenuTrigger}>Help</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner className={styles.MenuPositioner} sideOffset={4} align="start">
                <Menu.Popup className={styles.MenuPopup}>
                  <Menu.Item
                    className={styles.MenuItem}
                    disabled={!onOpenShortcuts}
                    onClick={() => onOpenShortcuts?.()}
                  >
                    <span className={styles.MenuItemText}>Keyboard Shortcuts</span>
                    <span className={styles.MenuShortcut}>{hint("shortcuts")}</span>
                  </Menu.Item>

                  <Menu.Separator className={styles.MenuSeparator} />

                  <Menu.Item className={styles.MenuItem} onClick={() => void handleOpenAbout()}>
                    <span className={styles.MenuItemText}>About Theia Reader</span>
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </Menubar>
      </div>

      <div
        className={styles.Center}
        onDoubleClick={isFullscreen ? undefined : toggleMaximise}
        role="none"
      />

      <div className={styles.End}>
        <div className={styles.Actions}>
          {isTranslationModelLoaded && (
            <>
              <Menu.Root>
                <Tooltip content="Local translation model loaded in memory" sideOffset={4}>
                  <Menu.Trigger
                    className={styles.ModelStatusPill}
                    aria-label="Local translation model loaded in memory"
                  >
                    <CpuIcon size={12} />
                    <span>Model Loaded</span>
                  </Menu.Trigger>
                </Tooltip>
                <Menu.Portal>
                  <Menu.Positioner className={styles.MenuPositioner} sideOffset={4} align="end">
                    <Menu.Popup className={styles.MenuPopup}>
                      <Menu.Item
                        className={styles.MenuItem}
                        onClick={() => onOpenSettings?.("translation")}
                      >
                        <span className={styles.MenuItemText}>Translation Settings…</span>
                      </Menu.Item>
                      <Menu.Item
                        className={styles.MenuItem}
                        disabled={!onUnloadTranslationModel}
                        onClick={() => onUnloadTranslationModel?.()}
                      >
                        <span className={styles.MenuItemText}>Unload Model from Memory</span>
                      </Menu.Item>
                    </Menu.Popup>
                  </Menu.Positioner>
                </Menu.Portal>
              </Menu.Root>
              <div className={styles.Separator} />
            </>
          )}
        </div>

        <Tooltip content={isDarkMode ? "Light mode" : "Dark mode"} sideOffset={4}>
          <button
            type="button"
            className={styles.WindowBtn}
            onClick={toggleTheme}
            aria-label={isDarkMode ? "Switch to light mode" : "Switch to dark mode"}
          >
            {isDarkMode ? <SunIcon size={14} /> : <MoonIcon size={14} />}
          </button>
        </Tooltip>

        {onToggleTopChrome && (
          <Tooltip content={`Hide App Bar & Tabs (${hint("toggleTopChrome")})`} sideOffset={4}>
            <button
              type="button"
              className={styles.WindowBtn}
              onClick={onToggleTopChrome}
              aria-label="Hide App Bar and Tabs"
            >
              <PanelTopCloseIcon size={14} />
            </button>
          </Tooltip>
        )}

        <Tooltip content={isFullscreen ? "Exit fullscreen" : "Fullscreen"} sideOffset={4}>
          <button
            type="button"
            className={styles.WindowBtn}
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
          </button>
        </Tooltip>

        {!isFullscreen && (
          <>
            <Tooltip content="Minimise" sideOffset={4}>
              <button
                type="button"
                className={styles.WindowBtn}
                onClick={minimiseWindow}
                aria-label="Minimise"
              >
                <MinusIcon size={14} />
              </button>
            </Tooltip>

            <Tooltip content={isMaximized ? "Restore" : "Maximise"} sideOffset={4}>
              <button
                type="button"
                className={styles.WindowBtn}
                onClick={toggleMaximise}
                aria-label={isMaximized ? "Restore" : "Maximise"}
              >
                {isMaximized ? <Minimize2Icon size={14} /> : <SquareIcon size={14} />}
              </button>
            </Tooltip>
          </>
        )}

        <Tooltip content="Close" sideOffset={4}>
          <button
            type="button"
            className={`${styles.WindowBtn} ${styles.CloseBtn}`}
            onClick={closeWindow}
            aria-label="Close"
          >
            <XIcon size={14} />
          </button>
        </Tooltip>
      </div>
    </div>

    {showFloatingToolbar && (
      <div
        className={styles.FloatingToolbar}
        role="toolbar"
        aria-label="Window chrome controls"
      >
        {onToggleSidebar && (
          <Tooltip
            content={`${isSidebarOpen ? "Hide sidebar" : "Show sidebar"} (${hint("toggleSidebar")})`}
            sideOffset={6}
          >
            <button
              type="button"
              className={styles.FloatingToolbarBtn}
              onClick={onToggleSidebar}
              aria-label={isSidebarOpen ? "Hide sidebar" : "Show sidebar"}
            >
              {isSidebarOpen ? (
                <PanelLeftCloseIcon size={14} />
              ) : (
                <PanelLeftOpenIcon size={14} />
              )}
            </button>
          </Tooltip>
        )}

        {onToggleTopChrome && (
          <Tooltip
            content={`${
              isTopChromeVisible ? "Hide App Bar & Tabs" : "Show App Bar & Tabs"
            } (${hint("toggleTopChrome")})`}
            sideOffset={6}
          >
            <button
              type="button"
              className={styles.FloatingToolbarBtn}
              onClick={onToggleTopChrome}
              aria-label={isTopChromeVisible ? "Hide App Bar and Tabs" : "Show App Bar and Tabs"}
            >
              {isTopChromeVisible ? (
                <PanelTopCloseIcon size={14} />
              ) : (
                <PanelTopOpenIcon size={14} />
              )}
            </button>
          </Tooltip>
        )}

        <Tooltip
          content={`${isFullscreen ? "Exit fullscreen" : "Fullscreen"} (${hint("fullscreen")})`}
          sideOffset={6}
        >
          <button
            type="button"
            className={styles.FloatingToolbarBtn}
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? <MinimizeIcon size={14} /> : <MaximizeIcon size={14} />}
          </button>
        </Tooltip>
      </div>
    )}
    </>
  );
}
