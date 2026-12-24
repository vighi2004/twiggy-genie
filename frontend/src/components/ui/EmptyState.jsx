import { Sparkles } from 'lucide-react';

export function EmptyState({ title, detail, action }) {
  return <div className="flex flex-col items-center px-6 py-12 text-center"><span className="mb-4 grid size-12 place-items-center rounded-2xl bg-[var(--green-soft)] text-[var(--green)]"><Sparkles size={21} /></span><h2 className="text-lg font-bold text-[var(--green)]">{title}</h2><p className="mt-2 max-w-sm text-sm leading-6 text-[var(--ink-muted)]">{detail}</p>{action && <div className="mt-5">{action}</div>}</div>;
}
