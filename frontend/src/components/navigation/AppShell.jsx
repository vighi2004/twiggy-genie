import { useState } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Bot, CircleUserRound, Home, Leaf, LogIn, LogOut, Menu, ShoppingBag, ShoppingBasket, Store, UsersRound, X } from 'lucide-react';
import { Button } from '../ui/Button.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { commerceApi } from '../../services/commerceApi.js';

const links = [
  { to: '/', label: 'Home', icon: Home, end: true },
  { to: '/restaurants', label: 'Restaurants', icon: Store },
  { to: '/genie', label: 'Genie AI', icon: Bot },
  { to: '/cart', label: 'Cart', icon: ShoppingBasket },
  { to: '/orders', label: 'Orders', icon: ShoppingBag },
  { to: '/groups', label: 'My Groups', icon: UsersRound },
  { to: '/profile', label: 'Profile', icon: CircleUserRound },
];

export default function AppShell({ children }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const { isAuthenticated, signOut, token, user } = useAuth();
  const userId = user?._id || user?.id;
  const cartQuery = useQuery({ queryKey: ['cart', userId], queryFn: () => commerceApi.checkout.getCart(token), enabled: Boolean(token && userId), staleTime: 0 });
  const cartCount = cartQuery.data?.cart?.items?.reduce((sum, item) => sum + item.quantity, 0) || 0;
  const withCartBadge = (Icon, isMobile = false) => <span className="relative inline-flex"><Icon size={isMobile ? 19 : 16} strokeWidth={isMobile ? 2.1 : 2} />{cartCount > 0 && <span aria-hidden="true" className={`absolute -right-2 -top-2 grid min-w-4 place-items-center rounded-full bg-[var(--orange)] px-1 text-[9px] font-extrabold leading-4 text-white ring-2 ring-[var(--paper)] ${isMobile ? 'min-h-4' : ''}`}>{cartCount > 99 ? '99+' : cartCount}</span>}</span>;
  return (
    <div className="min-h-screen bg-[var(--cream)]">
      <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[var(--cream)]/95 backdrop-blur">
        <div className="mx-auto flex h-[76px] max-w-[1240px] items-center justify-between px-5 sm:px-8">
          <Link to="/" className="flex items-center gap-2.5" aria-label="Twiggy Genie home">
            <span className="grid size-10 place-items-center rounded-2xl bg-[var(--green)] text-[#fffdf7]"><Leaf size={20} strokeWidth={2.4} /></span>
            <span className="text-[20px] font-extrabold tracking-[-0.7px] text-[var(--green)]">twiggy<span className="text-[var(--orange)]">.</span></span>
          </Link>
          <nav aria-label="Main navigation" className="hidden items-center gap-1 md:flex">
            {links.map(({ to, label, icon: Icon, end }) => <NavLink key={to} to={to} end={end} aria-label={label === 'Cart' && cartCount > 0 ? `Cart, ${cartCount} items` : label} className={({ isActive }) => `flex items-center gap-2 rounded-full px-4 py-2.5 text-[13px] font-semibold transition focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--orange)] ${isActive ? 'bg-[var(--green)] text-white hover:bg-[var(--green)] hover:text-white' : 'bg-transparent text-[var(--green)] hover:bg-white/80 hover:text-[var(--green)]'}`}>{label === 'Cart' ? withCartBadge(Icon) : <Icon size={16} />}{label}</NavLink>)}
          </nav>
          <div className="hidden md:block">{isAuthenticated ? <Button type="button" variant="secondary" size="sm" onClick={signOut}><LogOut size={15} /> Sign out</Button> : <Button as="link" to="/login" variant="accent" size="sm"><LogIn size={15} /> Sign in</Button>}</div>
          <button type="button" className="grid size-11 place-items-center rounded-xl border border-[var(--line)] bg-[var(--paper)] text-[var(--green)] md:hidden" aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={mobileOpen} onClick={() => setMobileOpen((open) => !open)}>{mobileOpen ? <X size={20} /> : <Menu size={20} />}</button>
        </div>
        {mobileOpen && <nav aria-label="Mobile navigation" className="border-t border-[var(--line)] bg-[var(--paper)] px-5 py-3 md:hidden">{links.map(({ to, label, icon: Icon, end }) => <NavLink key={to} to={to} end={end} onClick={() => setMobileOpen(false)} aria-label={label === 'Cart' && cartCount > 0 ? `Cart, ${cartCount} items` : label} className={({ isActive }) => `flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold transition focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--orange)] ${isActive ? 'bg-[var(--green)] text-white hover:bg-[var(--green)] hover:text-white' : 'bg-transparent text-[var(--green)] hover:bg-[var(--green-soft)] hover:text-[var(--green)]'}`}>{label === 'Cart' ? withCartBadge(Icon) : <Icon size={18} />}{label}</NavLink>)}{isAuthenticated ? <button type="button" onClick={() => { setMobileOpen(false); signOut(); }} className="mt-2 flex w-full items-center gap-3 rounded-xl border-t border-[var(--line)] px-3 py-3 text-sm font-semibold text-[var(--green)]"><LogOut size={18} />Sign out</button> : <NavLink to="/login" onClick={() => setMobileOpen(false)} className="mt-2 flex items-center gap-3 rounded-xl border-t border-[var(--line)] px-3 py-3 text-sm font-semibold text-[var(--green)]"><LogIn size={18} />Sign in</NavLink>}</nav>}
      </header>
      <main id="main-content" className="mx-auto max-w-[1240px] px-5 pb-20 pt-7 sm:px-8 sm:pt-10 md:pb-12">{children}</main>
      <footer className="mx-auto flex max-w-[1240px] flex-col gap-2 border-t border-[var(--line)] px-5 py-6 text-xs text-[var(--ink-muted)] sm:flex-row sm:items-center sm:justify-between sm:px-8"><span>Thoughtful choices, one good meal at a time.</span><span>Made with care · India</span></footer>
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-7 border-t border-[var(--line)] bg-[var(--paper)]/95 px-1 pb-[env(safe-area-inset-bottom)] pt-1 backdrop-blur md:hidden" aria-label="Quick navigation">{links.map(({ to, label, icon: Icon, end }) => <NavLink key={to} to={to} end={end} aria-label={label === 'Cart' && cartCount > 0 ? `Cart, ${cartCount} items` : label} className={({ isActive }) => `flex min-h-14 flex-col items-center justify-center gap-1 rounded-lg text-[9px] font-semibold transition focus-visible:z-10 focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-1 focus-visible:outline-[var(--orange)] ${isActive ? 'bg-[var(--green)] text-white hover:bg-[var(--green)] hover:text-white' : 'bg-transparent text-[var(--green)] hover:bg-[var(--green-soft)] hover:text-[var(--green)]'}`}>{label === 'Cart' ? withCartBadge(Icon, true) : <Icon size={18} strokeWidth={2.1} />}<span>{label}</span></NavLink>)}</nav>
    </div>
  );
}
