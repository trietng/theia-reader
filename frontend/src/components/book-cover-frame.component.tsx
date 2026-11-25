import styles from "./book-cover-frame.module.css";

export interface BookCoverFrameProps {
  src?: string | null;
  alt: string;
  title: string;
  subtitle?: string;
  tags?: string[];
  fallbackBg: string;
  fit?: "cover" | "contain";
  compact?: boolean;
  loadingPlaceholder?: boolean;
  lazy?: boolean;
  onImageError?: () => void;
  className?: string;
}

export function BookCoverFrame({
  src,
  alt,
  title,
  subtitle,
  tags,
  fallbackBg,
  fit = "cover",
  compact = false,
  loadingPlaceholder = false,
  lazy = false,
  onImageError,
  className,
}: BookCoverFrameProps) {
  if (loadingPlaceholder) {
    return (
      <div
        className={`${styles.ImageFrame} ${fit === "contain" ? styles.ImageFrameContain : ""} ${className ?? ""}`}
      />
    );
  }

  if (src && src.trim()) {
    return (
      <div
        className={`${styles.ImageFrame} ${fit === "contain" ? styles.ImageFrameContain : ""} ${className ?? ""}`}
      >
        <img
          src={src}
          alt={alt}
          loading={lazy ? "lazy" : undefined}
          className={fit === "contain" ? styles.ImageContain : styles.ImageCover}
          onError={onImageError}
        />
      </div>
    );
  }

  return (
    <div
      className={`${styles.Fallback} ${compact ? styles.FallbackCompact : ""} ${className ?? ""}`}
      style={{ background: fallbackBg }}
    >
      <div className={compact ? styles.SpineCompact : styles.Spine} />
      <div className={styles.FallbackContent}>
        {tags && tags.length > 0 && (
          <div className={styles.TagList}>
            {tags.map((tag) => (
              <span key={tag} className={styles.Tag}>
                {tag}
              </span>
            ))}
          </div>
        )}
        <h4 className={compact ? styles.TitleCompact : styles.Title}>{title}</h4>
        {subtitle && (
          <p className={compact ? styles.SubtitleCompact : styles.Subtitle}>{subtitle}</p>
        )}
      </div>
    </div>
  );
}
