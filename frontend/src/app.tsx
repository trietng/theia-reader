import { HashRouter, Route, Routes } from "react-router";
import { TooltipProvider } from "@/components/shared/tooltip.component";
import { MainScreen } from "@/screens/main.screen";
import styles from "./app.module.css";

export default function App() {
  return (
    <TooltipProvider delay={500}>
      <HashRouter basename="/">
        <div
          className={styles.AppRoot}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Routes>
            <Route path="/" element={<MainScreen />} />
          </Routes>
        </div>
      </HashRouter>
    </TooltipProvider>
  );
}
