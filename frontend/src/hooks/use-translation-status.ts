import { Events } from "@wailsio/runtime";
import { useCallback, useEffect, useState } from "react";
import {
  TranslationService,
  type SupportedTranslationLanguage,
  type TranslationStatusResult,
} from "../../bindings/theia/internal/service";

const FALLBACK_LANGUAGES: SupportedTranslationLanguage[] = [
  { code: "en", name: "English", chineseName: "英语" },
  { code: "zh", name: "Chinese", chineseName: "中文" },
  { code: "ja", name: "Japanese", chineseName: "日语" },
  { code: "ko", name: "Korean", chineseName: "韩语" },
  { code: "es", name: "Spanish", chineseName: "西班牙语" },
  { code: "fr", name: "French", chineseName: "法语" },
  { code: "de", name: "German", chineseName: "德语" },
];

export function useTranslationStatus(refreshKey = 0) {
  const [status, setStatus] = useState<TranslationStatusResult | null>(null);
  const [languages, setLanguages] = useState<SupportedTranslationLanguage[]>(FALLBACK_LANGUAGES);
  const [isChecking, setIsChecking] = useState(true);

  const recheck = useCallback(async () => {
    setIsChecking(true);
    try {
      const [nextStatus, nextLangs] = await Promise.all([
        TranslationService.GetTranslationStatus(),
        TranslationService.GetSupportedTranslationLanguages().catch(() => null),
      ]);
      setStatus(nextStatus);
      if (nextLangs && nextLangs.length > 0) {
        setLanguages(nextLangs);
      }
    } catch (err) {
      console.warn("Could not check translation status:", err);
    } finally {
      setIsChecking(false);
    }
  }, []);

  useEffect(() => {
    void recheck();
  }, [recheck, refreshKey]);

  useEffect(() => {
    let unsub: (() => void) | undefined;
    try {
      unsub = Events.On("translation:model-state", (ev) => {
        const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
        if (!raw || typeof raw !== "object") return;
        const loaded = Boolean((raw as { loaded?: boolean }).loaded);
        setStatus((prev) => (prev ? { ...prev, modelLoaded: loaded } : prev));
      });
    } catch {
      // ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, []);

  return { status, languages, isChecking, recheck };
}
