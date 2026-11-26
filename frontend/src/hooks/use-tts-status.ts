import { Events } from "@wailsio/runtime";
import { useCallback, useEffect, useState } from "react";
import {
  TTSService,
  type TTSStatusResult,
} from "../../bindings/theia/internal/service";

export function useTTSStatus(refreshKey = 0) {
  const [status, setStatus] = useState<TTSStatusResult | null>(null);
  const [isChecking, setIsChecking] = useState(true);

  const recheck = useCallback(async () => {
    setIsChecking(true);
    try {
      const next = await TTSService.GetTTSStatus();
      setStatus(next);
    } catch (err) {
      console.warn("Could not check TTS status:", err);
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
      unsub = Events.On("llm:model-state", (ev) => {
        const raw = Array.isArray(ev?.data) ? ev.data[0] : ev?.data;
        if (!raw || typeof raw !== "object") return;
        const payload = raw as { ttsLoaded?: boolean };
        if (typeof payload.ttsLoaded === "boolean") {
          setStatus((prev) =>
            prev ? { ...prev, modelLoaded: Boolean(payload.ttsLoaded) } : prev,
          );
          if (payload.ttsLoaded) {
            void TTSService.GetTTSStatus()
              .then(setStatus)
              .catch(() => {});
          }
        }
      });
    } catch {
      // ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, []);

  return { status, isChecking, recheck };
}
