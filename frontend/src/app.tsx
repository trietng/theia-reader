import { HashRouter, Route, Routes } from "react-router";
import { MainScreen } from "@/screens/main.screen";

export default function App() {
  return (
    <HashRouter basename="/">
      <Routes>
        <Route element={null}>
          <Route path="/" element={<MainScreen />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}