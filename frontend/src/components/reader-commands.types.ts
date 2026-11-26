export interface ActiveReaderCommands {
  isFocusMode: boolean;
  toggleFocusMode: () => void;
  toggleContentsSidebar: () => void;
  openFind: () => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  resetFontSize: () => void;
  isBookmarked?: boolean;
  toggleBookmark?: () => void;
}
