import { Slider } from "@base-ui/react/slider";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import styles from "./reading-appearance-controls.module.css";

export type ReaderTheme = "parchment" | "crisp" | "sepia" | "night";
export type LayoutFlow = "paginated" | "scrolled";
export type FontFamily = "Literata" | "Hanken Grotesk" | "Georgia" | "serif";

export interface ReadingAppearanceValue {
  theme: ReaderTheme;
  fontFamily: FontFamily;
  fontSize: number;
  lineHeight: number;
  isJustified: boolean;
  layoutFlow: LayoutFlow;
}

export interface ReadingAppearanceControlsProps {
  value: ReadingAppearanceValue;
  onChange: (next: ReadingAppearanceValue) => void;
  lockedLayoutFlow?: LayoutFlow;
}

const FONT_OPTIONS: Array<{ value: FontFamily; label: string; styleFont: string }> = [
  { value: "Literata", label: "Literata", styleFont: "Literata, serif" },
  { value: "Hanken Grotesk", label: "Hanken Sans", styleFont: "Hanken Grotesk, sans-serif" },
  { value: "Georgia", label: "Georgia", styleFont: "Georgia, serif" },
  { value: "serif", label: "Classic Serif", styleFont: "serif" },
];

const THEME_OPTIONS: Array<{ value: ReaderTheme; label: string; bg: string; fg: string }> = [
  { value: "parchment", label: "Parchment", bg: "#fbf8f1", fg: "#24272a" },
  { value: "crisp", label: "Crisp", bg: "#ffffff", fg: "#191c1f" },
  { value: "sepia", label: "Sepia", bg: "#f4ebd9", fg: "#382e2b" },
  { value: "night", label: "Night", bg: "#1a1c1e", fg: "#dcd7ce" },
];

export function ReadingAppearanceControls({
  value,
  onChange,
  lockedLayoutFlow,
}: ReadingAppearanceControlsProps) {
  const effectiveLayoutFlow = lockedLayoutFlow ?? value.layoutFlow;
  return (
    <div>
      {/* Typeface Selection */}
      <div className={styles.Section}>
        <span className={styles.SectionLabel}>Typeface</span>
        <ToggleGroup
          className={styles.ButtonGroup}
          value={[value.fontFamily]}
          onValueChange={(vals) => {
            const next = vals.find((v) => v !== value.fontFamily) ?? vals[0];
            if (next) {
              onChange({ ...value, fontFamily: next as FontFamily });
            }
          }}
        >
          {FONT_OPTIONS.map((opt) => (
            <Toggle
              key={opt.value}
              value={opt.value}
              className={styles.ChoiceButton}
              style={{ fontFamily: opt.styleFont }}
            >
              {opt.label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>

      {/* Font Size Slider */}
      <div className={styles.Section}>
        <div className={styles.SectionHeaderRow}>
          <span className={styles.SectionLabel}>Font Size</span>
          <span className={styles.ValueBadge}>{value.fontSize}px</span>
        </div>
        <Slider.Root
          className={styles.SliderRoot}
          min={13}
          max={28}
          step={1}
          value={value.fontSize}
          onValueChange={(nextVal) => {
            const nextSize = Array.isArray(nextVal) ? nextVal[0] : nextVal;
            if (typeof nextSize === "number") {
              onChange({ ...value, fontSize: nextSize });
            }
          }}
        >
          <Slider.Control className={styles.SliderControl}>
            <Slider.Track className={styles.SliderTrack}>
              <Slider.Indicator className={styles.SliderIndicator} />
              <Slider.Thumb className={styles.SliderThumb} aria-label="Font size" />
            </Slider.Track>
          </Slider.Control>
        </Slider.Root>
      </div>

      {/* Line Spacing */}
      <div className={styles.Section}>
        <span className={styles.SectionLabel}>Line Spacing</span>
        <ToggleGroup
          className={styles.ButtonGroup}
          value={[String(value.lineHeight)]}
          onValueChange={(vals) => {
            const next = vals.find((v) => v !== String(value.lineHeight)) ?? vals[0];
            if (next) {
              onChange({ ...value, lineHeight: parseFloat(next) });
            }
          }}
        >
          <Toggle value="1.4" className={styles.ChoiceButton}>
            Compact (1.4)
          </Toggle>
          <Toggle value="1.65" className={styles.ChoiceButton}>
            Relaxed (1.65)
          </Toggle>
        </ToggleGroup>
      </div>

      {/* Layout Flow */}
      <div className={styles.Section}>
        <div className={styles.SectionHeaderRow}>
          <span className={styles.SectionLabel}>Layout View</span>
          {lockedLayoutFlow && <span className={styles.LockedBadge}>Locked</span>}
        </div>
        <ToggleGroup
          className={styles.ButtonGroup}
          disabled={Boolean(lockedLayoutFlow)}
          value={[effectiveLayoutFlow]}
          onValueChange={(vals) => {
            if (lockedLayoutFlow) return;
            const next = vals.find((v) => v !== effectiveLayoutFlow) ?? vals[0];
            if (next) {
              onChange({ ...value, layoutFlow: next as LayoutFlow });
            }
          }}
        >
          <Toggle
            value="paginated"
            className={styles.ChoiceButton}
            disabled={Boolean(lockedLayoutFlow)}
          >
            Paginated
          </Toggle>
          <Toggle
            value="scrolled"
            className={styles.ChoiceButton}
            disabled={Boolean(lockedLayoutFlow)}
          >
            Scrolled
          </Toggle>
        </ToggleGroup>
      </div>

      {/* Text Alignment */}
      <div className={styles.Section}>
        <span className={styles.SectionLabel}>Justification</span>
        <ToggleGroup
          className={styles.ButtonGroup}
          value={[value.isJustified ? "justified" : "left"]}
          onValueChange={(vals) => {
            const current = value.isJustified ? "justified" : "left";
            const next = vals.find((v) => v !== current) ?? vals[0];
            if (next) {
              onChange({ ...value, isJustified: next === "justified" });
            }
          }}
        >
          <Toggle value="justified" className={styles.ChoiceButton}>
            Justified
          </Toggle>
          <Toggle value="left" className={styles.ChoiceButton}>
            Left Aligned
          </Toggle>
        </ToggleGroup>
      </div>

      {/* Theme Atmosphere */}
      <div className={styles.Section}>
        <span className={styles.SectionLabel}>Atmosphere</span>
        <ToggleGroup
          className={styles.ThemeGrid}
          value={[value.theme]}
          onValueChange={(vals) => {
            const next = vals.find((v) => v !== value.theme) ?? vals[0];
            if (next) {
              onChange({ ...value, theme: next as ReaderTheme });
            }
          }}
        >
          {THEME_OPTIONS.map((t) => (
            <Toggle
              key={t.value}
              value={t.value}
              className={styles.ThemeBtn}
              style={{
                backgroundColor: t.bg,
                color: t.fg,
              }}
            >
              {t.label}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}
