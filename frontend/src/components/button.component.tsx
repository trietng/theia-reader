import type { ButtonHTMLAttributes } from "react";
import styles from "./button.module.css";

export type ButtonVariant = "primary" | "secondary" | "danger" | "danger-outline" | "success";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: styles.Primary,
  secondary: styles.Secondary,
  danger: styles.Danger,
  "danger-outline": styles.DangerOutline,
  success: styles.Success,
};

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: styles.SizeSm,
  md: styles.SizeMd,
  lg: styles.SizeLg,
};

export function Button({
  variant = "secondary",
  size = "md",
  type = "button",
  className,
  ...props
}: ButtonProps) {
  const classes = [styles.Base, VARIANT_CLASS[variant], SIZE_CLASS[size], className ?? ""]
    .filter(Boolean)
    .join(" ");

  return <button type={type} className={classes} {...props} />;
}
