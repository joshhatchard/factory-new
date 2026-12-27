// Keyboard movement for the ticket list, and focus that survives rows moving
// between groups when new state arrives.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

const TYPING = 'input, textarea, [contenteditable], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]';

export function useListKeys(list: RefObject<HTMLElement | null>, active: boolean, selected: number | null, close: () => void) {
  const focused = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!active || !focused.current || document.activeElement !== document.body) return;
    list.current?.querySelector<HTMLElement>(`[data-row="${focused.current}"]`)?.focus({ preventScroll: true });
  });

  useEffect(() => {
    if (!active) return;
    const remember = (e: Event) => {
      focused.current = (e.target as Element).closest?.('[data-row]')?.getAttribute('data-row') || null;
    };
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      // Radix marks Escape as handled when it closes a dialog, menu or select.
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || target.closest(TYPING)) return;
      if (e.key === 'Escape' && selected !== null) {
        e.preventDefault();
        close();
        list.current?.querySelector<HTMLElement>(`[data-row="${selected}"]`)?.focus();
        return;
      }
      const step = ['ArrowDown', 'j', 'J'].includes(e.key) ? 1 : ['ArrowUp', 'k', 'K'].includes(e.key) ? -1 : 0;
      const inList = list.current?.contains(target);
      if (!step || (!inList && target !== document.body)) return;
      const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-row]') || [])];
      if (!rows.length) return;
      e.preventDefault();
      const at = rows.indexOf(target.closest<HTMLElement>('[data-row]')!);
      const from = at >= 0 ? at : rows.findIndex((r) => r.dataset.row === String(selected));
      rows[Math.max(0, Math.min(rows.length - 1, from < 0 ? 0 : from + step))].focus();
    };
    document.addEventListener('focusin', remember);
    document.addEventListener('pointerdown', remember);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('focusin', remember);
      document.removeEventListener('pointerdown', remember);
      window.removeEventListener('keydown', onKey);
    };
  }, [active, selected, close, list]);
}
