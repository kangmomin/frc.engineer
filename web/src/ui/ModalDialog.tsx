import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  labelledBy?: string;
  label?: string;
  onDismiss: () => void;
}

// Chrome can move focus into the browser chrome at the first/last control
// even with a modal dialog. Keep normal Tab order between those boundaries.
// Recompute on Tab so loading, disabled and conditional controls are respected.
function loopTab(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
  const dialog = event.currentTarget;
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
  )).filter(element => element.tabIndex >= 0 && !element.matches(':disabled')
    && !element.closest('[inert]') && element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
  const edge = event.shiftKey ? controls[0] : controls[controls.length - 1];
  if (!controls.length || document.activeElement === edge || document.activeElement === dialog) {
    event.preventDefault();
    const target = event.shiftKey ? controls[controls.length - 1] : controls[0];
    (target ?? dialog).focus();
  }
}

/** A native modal keeps the background inert even across React portals. */
export function ModalDialog({ children, className, style, labelledBy, label, onDismiss }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className={className}
      style={style}
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-label={label}
      onKeyDown={loopTab}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onDismiss();
      }}
    >
      {children}
    </dialog>
  );
}
