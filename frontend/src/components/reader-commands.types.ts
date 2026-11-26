export interface ActiveReaderCommands {
  isZenMode: boolean;
  toggleZenMode: () => void;
  toggleContentsSidebar: () => void;
  openFind: () => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  resetFontSize: () => void;
  isBookmarked?: boolean;
  toggleBookmark?: () => void;
}
