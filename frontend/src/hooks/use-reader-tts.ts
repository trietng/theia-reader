import { useCallback, useEffect, useRef, useState } from "react";
import {
  TTSService,
  type TTSSynthesizeResult,
} from "../../bindings/theia/internal/service";

export interface TTSSegment {
  index: number;
  blockIndex: number;
  text: string;
  element?: HTMLElement | null;
}

export interface TTSBlockInput {
  text: string;
  element?: HTMLElement | null;
}

const TARGET_SEGMENT_CHARS = 220;

type IntlSegmenterCtor = new (
  locale?: string,
  options?: { granularity?: "grapheme" | "word" | "sentence" },
) => { segment: (input: string) => Iterable<{ segment: string }> };

/**
 * Splits paragraph blocks into natural ~1-2 sentence chunks for responsive TTS synthesis.
 */
export function splitBlocksToTTSSegments(blocks: ReadonlyArray<TTSBlockInput>): TTSSegment[] {
  const segments: TTSSegment[] = [];
  const SegmenterCtor =
    typeof Intl !== "undefined"
      ? (Intl as unknown as { Segmenter?: IntlSegmenterCtor }).Segmenter
      : undefined;
  const segmenter = typeof SegmenterCtor === "function"
    ? new SegmenterCtor("en", { granularity: "sentence" })
    : null;

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const raw = (blocks[bIdx].text ?? "").replace(/\s+/g, " ").trim();
    if (!raw) continue;

    const sentences: string[] = segmenter
      ? Array.from(segmenter.segment(raw))
          .map((s) => s.segment.trim())
          .filter(Boolean)
      : raw
          .split(/(?<=[.!?])\s+/)
          .map((s) => s.trim())
          .filter(Boolean);

    if (sentences.length === 0) continue;

    let buffer = "";
    for (const sentence of sentences) {
      if (!buffer) {
        buffer = sentence;
      } else if (buffer.length + 1 + sentence.length <= TARGET_SEGMENT_CHARS) {
        buffer = `${buffer} ${sentence}`;
      } else {
        segments.push({
          index: segments.length,
          blockIndex: bIdx,
          text: buffer,
          element: blocks[bIdx].element,
        });
        buffer = sentence;
      }
    }
    if (buffer) {
      segments.push({
        index: segments.length,
        blockIndex: bIdx,
        text: buffer,
        element: blocks[bIdx].element,
      });
    }
  }

  return segments;
}

function base64WavToObjectUrl(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: "audio/wav" });
  return URL.createObjectURL(blob);
}

export interface UseReaderTTSOptions {
  jobKey: string;
  getSegments: () => TTSSegment[];
  onHighlightSegment?: (segment: TTSSegment) => void;
  onClearHighlight?: () => void;
  onSectionEnd?: () => void;
  initialSpeed?: number;
  initialVoice?: string;
  autoAdvance?: boolean;
}

export function useReaderTTS({
  jobKey,
  getSegments,
  onHighlightSegment,
  onClearHighlight,
  onSectionEnd,
  initialSpeed = 1.0,
  initialVoice = "",
  autoAdvance = true,
}: UseReaderTTSOptions) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [totalSegments, setTotalSegments] = useState(0);
  const [speed, setSpeedState] = useState(initialSpeed);
  const [voice, setVoiceState] = useState(initialVoice);
  const [error, setError] = useState<string | null>(null);

  const runSeqRef = useRef(0);
  const segmentsRef = useRef<TTSSegment[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const prefetchMapRef = useRef<Map<number, Promise<TTSSynthesizeResult>>>(new Map());

  const speedRef = useRef(speed);
  speedRef.current = speed;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;
  const autoAdvanceRef = useRef(autoAdvance);
  autoAdvanceRef.current = autoAdvance;
  const jobKeyRef = useRef(jobKey);
  jobKeyRef.current = jobKey;
  const onHighlightRef = useRef(onHighlightSegment);
  onHighlightRef.current = onHighlightSegment;
  const onClearHighlightRef = useRef(onClearHighlight);
  onClearHighlightRef.current = onClearHighlight;
  const onSectionEndRef = useRef(onSectionEnd);
  onSectionEndRef.current = onSectionEnd;
  const getSegmentsRef = useRef(getSegments);
  getSegmentsRef.current = getSegments;

  useEffect(() => {
    setSpeedState(initialSpeed || 1.0);
  }, [initialSpeed]);

  useEffect(() => {
    setVoiceState(initialVoice || "");
  }, [initialVoice]);

  const cleanupAudio = useCallback(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.src = "";
      audioRef.current = null;
    }
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    runSeqRef.current += 1;
    prefetchMapRef.current.clear();
    cleanupAudio();
    void TTSService.CancelTTS(jobKeyRef.current).catch(() => {});
    void TTSService.CancelTTS(`${jobKeyRef.current}::prefetch`).catch(() => {});
    onClearHighlightRef.current?.();
    setIsPlaying(false);
    setIsPaused(false);
    setIsSynthesizing(false);
    setActiveIndex(-1);
    setError(null);
  }, [cleanupAudio]);

  useEffect(() => {
    return () => {
      runSeqRef.current += 1;
      cleanupAudio();
      void TTSService.CancelTTS(jobKeyRef.current).catch(() => {});
      void TTSService.CancelTTS(`${jobKeyRef.current}::prefetch`).catch(() => {});
      onClearHighlightRef.current?.();
    };
  }, [cleanupAudio]);

  const requestSynthesis = useCallback((idx: number, isPrefetch: boolean): Promise<TTSSynthesizeResult> => {
    const existing = prefetchMapRef.current.get(idx);
    if (existing) return existing;
    const seg = segmentsRef.current[idx];
    if (!seg) {
      return Promise.resolve({
        audioBase64: "",
        sampleRate: 24000,
        durationSec: 0,
        cached: false,
        cancelled: true,
        errorCode: "OUT_OF_RANGE",
        error: "",
      });
    }
    const key = isPrefetch ? `${jobKeyRef.current}::prefetch` : jobKeyRef.current;
    const promise = TTSService.SynthesizeTTSSegment({
      jobKey: key,
      text: seg.text,
      voice: voiceRef.current,
      lang: "",
    });
    prefetchMapRef.current.set(idx, promise);
    return promise;
  }, []);

  const playSegmentAt = useCallback(
    async (idx: number, seq: number) => {
      if (runSeqRef.current !== seq) return;
      const segs = segmentsRef.current;
      if (idx < 0 || idx >= segs.length) {
        cleanupAudio();
        onClearHighlightRef.current?.();
        setIsPlaying(false);
        setIsPaused(false);
        setIsSynthesizing(false);
        setActiveIndex(-1);
        if (idx >= segs.length && autoAdvanceRef.current) {
          onSectionEndRef.current?.();
        }
        return;
      }

      const seg = segs[idx];
      setActiveIndex(idx);
      setIsSynthesizing(true);
      setIsPaused(false);
      setError(null);
      onHighlightRef.current?.(seg);

      let res: TTSSynthesizeResult;
      try {
        res = await requestSynthesis(idx, false);
      } catch (err) {
        if (runSeqRef.current !== seq) return;
        setIsSynthesizing(false);
        setIsPlaying(false);
        setError(err instanceof Error ? err.message : String(err));
        return;
      }

      if (runSeqRef.current !== seq) return;
      setIsSynthesizing(false);

      if (res.cancelled) {
        return;
      }
      if (res.error || !res.audioBase64) {
        setIsPlaying(false);
        setError(res.error || "TTS engine returned empty audio.");
        return;
      }

      // Kick off N+1 lookahead pre-synthesis while playing current clip
      if (idx + 1 < segs.length) {
        void requestSynthesis(idx + 1, true).catch(() => {});
      }

      cleanupAudio();
      const url = base64WavToObjectUrl(res.audioBase64);
      activeObjectUrlRef.current = url;

      const audio = new Audio(url);
      audio.playbackRate = speedRef.current;
      audioRef.current = audio;

      audio.onended = () => {
        if (runSeqRef.current !== seq) return;
        prefetchMapRef.current.delete(idx);
        void playSegmentAt(idx + 1, seq);
      };
      audio.onerror = () => {
        if (runSeqRef.current !== seq) return;
        setIsPlaying(false);
        setError("Audio playback failed.");
      };

      setIsPlaying(true);
      try {
        await audio.play();
      } catch (err) {
        if (runSeqRef.current !== seq) return;
        setIsPlaying(false);
        setError(err instanceof Error ? err.message : "Could not start audio playback.");
      }
    },
    [cleanupAudio, requestSynthesis],
  );

  const start = useCallback(
    (startIndex = 0) => {
      const segs = getSegmentsRef.current();
      if (segs.length === 0) {
        setError("No readable text found in this section.");
        return;
      }
      const seq = ++runSeqRef.current;
      prefetchMapRef.current.clear();
      cleanupAudio();
      void TTSService.CancelTTS(jobKeyRef.current).catch(() => {});
      void TTSService.CancelTTS(`${jobKeyRef.current}::prefetch`).catch(() => {});

      segmentsRef.current = segs;
      setTotalSegments(segs.length);
      const clamped = Math.max(0, Math.min(startIndex, segs.length - 1));
      void playSegmentAt(clamped, seq);
    },
    [cleanupAudio, playSegmentAt],
  );

  const startFromSnippet = useCallback(
    (snippet: string) => {
      const segs = getSegmentsRef.current();
      if (segs.length === 0) return;
      const needle = snippet.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 64);
      let idx = 0;
      if (needle) {
        const found = segs.findIndex((s) => s.text.toLowerCase().includes(needle));
        if (found >= 0) idx = found;
      }
      start(idx);
    },
    [start],
  );

  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (isPlaying && audio) {
      audio.pause();
      setIsPlaying(false);
      setIsPaused(true);
      return;
    }
    if (isPaused && audio) {
      audio.playbackRate = speedRef.current;
      void audio
        .play()
        .then(() => {
          setIsPlaying(true);
          setIsPaused(false);
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : String(err));
        });
      return;
    }
    start(activeIndex >= 0 ? activeIndex : 0);
  }, [activeIndex, isPaused, isPlaying, start]);

  const step = useCallback(
    (delta: number) => {
      const segs = segmentsRef.current;
      if (segs.length === 0) return;
      const nextIdx = Math.max(0, Math.min(activeIndex + delta, segs.length - 1));
      const seq = ++runSeqRef.current;
      cleanupAudio();
      void TTSService.CancelTTS(jobKeyRef.current).catch(() => {});
      void playSegmentAt(nextIdx, seq);
    },
    [activeIndex, cleanupAudio, playSegmentAt],
  );

  const setSpeed = useCallback((nextSpeed: number) => {
    const clamped = Math.max(0.75, Math.min(2.0, nextSpeed));
    setSpeedState(clamped);
    if (audioRef.current) {
      audioRef.current.playbackRate = clamped;
    }
  }, []);

  const setVoice = useCallback((nextVoice: string) => {
    setVoiceState(nextVoice);
    prefetchMapRef.current.clear();
  }, []);

  return {
    isActive: isPlaying || isPaused || isSynthesizing,
    isPlaying,
    isPaused,
    isSynthesizing,
    activeIndex,
    totalSegments,
    speed,
    voice,
    error,
    start,
    startFromSnippet,
    togglePlayPause,
    stop,
    prev: () => step(-1),
    next: () => step(1),
    setSpeed,
    setVoice,
  };
}
