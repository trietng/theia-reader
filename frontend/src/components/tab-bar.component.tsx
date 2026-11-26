import { Tabs } from "@base-ui/react/tabs";
import {
  BookMarkedIcon,
  BookOpenIcon,
  GlobeIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  XIcon,
} from "lucide-react";
import styles from "./tab-bar.module.css";
import type { TabItem } from "./bookshelf.types";
import { Tooltip } from "./shared/tooltip.component";

interface TabBarProps {
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  tabs: TabItem[];
  activeTabId: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
}

export function TabBar({
  isSidebarOpen,
  onToggleSidebar,
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
}: TabBarProps) {
  return (
    <div className={styles.TabBarRoot}>
      {/* ── Sidebar Toggle Button ── */}
      <Tooltip content={isSidebarOpen ? "Hide sidebar" : "Show sidebar"}>
        <button
          type="button"
          className={styles.SidebarToggleBtn}
          onClick={onToggleSidebar}
          aria-label={isSidebarOpen ? "Hide sidebar" : "Show sidebar"}
        >
          {isSidebarOpen ? (
            <PanelLeftCloseIcon size={16} />
          ) : (
            <PanelLeftOpenIcon size={16} />
          )}
        </button>
      </Tooltip>

      {/* ── Horizontal Tabs ── */}
      <Tabs.Root
        value={activeTabId || null}
        onValueChange={(val) => {
          if (typeof val === "string" && val) {
            onSelectTab(val);
          }
        }}
        className={styles.TabsContainer}
      >
        <Tabs.List className={styles.TabsContainer} aria-label="Workspace tabs">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;

            return (
              <Tabs.Tab
                key={tab.id}
                value={tab.id}
                nativeButton={false}
                render={<div />}
                className={`${styles.TabItem} ${
                  isActive ? styles.TabItemActive : ""
                }`}
              >
                <span className={styles.TabIconWrapper}>
                  {tab.type === "browse" ? (
                    <GlobeIcon size={13} />
                  ) : tab.type === "reader" ? (
                    <BookMarkedIcon size={13} />
                  ) : (
                    <BookOpenIcon size={13} />
                  )}
                </span>

                <span className={styles.TabTitle}>{tab.title}</span>

                <Tooltip content={`Close "${tab.title}"`}>
                  <button
                    type="button"
                    className={styles.TabCloseBtn}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    aria-label={`Close "${tab.title}"`}
                  >
                    <XIcon size={12} />
                  </button>
                </Tooltip>
              </Tabs.Tab>
            );
          })}
        </Tabs.List>
      </Tabs.Root>
    </div>
  );
}
