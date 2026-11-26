import { Popover } from "@base-ui/react/popover";
import {
  AlertCircleIcon,
  CheckCircle2Icon,
  LanguagesIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SettingsIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import type {
  SupportedTranslationLanguage,
  TranslationStatusResult,
} from "../../bindings/theia/internal/service";
import { Button } from "./shared/button.component";
import { Modal } from "./shared/modal.component";
import { getReaderThemeClass, readerShellIconButtonClass } from "./reader-shell.component";
import type { ReaderTheme } from "./reading-appearance-controls.component";
import { Tooltip } from "./shared/tooltip.component";
import styles from "./reader-translation-control.module.css";

export type TranslationDisplayMode = "original" | "translated" | "bilingual";

export interface ReaderTranslationControlProps {
  theme: ReaderTheme;
  status: TranslationStatusResult | null;
  isCheckingStatus: boolean;
  languages: SupportedTranslationLanguage[];
  targetLang: string;
  onTargetLangChange: (lang: string) => void;
  displayMode: TranslationDisplayMode;
  onDisplayModeChange: (mode: TranslationDisplayMode) => void;
  isTranslating: boolean;
  progress: { completed: number; total: number } | null;
  hasTranslation: boolean;
  isCached: boolean;
  bookTranslationCount?: number;
  isClearing?: boolean;
  error: string | null;
  disabled?: boolean;
  actionLabel?: string;
  onTranslate: (force: boolean) => void;
  onCancel: () => void;
  onClearCurrent?: () => Promise<void> | void;
  onClearAll?: () => Promise<void> | void;
  onRecheck: () => void;
  onOpenSettings?: () => void;
}

export function ReaderTranslationControl({
  theme,
  status,
  isCheckingStatus,
  languages,
  targetLang,
  onTargetLangChange,
  displayMode,
  onDisplayModeChange,
  isTranslating,
  progress,
  hasTranslation,
  isCached,
  bookTranslationCount = 0,
  isClearing = false,
  error,
  disabled = false,
  actionLabel = "Translate Chapter",
  onTranslate,
  onCancel,
  onClearCurrent,
  onClearAll,
  onRecheck,
  onOpenSettings,
}: ReaderTranslationControlProps) {
  const [open, setOpen] = useState(false);
  const [isConfirmClearAllOpen, setIsConfirmClearAllOpen] = useState(false);
  const themeClass = getReaderThemeClass(theme);
  const effectiveMode: TranslationDisplayMode = hasTranslation ? displayMode : "original";
  const isActive = open || isTranslating || (effectiveMode !== "original" && hasTranslation);

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
      : 0;

  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
      <Tooltip content={isTranslating ? "Translating…" : "Translate Chapter"}>
        <Popover.Trigger
          className={`${readerShellIconButtonClass} ${isActive ? styles.TriggerActive : ""}`}
          aria-label="Translate chapter"
          disabled={disabled}
        >
          {isTranslating ? (
            <LoaderCircleIcon size={17} className="theia-spin" />
          ) : (
            <LanguagesIcon size={17} />
          )}
        </Popover.Trigger>
      </Tooltip>

      <Popover.Portal>
        <Popover.Positioner className={styles.Positioner} sideOffset={8} align="end">
          <Popover.Popup className={`${styles.Popup} ${themeClass}`}>
            <div className={styles.Header}>
              <Popover.Title render={<span />} className={styles.Title}>
                Chapter Translation
              </Popover.Title>
              <Popover.Close className={readerShellIconButtonClass} aria-label="Close translation panel">
                <XIcon size={14} />
              </Popover.Close>
            </div>

            {isCheckingStatus && !status ? (
              <div className={styles.CheckingRow}>
                <LoaderCircleIcon size={15} className="theia-spin" />
                <span>Checking translation setup…</span>
              </div>
            ) : !status?.ready ? (
              <div className={styles.GateBox}>
                <p className={styles.GateDesc}>
                  Local chapter translation requires the <code>llama.cpp</code> runtime and a GGUF
                  model (<code>Hy-MT3-1.8B-Q4_K_M</code> or your own).
                </p>

                <div className={styles.Checklist}>
                  <div className={styles.CheckItem}>
                    {status?.runtime.installed ? (
                      <CheckCircle2Icon size={14} className={styles.IconOk} />
                    ) : (
                      <AlertCircleIcon size={14} className={styles.IconWarn} />
                    )}
                    <span>
                      llama.cpp runtime{" "}
                      {status?.runtime.installed
                        ? `(${status.runtime.backend})`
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
                      GGUF model{" "}
                      {status?.model.ready
                        ? `(${status.model.modelName})`
                        : status?.model.customModelError
                          ? "(Custom model invalid)"
                          : "(Not installed)"}
                    </span>
                  </div>
                </div>

                {status?.model.customModelError && (
                  <p className={styles.ErrorText}>{status.model.customModelError}</p>
                )}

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
                      <span>Open Translation Settings</span>
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isCheckingStatus}
                    onClick={onRecheck}
                  >
                    <RefreshCwIcon size={12} className={isCheckingStatus ? "theia-spin" : undefined} />
                    <span>Re-check</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div className={styles.ReadyBody}>
                <div className={styles.MetaRow}>
                  <Tooltip content={status.model.modelPath}>
                    <span className={styles.ModelPill}>
                      {status.model.modelName}
                    </span>
                  </Tooltip>
                  {isCached && hasTranslation && (
                    <span className={styles.CachedPill}>CACHED</span>
                  )}
                </div>

                <label className={styles.Field}>
                  <span className={styles.FieldLabel}>Target Language</span>
                  <select
                    className={styles.Select}
                    value={targetLang}
                    disabled={isTranslating || isClearing}
                    onChange={(e) => onTargetLangChange(e.target.value)}
                  >
                    {languages.map((lang) => (
                      <option key={lang.code} value={lang.name}>
                        {lang.name}
                      </option>
                    ))}
                  </select>
                </label>

                <div className={styles.Field}>
                  <span className={styles.FieldLabel}>Display Mode</span>
                  <div className={styles.Segmented} role="group" aria-label="Translation display mode">
                    {(
                      [
                        { id: "original", label: "Original" },
                        { id: "translated", label: "Translated" },
                        { id: "bilingual", label: "Bilingual" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`${styles.SegmentBtn} ${
                          effectiveMode === opt.id ? styles.SegmentBtnActive : ""
                        }`}
                        disabled={
                          isTranslating ||
                          isClearing ||
                          (opt.id !== "original" && !hasTranslation)
                        }
                        onClick={() => onDisplayModeChange(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {isTranslating && (
                  <div className={styles.ProgressBox}>
                    <div className={styles.ProgressMeta}>
                      <span>
                        {progress && progress.total > 0
                          ? `Translating ${progress.completed} / ${progress.total} paragraphs…`
                          : "Loading model & starting…"}
                      </span>
                      {progress && progress.total > 0 && <span>{pct}%</span>}
                    </div>
                    <div className={styles.ProgressTrack}>
                      <div
                        className={styles.ProgressFill}
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                )}

                {error && <p className={styles.ErrorText}>{error}</p>}

                <div className={styles.ActionsRow}>
                  {isTranslating ? (
                    <Button variant="secondary" size="sm" onClick={onCancel}>
                      <SquareIcon size={11} />
                      <span>Stop</span>
                    </Button>
                  ) : (
                    <>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={disabled || isClearing}
                        onClick={() => onTranslate(false)}
                      >
                        <LanguagesIcon size={13} />
                        <span>{hasTranslation ? "Show Translation" : actionLabel}</span>
                      </Button>
                      {hasTranslation && (
                        <Tooltip content="Re-run local translation and overwrite cache">
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={disabled || isClearing}
                            onClick={() => onTranslate(true)}
                          >
                            <RefreshCwIcon size={12} />
                            <span>Retranslate</span>
                          </Button>
                        </Tooltip>
                      )}
                    </>
                  )}
                </div>

                {(onClearCurrent || onClearAll) && (
                  <div className={styles.CacheActionsRow}>
                    <Tooltip content={`Clear cached ${targetLang} translation for current chapter`}>
                      <Button
                        variant="danger-outline"
                        size="sm"
                        disabled={!hasTranslation || isTranslating || isClearing || !onClearCurrent}
                        onClick={() => void onClearCurrent?.()}
                      >
                        <Trash2Icon size={12} />
                        <span>Clear Current</span>
                      </Button>
                    </Tooltip>
                    <Tooltip content="Clear all cached translations for this book">
                      <Button
                        variant="danger-outline"
                        size="sm"
                        disabled={
                          isTranslating ||
                          isClearing ||
                          !onClearAll ||
                          bookTranslationCount <= 0
                        }
                        onClick={() => {
                          setOpen(false);
                          setIsConfirmClearAllOpen(true);
                        }}
                      >
                        <Trash2Icon size={12} />
                        <span>
                          {bookTranslationCount > 0
                            ? `Clear All (${bookTranslationCount})`
                            : "Clear All"}
                        </span>
                      </Button>
                    </Tooltip>
                  </div>
                )}
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
      </Popover.Root>

      <Modal
        variant="alert"
        size="sm"
        open={isConfirmClearAllOpen}
        onOpenChange={(next) => {
          if (!next && !isClearing) setIsConfirmClearAllOpen(false);
        }}
        title="Clear All Translations"
        closeDisabled={isClearing}
        popupClassName={`${styles.ConfirmModalPopup} ${themeClass}`}
        description={
          <>
            Delete all{" "}
            <strong>
              {bookTranslationCount}{" "}
              {bookTranslationCount === 1 ? "cached translation" : "cached translations"}
            </strong>{" "}
            for this book across all chapters and languages? Original text will not be affected.
          </>
        }
        footer={
          <>
            <Button
              variant="secondary"
              disabled={isClearing}
              onClick={() => setIsConfirmClearAllOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={isClearing}
              onClick={async () => {
                await onClearAll?.();
                setIsConfirmClearAllOpen(false);
              }}
            >
              <Trash2Icon size={14} />
              <span>{isClearing ? "Clearing…" : "Clear All"}</span>
            </Button>
          </>
        }
      />
    </>
  );
}
