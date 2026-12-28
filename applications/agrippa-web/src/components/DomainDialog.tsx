import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react';

export function DomainDialog({ labelledBy, onClose, children, wide = false }: { labelledBy: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const dismiss = useEffectEvent(onClose);
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog?.contains(document.activeElement)) dialog?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled)')?.focus();
    function handleKey(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])')].filter(element => element.offsetParent !== null);
      if (!focusable.length) { event.preventDefault(); return; }
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', handleKey);
    return () => { document.removeEventListener('keydown', handleKey); previous.current?.focus(); };
  }, []);
  return <div className="domain-overlay" onMouseDown={onClose}><div ref={ref} className={wide ? "domain-dialog domain-dialog-wide" : "domain-dialog"} role="dialog" aria-modal="true" aria-labelledby={labelledBy} onMouseDown={event => event.stopPropagation()}>{children}</div></div>;
}
