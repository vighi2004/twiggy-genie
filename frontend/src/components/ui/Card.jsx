export function Card({ children, className = '', ...props }) {
  return <section className={`rounded-[24px] border border-[var(--line)] bg-[var(--paper)] ${className}`} {...props}>{children}</section>;
}
