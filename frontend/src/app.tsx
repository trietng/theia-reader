import { HashRouter, Route, Routes } from "react-router";
import { MainScreen } from "@/screens/main.screen";
import { ContextMenu } from "@base-ui/react";
import styles from "./app.module.css";

export default function App() {
  return (
    <HashRouter basename="/">
      <ContextMenu.Root>
        <ContextMenu.Trigger className={styles.Trigger}>
          <Routes>
            <Route element={null}>
              <Route path="/" element={<MainScreen />} />
            </Route>
          </Routes>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className={styles.Positioner}>
            <ContextMenu.Popup className={styles.Popup}>
              <ContextMenu.Item className={styles.Item}>Add to Library</ContextMenu.Item>
              <ContextMenu.Item className={styles.Item}>Add to Playlist</ContextMenu.Item>
              <ContextMenu.Separator className={styles.Separator} />
              <ContextMenu.Item className={styles.Item}>Play Next</ContextMenu.Item>
              <ContextMenu.Item className={styles.Item}>Play Last</ContextMenu.Item>
              <ContextMenu.Separator className={styles.Separator} />
              <ContextMenu.Item className={styles.Item}>Favorite</ContextMenu.Item>
              <ContextMenu.Item className={styles.Item}>Share</ContextMenu.Item>
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </HashRouter>
  );
}