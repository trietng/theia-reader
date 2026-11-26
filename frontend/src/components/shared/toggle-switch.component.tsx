import { Switch } from "@base-ui/react/switch";
import styles from "./toggle-switch.module.css";

export interface ToggleSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  ariaLabel: string;
  size?: "sm" | "md";
  disabled?: boolean;
}

export function ToggleSwitch({
  checked,
  onCheckedChange,
  ariaLabel,
  size = "md",
  disabled = false,
}: ToggleSwitchProps) {
  return (
    <Switch.Root
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      className={`${styles.Root} ${size === "sm" ? styles.SizeSm : ""}`}
      aria-label={ariaLabel}
    >
      <Switch.Thumb className={`${styles.Thumb} ${size === "sm" ? styles.ThumbSm : ""}`} />
    </Switch.Root>
  );
}
