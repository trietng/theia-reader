import { Popover } from "@base-ui/react/popover";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  LoaderCircleIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  SettingsIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SquareIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import type { TTSStatusResult } from "../../bindings/theia/internal/service";
import { formatTTSVoiceLabel } from "../utils/dictionary-eligibility";
import { getReaderThemeClass, readerShellIconButtonClass } from "./reader-shell.component";
import type { ReaderTheme } from "./reading-appearance-controls.component";
import { Button } from "./shared/button.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-tts-control.module.css";

export interface ReaderTTSControlProps {
  theme: ReaderTheme;
  status: TTSStatusResult | null;
  isCheckingStatus: boolean;
  isActive: boolean;
  isPlaying: boolean;
  isPaused: boolean;
  isSynthesizing: boolean;
  activeIndex: number;
  totalSegments: number;
  speed: number;
  voice: string;
  error: string | null;
  disabled?: boolean;
  ineligibleReason?: string | null;
  onTogglePlayPause: () => void;
  onStop: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSpeedChange: (speed: number) => void;
  onVoiceChange: (voice: string) => void;
  onRecheck: () => void;
  onOpenSettings?: () => void;
}

const SPEED_OPTIONS = [0.75, 0.9, 1, 1.15, 1.25, 1.5, 1.75, 2];

export function ReaderTTSControl({
  theme,
  status,
  isCheckingStatus,
  isActive,
  isPlaying,
  isPaused,
  isSynthesizing,
  activeIndex,
  totalSegments,
  speed,
  voice,
  error,
  disabled = false,
  ineligibleReason = null,
  onTogglePlayPause,
  onStop,
  onPrev,
  onNext,
  onSpeedChange,
  onVoiceChange,
  onRecheck,
  onOpenSettings,
}: ReaderTTSControlProps) {
  const [open, setOpen] = useState(false);
  const themeClass = getReaderThemeClass(theme);
  const triggerActive = open || isActive;

  const tooltipText = ineligibleReason
    ? ineligibleReason
    : isSynthesizing
      ? "Synthesizing speech…"
      : isPlaying
        ? "Read Aloud (Playing)"
        : "Read Aloud (TTS)";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip content={tooltipText}>
        <Popover.Trigger
          className={`${readerShellIconButtonClass} ${triggerActive ? styles.TriggerActive : ""}`}
          aria-label="Read aloud"
          disabled={disabled || Boolean(ineligibleReason)}
        >
          {isSynthesizing ? (
            <LoaderCircleIcon size={17} className="theia-spin" />
          ) : (
            <Volume2Icon size={17} />
          )}
        </Popover.Trigger>
      </Tooltip>

      <Popover.Portal>
        <Popover.Positioner className={styles.Positioner} sideOffset={8} align="end">
          <Popover.Popup className={`${styles.Popup} ${themeClass}`}>
            <div className={styles.Header}>
              <Popover.Title render={<span />} className={styles.Title}>
                Read Aloud (TTS)
              </Popover.Title>
              <Popover.Close className={readerShellIconButtonClass} aria-label="Close Read Aloud panel">
                <XIcon size={14} />
              </Popover.Close>
            </div>

            {isCheckingStatus && !status ? (
              <div className={styles.CheckingRow}>
                <LoaderCircleIcon size={15} className="theia-spin" />
                <span>Checking TTS setup…</span>
              </div>
            ) : !status?.ready ? (
              <div className={styles.GateBox}>
                <p className={styles.GateDesc}>
                  Offline Read Aloud requires the shared <code>llama.cpp</code> runtime and{" "}
                  <code>ggml-org/Kokoro-82M-GGUF</code> (or a custom GGUF + mmproj pair).
                </p>

                <div className={styles.Checklist}>
                  <div className={styles.CheckItem}>
                    {status?.runtime.installed && status?.runtime.supportsAudioGen ? (
                      <CheckCircle2Icon size={14} className={styles.IconOk} />
                    ) : (
                      <AlertCircleIcon size={14} className={styles.IconWarn} />
                    )}
                    <span>
                      llama.cpp runtime{" "}
                      {status?.runtime.installed
                        ? status.runtime.supportsAudioGen
                          ? `(${status.runtime.backend})`
                          : "(Audio gen unsupported)"
                        : "(Not installed)"}
                    </span>
                  </div>
                  <div className={styles.CheckItem}>
                    {status?.model.ready ? (
                      <CheckCircle2Icon size={14} className={styles.IconOk} />
                    ) : (
                      <AlertCircleIcon size={14} className={styles.IconWarn} />
                    )}
                    <span>
                      TTS model &amp; mmproj{" "}
                      {status?.model.ready
                        ? `(${status.model.modelName})`
                        : status?.model.error
                          ? "(Custom pair invalid)"
                          : "(Not installed)"}
                    </span>
                  </div>
                </div>

                {status?.runtime.error && <p className={styles.ErrorText}>{status.runtime.error}</p>}
                {status?.model.error && <p className={styles.ErrorText}>{status.model.error}</p>}

                <div className={styles.ActionsRow}>
                  {onOpenSettings && (
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        setOpen(false);
                        onOpenSettings();
                      }}
                    >
                      <SettingsIcon size={13} />
                      <span>Open Local AI Settings</span>
                    </Button>
                  )}
                  <Button variant="secondary" size="sm" onClick={onRecheck}>
                    <RefreshCwIcon size={12} />
                    <span>Re-check</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className={styles.ControlsBody}>
                <div className={styles.PlaybackControls}>
                  <Tooltip content="Previous sentence" side="top">
                    <button
                      type="button"
                      className={styles.TransportBtn}
                      disabled={!isActive || activeIndex <= 0}
                      onClick={onPrev}
                      aria-label="Previous sentence"
                    >
                      <SkipBackIcon size={15} />
                    </button>
                  </Tooltip>

                  <Button variant="primary" size="sm" onClick={onTogglePlayPause}>
                    {isSynthesizing ? (
                      <LoaderCircleIcon size={14} className="theia-spin" />
                    ) : isPlaying ? (
                      <PauseIcon size={14} />
                    ) : (
                      <PlayIcon size={14} />
                    )}
                    <span>
                      {isSynthesizing
                        ? "Synthesizing…"
                        : isPlaying
                          ? "Pause"
                          : isPaused
                            ? "Resume"
                            : "Start Reading"}
                    </span>
                  </Button>

                  <Tooltip content="Next sentence" side="top">
                    <button
                      type="button"
                      className={styles.TransportBtn}
                      disabled={!isActive || activeIndex >= totalSegments - 1}
                      onClick={onNext}
                      aria-label="Next sentence"
                    >
                      <SkipForwardIcon size={15} />
                    </button>
                  </Tooltip>

                  {isActive && (
                    <Tooltip content="Stop Read Aloud" side="top">
                      <button
                        type="button"
                        className={styles.TransportBtn}
                        onClick={onStop}
                        aria-label="Stop Read Aloud"
                      >
                        <SquareIcon size={13} />
                      </button>
                    </Tooltip>
                  )}
                </div>

                {isActive && totalSegments > 0 && (
                  <div className={styles.ProgressMeta}>
                    Segment {Math.max(1, activeIndex + 1)} of {totalSegments}
                  </div>
                )}

                <div className={styles.OptionsGrid}>
                  <div className={styles.FieldRow}>
                    <label className={styles.FieldLabel} htmlFor="reader-tts-speed">
                      Speed
                    </label>
                    <select
                      id="reader-tts-speed"
                      className={styles.Select}
                      value={speed}
                      onChange={(e) => onSpeedChange(Number(e.target.value))}
                    >
                      {SPEED_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}×
                        </option>
                      ))}
                    </select>
                  </div>

                  {status.voices && status.voices.length > 0 && (
                    <div className={styles.FieldRow}>
                      <label className={styles.FieldLabel} htmlFor="reader-tts-voice">
                        Voice
                      </label>
                      <select
                        id="reader-tts-voice"
                        className={styles.Select}
                        value={voice || status.voices[0]}
                        onChange={(e) => onVoiceChange(e.target.value)}
                      >
                        {status.voices.map((v) => (
                          <option key={v} value={v}>
                            {formatTTSVoiceLabel(v)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {error && <p className={styles.ErrorText}>{error}</p>}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface ReaderTTSMiniPlayerProps {
  theme: ReaderTheme;
  isActive: boolean;
  isPlaying: boolean;
  isSynthesizing: boolean;
  activeIndex: number;
  totalSegments: number;
  speed: number;
  onTogglePlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStop: () => void;
  onSpeedChange: (speed: number) => void;
}

export function ReaderTTSMiniPlayer({
  theme,
  isActive,
  isPlaying,
  isSynthesizing,
  activeIndex,
  totalSegments,
  speed,
  onTogglePlayPause,
  onPrev,
  onNext,
  onStop,
  onSpeedChange,
}: ReaderTTSMiniPlayerProps) {
  if (!isActive) return null;
  const themeClass = getReaderThemeClass(theme);

  const cycleSpeed = () => {
    const idx = SPEED_OPTIONS.indexOf(speed);
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    onSpeedChange(next);
  };

  return (
    <div className={`${styles.MiniPlayer} ${themeClass}`} role="region" aria-label="Read Aloud controls">
      <Tooltip content="Previous sentence" side="top">
        <button
          type="button"
          className={styles.TransportBtn}
          disabled={activeIndex <= 0}
          onClick={onPrev}
          aria-label="Previous sentence"
        >
          <SkipBackIcon size={14} />
        </button>
      </Tooltip>

      <Tooltip content={isPlaying ? "Pause" : "Resume"} side="top">
        <button
          type="button"
          className={styles.MiniPlayBtn}
          onClick={onTogglePlayPause}
          aria-label={isPlaying ? "Pause Read Aloud" : "Resume Read Aloud"}
        >
          {isSynthesizing ? (
            <LoaderCircleIcon size={14} className="theia-spin" />
          ) : isPlaying ? (
            <PauseIcon size={14} />
          ) : (
            <PlayIcon size={14} />
          )}
        </button>
      </Tooltip>

      <Tooltip content="Next sentence" side="top">
        <button
          type="button"
          className={styles.TransportBtn}
          disabled={activeIndex >= totalSegments - 1}
          onClick={onNext}
          aria-label="Next sentence"
        >
          <SkipForwardIcon size={14} />
        </button>
      </Tooltip>

      <span className={styles.MiniCounter}>
        {isSynthesizing ? "Synthesizing…" : `${Math.max(1, activeIndex + 1)} / ${totalSegments}`}
      </span>

      <Tooltip content="Cycle playback speed" side="top">
        <button
          type="button"
          className={styles.SpeedChip}
          onClick={cycleSpeed}
          aria-label="Cycle playback speed"
        >
          {speed}×
        </button>
      </Tooltip>

      <Tooltip content="Stop Read Aloud" side="top">
        <button
          type="button"
          className={styles.TransportBtn}
          onClick={onStop}
          aria-label="Stop Read Aloud"
        >
          <XIcon size={14} />
        </button>
      </Tooltip>
    </div>
  );
}
