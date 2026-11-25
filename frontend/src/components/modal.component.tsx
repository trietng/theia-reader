import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Dialog } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import {
  type CSSProperties,
  type FormEventHandler,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import styles from "./modal.module.css";

export type ModalVariant = "dialog" | "alert";
export type ModalSize = "sm" | "md" | "lg";

export interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  footerStart?: ReactNode;
  variant?: ModalVariant;
  size?: ModalSize;
  closeLabel?: string;
  closeDisabled?: boolean;
  noBodyPadding?: boolean;
  draggable?: boolean;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  popupClassName?: string;
  bodyClassName?: string;
}

const SIZE_CLASS: Record<ModalSize, string> = {
  sm: styles.SizeSm,
  md: styles.SizeMd,
  lg: styles.SizeLg,
};

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  footerStart,
  variant = "dialog",
  size = "sm",
  closeLabel = "Close dialog",
  closeDisabled = false,
  noBodyPadding = false,
  draggable = true,
  onSubmit,
  popupClassName,
  bodyClassName,
}: ModalProps) {
  const popupRef = useRef<HTMLDivElement>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // Reset position when opening/closing and cancel any active drag on unmount
  useEffect(() => {
    if (!open) {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      setIsDragging(false);
      setDragOffset({ x: 0, y: 0 });
    }
  }, [open]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleHeaderPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (!draggable || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, a, input, select, textarea, [role='button']")) {
        return;
      }

      const popupEl = popupRef.current;
      if (!popupEl) return;

      e.preventDefault();
      dragCleanupRef.current?.();

      const startClientX = e.clientX;
      const startClientY = e.clientY;
      const startOffsetX = dragOffset.x;
      const startOffsetY = dragOffset.y;
      const rect = popupEl.getBoundingClientRect();
      const baseLeft = rect.left - startOffsetX;
      const baseTop = rect.top - startOffsetY;
      const popupWidth = rect.width;

      setIsDragging(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startClientX;
        const dy = moveEvent.clientY - startClientY;

        const minVisibleX = Math.min(120, popupWidth);
        const minLeft = minVisibleX - popupWidth;
        const maxLeft = window.innerWidth - minVisibleX;
        const minTop = 8;
        const maxTop = Math.max(minTop, window.innerHeight - 48);

        const clampedLeft = Math.min(maxLeft, Math.max(minLeft, baseLeft + startOffsetX + dx));
        const clampedTop = Math.min(maxTop, Math.max(minTop, baseTop + startOffsetY + dy));

        setDragOffset({
          x: Math.round(clampedLeft - baseLeft),
          y: Math.round(clampedTop - baseTop),
        });
      };

      const stopDrag = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", stopDrag);
        window.removeEventListener("pointercancel", stopDrag);
        dragCleanupRef.current = null;
        setIsDragging(false);
      };

      dragCleanupRef.current = stopDrag;
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", stopDrag);
      window.addEventListener("pointercancel", stopDrag);
    },
    [draggable, dragOffset.x, dragOffset.y],
  );

  const handleHeaderDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!draggable) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, a, input, select, textarea, [role='button']")) {
        return;
      }
      setDragOffset({ x: 0, y: 0 });
    },
    [draggable],
  );

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && closeDisabled) return;
    onOpenChange(nextOpen);
  };

  const popupStyle = {
    "--modal-drag-x": `${dragOffset.x}px`,
    "--modal-drag-y": `${dragOffset.y}px`,
  } as CSSProperties;

  const popupClasses = [
    styles.Popup,
    SIZE_CLASS[size],
    isDragging ? styles.PopupDragging : "",
    popupClassName ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const headerClasses = [
    styles.Header,
    draggable ? styles.HeaderDraggable : "",
    isDragging ? styles.HeaderDragging : "",
  ]
    .filter(Boolean)
    .join(" ");

  const bodyClasses = [
    noBodyPadding ? styles.BodyFlush : styles.Body,
    bodyClassName ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  const hasFooter = Boolean(footer || footerStart);

  const renderDescription = () => {
    if (!description) return null;
    return variant === "alert" ? (
      <AlertDialog.Description className={styles.Description}>{description}</AlertDialog.Description>
    ) : (
      <Dialog.Description className={styles.Description}>{description}</Dialog.Description>
    );
  };

  const bodyAndFooter = (
    <>
      <div className={bodyClasses}>
        {renderDescription()}
        {children}
      </div>
      {hasFooter && (
        <div className={`${styles.Footer} ${footerStart ? styles.FooterSplit : ""}`}>
          {footerStart && <div className={styles.FooterStart}>{footerStart}</div>}
          <div className={styles.FooterActions}>{footer}</div>
        </div>
      )}
    </>
  );

  const content = (
    <>
      <div
        className={headerClasses}
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={handleHeaderDoubleClick}
      >
        {variant === "alert" ? (
          <AlertDialog.Title className={styles.Title}>{title}</AlertDialog.Title>
        ) : (
          <Dialog.Title className={styles.Title}>{title}</Dialog.Title>
        )}
        {variant === "alert" ? (
          <AlertDialog.Close
            className={styles.CloseBtn}
            aria-label={closeLabel}
            disabled={closeDisabled}
          >
            <XIcon size={16} />
          </AlertDialog.Close>
        ) : (
          <Dialog.Close
            className={styles.CloseBtn}
            aria-label={closeLabel}
            disabled={closeDisabled}
          >
            <XIcon size={16} />
          </Dialog.Close>
        )}
      </div>

      {onSubmit ? (
        <form className={styles.Form} onSubmit={onSubmit}>
          {bodyAndFooter}
        </form>
      ) : (
        bodyAndFooter
      )}
    </>
  );

  if (variant === "alert") {
    return (
      <AlertDialog.Root open={open} onOpenChange={handleOpenChange}>
        <AlertDialog.Portal>
          <AlertDialog.Backdrop className={styles.Backdrop} />
          <AlertDialog.Popup ref={popupRef} className={popupClasses} style={popupStyle}>
            {content}
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={styles.Backdrop} />
        <Dialog.Popup ref={popupRef} className={popupClasses} style={popupStyle}>
          {content}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
