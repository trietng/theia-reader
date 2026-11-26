import { detectIsMac, getShortcutGroups } from "../utils/shortcuts";
import { Button } from "./shared/button.component";
import { Modal } from "./shared/modal.component";
import styles from "./keyboard-shortcuts-modal.module.css";

export interface KeyboardShortcutsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function KeyboardShortcutsModal({
  open,
  onOpenChange,
}: KeyboardShortcutsModalProps) {
  const isMac = detectIsMac();
  const groups = getShortcutGroups(isMac);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Keyboard Shortcuts"
      closeLabel="Close keyboard shortcuts"
      size="md"
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      }
    >
      <div className={styles.Container}>
        {groups.map((group) => (
          <section key={group.title} className={styles.Section}>
            <h4 className={styles.SectionHeading}>{group.title}</h4>
            <div className={styles.List}>
              {group.items.map((item) => (
                <div key={item.id} className={styles.Row}>
                  <span className={styles.Label}>{item.label}</span>
                  <span className={styles.Keys}>
                    {item.keys.map((key, idx) => (
                      <span key={`${key}-${idx}`} className={styles.KeyGroup}>
                        {idx > 0 && <span className={styles.KeyPlus}>+</span>}
                        <kbd className={styles.Keycap}>{key}</kbd>
                      </span>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Modal>
  );
}
