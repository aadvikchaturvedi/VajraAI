import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

// Native <dialog>: focus trapping, Escape and inert background come from the browser.
export function Dialog({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      aria-label={title}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-rule bg-surface p-0 text-ink backdrop:bg-[color-mix(in_srgb,var(--ink)_35%,transparent)]"
    >
      {open && (
        <div className="drawer-in">
          <div className="flex items-center justify-between border-b border-rule px-5 py-3">
            <h2 className="font-semibold">{title}</h2>
            <button type="button" onClick={onClose} className="btn h-8 w-8 justify-center p-0" aria-label="Close">
              <X aria-hidden className="size-4" />
            </button>
          </div>
          <div className="px-5 py-4">{children}</div>
        </div>
      )}
    </dialog>
  );
}
