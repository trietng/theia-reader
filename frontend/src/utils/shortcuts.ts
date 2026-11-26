import { System } from "@wailsio/runtime";

export type ShortcutId =
  | "settings"
  | "fullscreen"
  | "toggleTopChrome"
  | "shortcuts"
  | "dictionary"
  | "importEpub"
  | "openStandaloneReader"
  | "newShelf"
  | "toggleSidebar"
  | "browseOnline"
  | "closeTab"
  | "reloadLibrary"
  | "exit"
  | "find"
  | "bookmark"
  | "focusMode"
  | "exitFocusMode"
  | "fontIncrease"
  | "fontDecrease"
  | "fontReset"
  | "pageNavigate";

export interface ShortcutDisplayEntry {
  id: ShortcutId;
  label: string;
  keys: string[];
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutDisplayEntry[];
}

export function detectIsMac(): boolean {
  try {
    return System.IsMac();
  } catch {
    if (typeof navigator === "undefined") return false;
    return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
  }
}

export function getShortcutHint(id: ShortcutId, isMac: boolean): string {
  const mod = isMac ? "⌘" : "Ctrl+";
  const shiftMod = isMac ? "⌘⇧" : "Ctrl+Shift+";
  const shift = isMac ? "⇧" : "Shift+";

  switch (id) {
    case "settings":
      return `${mod},`;
    case "fullscreen":
      return "F11";
    case "toggleTopChrome":
      return `${shiftMod}H`;
    case "shortcuts":
      return `${mod}/`;
    case "dictionary":
      return `${shiftMod}D`;
    case "importEpub":
      return `${mod}O`;
    case "openStandaloneReader":
      return `${shiftMod}O`;
    case "newShelf":
      return `${shiftMod}N`;
    case "toggleSidebar":
      return `${mod}B`;
    case "browseOnline":
      return `${shiftMod}B`;
    case "closeTab":
      return `${mod}W`;
    case "reloadLibrary":
      return `${shiftMod}R`;
    case "exit":
      return isMac ? "⌘Q" : "Alt+F4";
    case "find":
      return `${mod}F`;
    case "bookmark":
      return `${mod}D`;
    case "focusMode":
      return `${shift}F11`;
    case "exitFocusMode":
      return "Esc";
    case "fontIncrease":
      return `${mod}+`;
    case "fontDecrease":
      return `${mod}-`;
    case "fontReset":
      return `${mod}0`;
    case "pageNavigate":
      return "← / →";
  }
}

export function getShortcutGroups(isMac: boolean): ShortcutGroup[] {
  const mod = isMac ? "⌘" : "Ctrl";
  const shift = isMac ? "⇧" : "Shift";

  return [
    {
      title: "General & Window",
      items: [
        { id: "settings", label: "Open Settings", keys: [mod, ","] },
        { id: "fullscreen", label: "Toggle Fullscreen", keys: ["F11"] },
        { id: "toggleTopChrome", label: "Toggle App Bar & Tabs", keys: [mod, shift, "H"] },
        { id: "shortcuts", label: "Keyboard Shortcuts", keys: [mod, "/"] },
        { id: "dictionary", label: "Dictionary Lookup", keys: [mod, shift, "D"] },
      ],
    },
    {
      title: "Library & Workspace Tabs",
      items: [
        { id: "importEpub", label: "Import Book (EPUB, CBZ, MOBI, AZW3, FB2)", keys: [mod, "O"] },
        {
          id: "openStandaloneReader",
          label: "Open Standalone Book Reader",
          keys: [mod, shift, "O"],
        },
        { id: "newShelf", label: "New Bookshelf", keys: [mod, shift, "N"] },
        { id: "toggleSidebar", label: "Toggle Sidebar", keys: [mod, "B"] },
        { id: "browseOnline", label: "Browse Online Sources", keys: [mod, shift, "B"] },
        { id: "closeTab", label: "Close Active Tab", keys: [mod, "W"] },
        { id: "reloadLibrary", label: "Reload Library", keys: [mod, shift, "R"] },
      ],
    },
    {
      title: "Reader",
      items: [
        { id: "find", label: "Find in Book / Chapter", keys: [mod, "F"] },
        { id: "bookmark", label: "Bookmark Current Page (EPUB)", keys: [mod, "D"] },
        { id: "focusMode", label: "Toggle Focus Mode", keys: [shift, "F11"] },
        { id: "exitFocusMode", label: "Exit Focus Mode", keys: ["Esc"] },
        { id: "fontIncrease", label: "Increase Font Size", keys: [mod, "+"] },
        { id: "fontDecrease", label: "Decrease Font Size", keys: [mod, "-"] },
        { id: "fontReset", label: "Reset Font Size", keys: [mod, "0"] },
        { id: "pageNavigate", label: "Previous / Next Page or Chapter", keys: ["←", "→"] },
      ],
    },
  ];
}

/**
 * Returns true if the given keyboard event corresponds to an AppBar-managed
 * global shortcut that should be forwarded out of embedded EPUB iframes.
 */
export function isForwardedAppShortcut(e: KeyboardEvent): boolean {
  if (e.key === "F11" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    return true;
  }
  if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    return true;
  }

  const modPressed = e.ctrlKey || e.metaKey;
  if (!modPressed || e.altKey) return false;

  const key = e.key.toLowerCase();
  if (key === "," && !e.shiftKey) return true;
  if (key === "o") return true; // Ctrl+O and Ctrl+Shift+O
  if (key === "n" && e.shiftKey) return true;
  if (key === "w" && !e.shiftKey) return true;
  if (key === "b") return true; // Ctrl+B and Ctrl+Shift+B
  if (key === "d") return true; // Ctrl+D (Bookmark) and Ctrl+Shift+D (Dictionary)
  if (key === "r" && e.shiftKey) return true;
  if (key === "h" && e.shiftKey) return true;
  if ((e.key === "/" || e.key === "?") && !e.shiftKey) return true;
  if (e.key === "=" || e.key === "+" || e.key === "-" || e.key === "0") return true;

  return false;
}
