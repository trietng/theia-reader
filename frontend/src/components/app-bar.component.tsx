import { Events, Window } from "@wailsio/runtime";
import { Menu } from "@base-ui/react/menu";
import { Tooltip } from "@base-ui/react/tooltip";
import {
  MaximizeIcon,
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
    <div className={styles.AppBar}>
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
          <Menu.Root>
            <Menu.Trigger className={styles.MenuTrigger}>File</Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner sideOffset={4}>
                <Menu.Popup className={styles.MenuPopup}>
                  <Menu.Item className={styles.MenuItem} onClick={() => {}}>
                    Open
                  </Menu.Item>
                  <Menu.Item className={styles.MenuItem} onClick={() => {}}>
                    Save
                  </Menu.Item>

                  <Menu.SubmenuRoot>
                    <Menu.SubmenuTrigger className={styles.MenuItem}>
                      Export
                    </Menu.SubmenuTrigger>
                    <Menu.Portal>
                      <Menu.Positioner
                        className={styles.MenuPositioner}
                        sideOffset={-4}
                        alignOffset={-4}
                      >
                        <Menu.Popup className={styles.MenuPopup}>
                          <Menu.Item className={styles.MenuItem} onClick={() => {}}>
                            PDF
                          </Menu.Item>
                          <Menu.Item className={styles.MenuItem} onClick={() => {}}>
                            PNG
                          </Menu.Item>
                          <Menu.Item className={styles.MenuItem} onClick={() => {}}>
                            SVG
                          </Menu.Item>
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.SubmenuRoot>

                  <Menu.Separator className={styles.MenuSeparator} />
                  
                  <Menu.Item className={styles.MenuItem} onClick={() => closeWindow()}>
                    Exit
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </Menubar>
      </div>

      <div
        className={styles.Center}
        onDoubleClick={toggleMaximise}
        role="none"
      />

      <div className={styles.End}>
        <div className={styles.Actions}>
          
        </div>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.WindowBtn}
            onClick={toggleTheme}
            aria-label={
              isDarkMode ? "Switch to light mode" : "Switch to dark mode"
            }
          >
            {isDarkMode ? <SunIcon size={14} /> : <MoonIcon size={14} />}
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.Tooltip}>
                {isDarkMode ? "Light mode" : "Dark mode"}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.WindowBtn}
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
              <Tooltip.Popup className={styles.Tooltip}>
                {isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.WindowBtn}
            onClick={minimiseWindow}
            aria-label="Minimise"
          >
            <MinusIcon size={14} />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.Tooltip}>Minimise</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={styles.WindowBtn}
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
              <Tooltip.Popup className={styles.Tooltip}>
                {isMaximized ? "Restore" : "Maximise"}
              </Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>

        <Tooltip.Root>
          <Tooltip.Trigger
            delay={500}
            className={`${styles.WindowBtn} ${styles.CloseBtn}`}
            onClick={closeWindow}
            aria-label="Close"
          >
            <XIcon size={14} />
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Positioner sideOffset={4}>
              <Tooltip.Popup className={styles.Tooltip}>Close</Tooltip.Popup>
            </Tooltip.Positioner>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
    </div>
  );
}
