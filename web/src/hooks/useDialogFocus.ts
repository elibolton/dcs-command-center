import { useEffect, useRef } from 'react';

/**
 * Keyboard handling for the map's side panels (non-modal dialogs): focus moves into the panel when it
 * opens, Escape inside it closes it, and focus returns to where it was when it closes.
 */
export function useDialogFocus<T extends HTMLElement>(onClose: () => void, open = true) {
  const ref = useRef<T>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Panels only open on a user action (a click, or Enter in the unit search): take focus, no scrolling
    el.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    el.addEventListener('keydown', onKey);
    return () => {
      el.removeEventListener('keydown', onKey);
      // Hand focus back if it was in the panel: by now the panel may already be gone, which leaves focus
      // on <body>. If the user clicked somewhere else, leave focus there.
      const active = document.activeElement;
      const lost = !active || active === document.body || el.contains(active);
      if (lost && previous?.isConnected) previous.focus({ preventScroll: true });
      else if (lost && previous?.matches('[aria-label="List view"], [data-list-opener]')) {
        document.querySelector<HTMLElement>('[data-list-opener]')?.focus({preventScroll:true});
      }
    };
  }, [open]);

  return ref;
}
