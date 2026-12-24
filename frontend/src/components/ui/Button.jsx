import { Link } from 'react-router-dom';

const styles = {
  primary: 'bg-[var(--green)] text-white hover:bg-[#24553b] focus-visible:outline-[var(--orange)]',
  accent: 'bg-[var(--orange)] text-white hover:bg-[#d86935] focus-visible:outline-[var(--green)]',
  secondary: 'border border-[var(--line)] bg-[var(--paper)] text-[var(--green)] hover:bg-white',
  ghost: 'bg-transparent text-[var(--green)] hover:bg-[var(--green-soft)]',
};

export function Button({ as: Component = 'button', variant = 'primary', size = 'md', className = '', children, ...props }) {
  const classes = `inline-flex items-center justify-center gap-2 rounded-full font-semibold transition disabled:pointer-events-none disabled:opacity-50 ${size === 'sm' ? 'px-4 py-2.5 text-xs' : size === 'lg' ? 'px-6 py-3.5 text-sm' : 'px-5 py-3 text-sm'} ${styles[variant]} ${className}`;
  if (Component === 'link') return <Link className={classes} {...props}>{children}</Link>;
  return <Component className={classes} {...props}>{children}</Component>;
}
