import { Events, Window } from "@wailsio/runtime";
import { Menu } from "@base-ui/react/menu";
import { Tooltip } from "@base-ui/react/tooltip";
import {
  ExpandIcon,
  MaximizeIcon,
  MenuIcon,
  Minimize2Icon,
  MinimizeIcon,
  MinusIcon,
  MoonIcon,
  SquareIcon,
  SunIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import styles from "./app-bar.module.css";
import { ConfigService } from "../../bindings/theia/internal/service";
import { Menubar } from "@base-ui/react";

export function AppBar() {
  const [isMaximized, setMaximized] = useState(false);
  const [isFullscreen, setFullscreen] = useState(false);
  const [isDarkMode, setDarkMode] = useState<boolean>();

  // Apply and persist dark mode
  useEffect(() => {
    const root = document.documentElement;
    if (isDarkMode) {
      root.setAttribute("data-theme", "dark");
      root.classList.add("dark");
      ConfigService.GetConfigData().then((configData) => {
        ConfigService.SaveConfigData({
          ...configData,
          darkMode: true
        })
      });
    } else {
      root.setAttribute("data-theme", "light");
      root.classList.remove("dark");
      ConfigService.GetConfigData().then((configData) => {
        ConfigService.SaveConfigData({
          ...configData,
          darkMode: false
        })
      });
    }
  }, [isDarkMode]);

  // Window state sync (Maximise, Fullscreen)
  useEffect(() => {
    ConfigService.GetConfigData().then((configData) => setDarkMode(configData.darkMode));

    const syncState = () => {
      Window.IsMaximised().then(setMaximized).catch(() => {});
      Window.IsFullscreen().then(setFullscreen).catch(() => {});
    };

    syncState();

    const listeners: (() => void)[] = [
      Events.On("common:WindowMaximise", () => setMaximized(true)),
      Events.On("common:WindowUnMaximise", () => setMaximized(false)),
      Events.On("common:WindowRestore", () => setMaximized(false)),
      Events.On("common:WindowToggleMaximise", () =>
        setMaximized((prev) => !prev)
      ),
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

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      listeners.forEach((unsub) => unsub());
      document.removeEventListener("fullscreenchange", onFullscreenChange);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const closeWindow = () => Window.Close();
  const minimiseWindow = () => Window.Minimise();
  const toggleMaximise = () => {
    if (isMaximized) {
      Window.UnMaximise();
    } else {
      Window.Maximise();
    }
  };

  const toggleFullscreen = () => {
    Window.ToggleFullscreen().catch(() => {
      // Browser fallback for development preview
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    });
  };

  const toggleTheme = () => {
    setDarkMode((prev) => !prev);
  };

  return (
    <div className={styles.appBar}>
      <div className={styles.start}>
        <Menubar className={styles.menuBar}>
          <Menu.Root>
            <Menu.Trigger className={styles.menuTrigger}>File</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner sideOffset={4}>
                <Menu.Popup className={styles.menuPopup}>
                  <Menu.Item className={styles.menuItem} onClick={() => {}}>
                    Open
                  </Menu.Item>
                  <Menu.Item className={styles.menuItem} onClick={() => {}}>
                    Save
                  </Menu.Item>

                  <Menu.SubmenuRoot>
                    <Menu.SubmenuTrigger className={styles.menuItem}>
                      Export
                    </Menu.SubmenuTrigger>
                    <Menu.Portal>
                      <Menu.Positioner
                        className={styles.menuPositioner}
                        sideOffset={-4}
                        alignOffset={-4}
                      >
                        <Menu.Popup className={styles.menuPopup}>
                          <Menu.Item className={styles.menuItem} onClick={() => {}}>
                            PDF
                          </Menu.Item>
                          <Menu.Item className={styles.menuItem} onClick={() => {}}>
                            PNG
                          </Menu.Item>
                          <Menu.Item className={styles.menuItem} onClick={() => {}}>
                            SVG
                          </Menu.Item>
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.SubmenuRoot>

                  <Menu.Separator className={styles.menuSeparator} />
                  <Menu.Item className={styles.menuItem} onClick={() => closeWindow()}>
                    Exit
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </Menubar>
      </div>

      <div
        className={styles.center}
        onDoubleClick={toggleMaximise}
        role="none"
      />

      <div className={styles.end}>
        <div className={styles.actions}>
          
        </div>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.windowBtn}
            onClick={toggleTheme}
            aria-label={
              isDarkMode ? "Switch to light mode" : "Switch to dark mode"
            }
          >
            {isDarkMode ? <SunIcon size={14} /> : <MoonIcon size={14} />}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.tooltip}>
                {isDarkMode ? "Light mode" : "Dark mode"}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.windowBtn}
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? (
              <MinimizeIcon size={14} />
            ) : (
              <MaximizeIcon size={14} />
            )}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.tooltip}>
                {isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.windowBtn}
            onClick={minimiseWindow}
            aria-label="Minimise"
          >
            <MinusIcon size={14} />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.tooltip}>Minimise</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.windowBtn}
            onClick={toggleMaximise}
            aria-label={isMaximized ? "Restore" : "Maximise"}
          >
            {isMaximized ? (
              <Minimize2Icon size={14} />
            ) : (
              <SquareIcon size={14} />
            )}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.tooltip}>
                {isMaximized ? "Restore" : "Maximise"}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={`${styles.windowBtn} ${styles.closeBtn}`}
            onClick={closeWindow}
            aria-label="Close"
          >
            <XIcon size={14} />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.tooltip}>Close</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
    </div>
  );
}
