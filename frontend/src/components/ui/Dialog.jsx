import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export function Dialog({ open, title, onClose, children }) {
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return <dialog ref={dialogRef} onClose={onClose} aria-labelledby="dialog-title" className="w-[min(92vw,480px)] rounded-[24px] border border-[var(--line)] bg-[var(--paper)] p-0 text-[var(--green)] shadow-2xl backdrop:bg-[var(--green)]/35"><div className="flex items-center justify-between border-b border-[var(--line)] px-5 py-4"><h2 id="dialog-title" className="font-bold">{title}</h2><button type="button" onClick={onClose} aria-label="Close dialog" className="grid size-9 place-items-center rounded-full hover:bg-[var(--green-soft)]"><X size={18} /></button></div><div className="p-5">{children}</div></dialog>;
}
