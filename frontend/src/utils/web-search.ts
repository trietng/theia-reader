import { Browser, Clipboard } from "@wailsio/runtime";
import { useEffect, useState } from "react";
import { ConfigService } from "../../bindings/theia/internal/service";

export type WebSearchEngine = "google" | "duckduckgo" | "bing" | "yandex";

export interface WebSearchEngineOption {
  id: WebSearchEngine;
  label: string;
  buildUrl: (query: string) => string;
}

export const WEB_SEARCH_ENGINES: ReadonlyArray<WebSearchEngineOption> = [
  {
    id: "google",
    label: "Google",
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    buildUrl: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  },
  {
    id: "bing",
    label: "Bing",
    buildUrl: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    id: "yandex",
    label: "Yandex",
    buildUrl: (q) => `https://yandex.com/search/?text=${encodeURIComponent(q)}`,
  },
];

export function normalizeWebSearchEngine(engine?: string | null): WebSearchEngine {
  switch ((engine ?? "").trim().toLowerCase()) {
    case "google":
      return "google";
    case "duckduckgo":
      return "duckduckgo";
    case "bing":
      return "bing";
    case "yandex":
      return "yandex";
    default:
      return "google";
  }
}

export function getWebSearchEngineOption(engine?: string | null): WebSearchEngineOption {
  const id = normalizeWebSearchEngine(engine);
  return WEB_SEARCH_ENGINES.find((item) => item.id === id) ?? WEB_SEARCH_ENGINES[0];
}

export async function openWebSearch(engine: WebSearchEngine, query: string): Promise<void> {
  const trimmed = query.trim();
  if (!trimmed) return;
  const url = getWebSearchEngineOption(engine).buildUrl(trimmed);
  try {
    await Browser.OpenURL(url);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) return;
  try {
    await Clipboard.SetText(text);
    return;
  } catch {
    // Fallback to browser Clipboard API outside Wails runtime
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Ignore clipboard write errors in restricted contexts
  }
}

export function useWebSearchEngine(refreshKey = 0): WebSearchEngine {
  const [engine, setEngine] = useState<WebSearchEngine>("google");

  useEffect(() => {
    let cancelled = false;
    ConfigService.GetConfigData()
      .then((cfg) => {
        if (!cancelled) {
          setEngine(normalizeWebSearchEngine(cfg?.webSearchEngine));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  return engine;
}
