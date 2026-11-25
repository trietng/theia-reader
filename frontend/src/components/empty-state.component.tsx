import type { ReactNode } from "react";
import styles from "./empty-state.module.css";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  variant?: "dashed" | "plain";
  className?: string;
}

export function EmptyState({
  icon,
  title,
  description,
  children,
  actions,
  variant = "dashed",
  className,
}: EmptyStateProps) {
  const rootClasses = [
    styles.Container,
    variant === "dashed" ? styles.VariantDashed : styles.VariantPlain,
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rootClasses}>
      {icon && <div className={styles.IconWrapper}>{icon}</div>}
      <h3 className={styles.Title}>{title}</h3>
      {description && <p className={styles.Description}>{description}</p>}
      {children}
      {actions && <div className={styles.Actions}>{actions}</div>}
    </div>
  );
}
