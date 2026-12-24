export function Skeleton({ className = '', ...props }) {
  return <div aria-hidden="true" className={`animate-pulse rounded-xl bg-[#e9e8df] ${className}`} {...props} />;
}

export function PageSkeleton() {
  return <div role="status" aria-label="Loading page" className="grid gap-4"><Skeleton className="h-7 w-32" /><Skeleton className="h-44 w-full rounded-[24px]" /><Skeleton className="h-28 w-full rounded-[24px]" /></div>;
}
