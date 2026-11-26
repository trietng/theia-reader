import { Events } from "@wailsio/runtime";
import { useCallback, useEffect, useState } from "react";
import {
  LLMRuntimeService,
  type LLMStatusResult,
} from "../../bindings/theia/internal/service";

export function useLLMStatus(refreshKey = 0) {
  const [status, setStatus] = useState<LLMStatusResult | null>(null);

  const recheck = useCallback(async () => {
    try {
      const next = await LLMRuntimeService.GetLLMStatus();
      setStatus(next);
    } catch (err) {
      console.warn("Could not check LLM runtime status:", err);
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
        const payload = raw as {
          loaded?: boolean;
          translationLoaded?: boolean;
          ttsLoaded?: boolean;
        };
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                modelLoaded: Boolean(payload.loaded),
                translationLoaded: Boolean(payload.translationLoaded),
                ttsLoaded: Boolean(payload.ttsLoaded),
              }
            : prev,
        );
      });
    } catch {
      // ignore outside Wails runtime
    }
    return () => {
      unsub?.();
    };
  }, []);

  return { status, recheck };
}
