import { useEffect } from 'react';
import { AlertCircle, X } from 'lucide-react';

export function ErrorToast({ message, onDismiss }) {
  useEffect(() => {
    if (!message) return undefined;
    const timeout = window.setTimeout(onDismiss, 6000);
    return () => window.clearTimeout(timeout);
  }, [message, onDismiss]);
  if (!message) return null;
  return <div role="alert" className="fixed bottom-20 right-4 z-50 flex max-w-[min(92vw,420px)] items-start gap-3 rounded-2xl border border-red-200 bg-white p-4 text-sm text-red-900 shadow-xl md:bottom-5"><AlertCircle className="mt-0.5 shrink-0" size={18} /><p className="flex-1 leading-5">{message}</p><button type="button" aria-label="Dismiss notification" onClick={onDismiss} className="rounded-md p-1 hover:bg-red-50"><X size={16} /></button></div>;
}
