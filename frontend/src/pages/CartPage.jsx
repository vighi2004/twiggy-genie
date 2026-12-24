import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowRight, Clock3, MapPin, Minus, Plus, ShieldCheck, ShoppingBag, Trash2 } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { PageSkeleton } from '../components/ui/Skeleton.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';

const cartKey = (user) => ['cart', user?._id || user?.id];

export default function CartPage() {
  usePageTitle('Your cart');
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const key = cartKey(user);
  const [preview, setPreview] = useState(null);
  const [highValueApproved, setHighValueApproved] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [successOrder, setSuccessOrder] = useState(null);
  const [actionError, setActionError] = useState(null);
  const cartQuery = useQuery({ queryKey: key, queryFn: () => commerceApi.checkout.getCart(token), enabled: Boolean(token && key[1]) });
  const cart = cartQuery.data?.cart;
  const staleOrInvalid = (error) => ['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE', 'CONFIRMATION_CONSUMED', 'CONFIRMATION_NOT_FOUND', 'INVALID_CONFIRMATION'].includes(error.code);
  const refreshCart = () => queryClient.invalidateQueries({ queryKey: key });
  const updateMutation = useMutation({
    mutationFn: ({ dishId, quantity }) => commerceApi.checkout.updateQuantity(token, dishId, quantity, cart.version),
    retry: false,
    onMutate: () => { setPreview(null); setHighValueApproved(false); setSuccessOrder(null); setActionError(null); },
    onSuccess: async ({ cart: updated }) => { queryClient.setQueryData(key, { cart: updated }); await refreshCart(); },
    onError: async (error) => { setActionError(error); if (error.code === 'CART_VERSION_CONFLICT') await refreshCart(); },
  });
  const removeMutation = useMutation({
    mutationFn: (dishId) => commerceApi.checkout.removeDish(token, dishId, cart.version),
    retry: false,
    onMutate: () => { setPreview(null); setHighValueApproved(false); setSuccessOrder(null); setActionError(null); },
    onSuccess: async ({ cart: updated }) => { queryClient.setQueryData(key, { cart: updated }); await refreshCart(); },
    onError: async (error) => { setActionError(error); if (error.code === 'CART_VERSION_CONFLICT') await refreshCart(); },
  });
  const previewMutation = useMutation({
    mutationFn: () => commerceApi.checkout.previewOrder(token),
    retry: false,
    onSuccess: ({ preview: nextPreview }) => { setPreview(nextPreview); setHighValueApproved(false); setSuccessOrder(null); setActionError(null); },
    onError: (error) => { setPreview(null); setHighValueApproved(false); setActionError(error); if (error.code === 'CART_VERSION_CONFLICT') refreshCart(); },
  });
  const approvalMutation = useMutation({
    mutationFn: (confirmationId) => commerceApi.checkout.approveHighValue(token, confirmationId),
    retry: false,
    onSuccess: ({ approval }) => { setHighValueApproved(approval.approved === true); setActionError(null); },
    onError: (error) => { setActionError(error); if (staleOrInvalid(error)) { setPreview(null); setHighValueApproved(false); } },
  });
  const placeMutation = useMutation({
    mutationFn: (confirmationId) => commerceApi.checkout.placeOrder(token, confirmationId),
    retry: false,
    onSuccess: async ({ order }) => {
      setSuccessOrder(order);
      setPreview(null);
      setHighValueApproved(false);
      setActionError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: ['orders', key[1]] }),
      ]);
    },
    onError: async (error) => {
      setActionError(error);
      if (staleOrInvalid(error)) { setPreview(null); setHighValueApproved(false); }
      if (error.code === 'CONFIRMATION_STALE') await refreshCart();
    },
  });
  useEffect(() => {
    if (!preview) return undefined;
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [preview]);
  const expired = Boolean(preview && now >= Date.parse(preview.expires_at));
  const busy = updateMutation.isPending || removeMutation.isPending || previewMutation.isPending || approvalMutation.isPending || placeMutation.isPending;
  const currentOrderError = actionError;
  const clearPreview = () => { setPreview(null); setHighValueApproved(false); setActionError(null); };

  if (cartQuery.isLoading) return <div className="page-enter"><PageSkeleton /></div>;
  if (cartQuery.isError) return <div className="page-enter"><h1 className="mb-5 text-3xl font-extrabold text-[var(--green)]">Your cart</h1><Card className="p-5"><ErrorPanel title="Your cart could not be loaded" message={cartQuery.error.message} onRetry={() => cartQuery.refetch()} /></Card></div>;
  const items = cart?.items || [];
  const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
  const budget = Number(user?.defaultBudget ?? 500);

  return <div className="page-enter">
    <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div><p className="mb-2 text-xs font-bold uppercase tracking-[1.4px] text-[var(--orange)]">Your picks, together</p><h1 className="text-3xl font-extrabold text-[var(--green)] sm:text-4xl">Your cart</h1><p className="mt-2 text-sm text-[var(--ink-muted)]">Prices and quantities come from your current authenticated cart.</p></div><Link to="/restaurants" className="inline-flex min-h-11 items-center gap-2 self-start rounded-full border border-[var(--line)] bg-[var(--paper)] px-4 text-sm font-semibold text-[var(--green)] hover:bg-white focus-visible:outline focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[var(--orange)]">Continue browsing <ArrowRight size={16} /></Link></header>
    {successOrder && <div role="status" className="mb-5 rounded-2xl border border-[#c7ddc3] bg-[#eef6e9] p-4 text-sm text-[var(--green)]"><p className="font-bold">Order placed successfully.</p><p className="mt-1">Order ID: <span className="font-mono font-semibold">{successOrder.order_id}</span> · {formatRupees(successOrder.total)} · estimated {successOrder.eta_minutes} min</p><p className="mt-1 text-xs text-[var(--ink-muted)]">This is a simulated order; no payment or delivery was started.</p></div>}
    {currentOrderError && <div className="mb-5" role="alert"><ErrorPanel title={errorTitle(currentOrderError)} message={currentOrderError.message} code={currentOrderError.code} onRetry={currentOrderError.code === 'CART_VERSION_CONFLICT' ? () => { setActionError(null); refreshCart(); } : undefined} onDismiss={() => setActionError(null)} /></div>}
    {!items.length ? <Card className="p-5 sm:p-7"><EmptyState title={successOrder ? 'Your cart is clear' : 'Your cart is empty'} detail={successOrder ? 'Your order was created from the reviewed preview. You can browse for another meal.' : 'Browse profile-safe menus and add dishes when you are ready.'} action={<Button as="link" to="/restaurants" variant="secondary"><ShoppingBag size={16} />Find restaurants</Button>} /></Card> : <div className="grid gap-5 lg:grid-cols-[1fr_350px]">
      <div className="grid content-start gap-3">{cart.restaurant && <Card className="flex items-center justify-between gap-3 p-4"><div><p className="text-xs font-bold uppercase tracking-wide text-[var(--ink-muted)]">One restaurant cart</p><p className="mt-1 font-bold text-[var(--green)]">{cart.restaurant.name}</p></div>{cart.eta_minutes != null && <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--green)]"><Clock3 size={14} />about {cart.eta_minutes} min</span>}</Card>}
        {items.map((item) => <CartLine key={item.dish_id} item={item} disabled={busy} onDecrease={() => item.quantity > 1 && updateMutation.mutate({ dishId: item.dish_id, quantity: item.quantity - 1 })} onIncrease={() => updateMutation.mutate({ dishId: item.dish_id, quantity: item.quantity + 1 })} onRemove={() => removeMutation.mutate(item.dish_id)} />)}
      </div>
      <Card className="h-fit p-5 sm:p-6"><h2 className="text-lg font-extrabold text-[var(--green)]">Order summary</h2><div className="mt-4 space-y-3 text-sm"><Row label="Restaurant" value={cart.restaurant?.name || '—'} /><Row label="Subtotal" value={formatRupees(subtotal)} /><Row label="Total" value={formatRupees(cart.total)} bold /><div className="flex items-center justify-between gap-3 border-t border-[var(--line)] pt-3 text-[var(--ink-muted)]"><span>Profile budget</span><span className="font-semibold text-[var(--green)]">{formatRupees(budget)}</span></div></div><p className={`mt-3 text-xs ${cart.total <= budget ? 'text-[var(--ink-muted)]' : 'font-semibold text-[#994b34]'}`}>{cart.total <= budget ? `${formatRupees(budget - cart.total)} remaining within your saved budget.` : 'Cart exceeds the saved profile budget. Reduce items or update the profile before preview.'}</p><Button type="button" className="mt-5 w-full" disabled={busy || cart.total > budget} onClick={() => { clearPreview(); setSuccessOrder(null); previewMutation.mutate(); }}><ShieldCheck size={16} />{previewMutation.isPending ? 'Checking current order…' : 'Review order'}</Button><p className="mt-3 text-center text-xs text-[var(--ink-muted)]">Checkout rechecks current availability, profile rules and prices.</p></Card>
    </div>}
    {preview && <PreviewPanel preview={preview} expired={expired} highValueApproved={highValueApproved} disabled={busy} onApprove={() => approvalMutation.mutate(preview.confirmation_id)} onPlace={() => placeMutation.mutate(preview.confirmation_id)} onRefresh={() => { clearPreview(); setActionError(null); previewMutation.mutate(); }} onCancel={clearPreview} />}
  </div>;
}

export function CartLine({ item, disabled = false, onDecrease, onIncrease, onRemove }) {
  return <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5"><div className="min-w-0"><h2 className="truncate font-bold text-[var(--green)]">{item.name}</h2><p className="mt-1 text-xs text-[var(--ink-muted)]">{formatRupees(item.unit_price)} each · {formatRupees(item.line_total)} line total</p></div><div className="flex items-center justify-between gap-3 sm:justify-end"><div className="inline-flex items-center rounded-full border border-[var(--line)] bg-white"><button type="button" aria-label={`Decrease ${item.name}`} disabled={disabled || item.quantity <= 1} onClick={onDecrease} className="grid size-10 place-items-center rounded-full text-[var(--green)] hover:bg-[var(--green-soft)] disabled:opacity-40"><Minus size={15} /></button><span className="min-w-7 text-center text-sm font-bold text-[var(--green)]">{item.quantity}</span><button type="button" aria-label={`Increase ${item.name}`} disabled={disabled || item.quantity >= 99} onClick={onIncrease} className="grid size-10 place-items-center rounded-full text-[var(--green)] hover:bg-[var(--green-soft)] disabled:opacity-40"><Plus size={15} /></button></div><Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={onRemove} aria-label={`Remove ${item.name}`} className="border-[#e6c8bc] text-[#873e2c] hover:bg-[#fff0e9]"><Trash2 size={15} />Remove</Button></div></Card>;
}

export function PreviewPanel({ preview, expired, highValueApproved, disabled, onApprove, onPlace, onRefresh, onCancel }) {
  const expiryLabel = new Date(preview.expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  const highValue = preview.additional_approval_required || preview.high_value;
  return <Card className="mt-6 overflow-hidden border-[#d7dfcf]">
    <div className="bg-[var(--green)] px-5 py-4 text-white sm:px-6"><p className="text-xs font-bold uppercase tracking-wider text-white/75">Review before placing</p><h2 className="mt-1 text-xl font-extrabold">Order preview</h2></div>
    <div className="grid gap-5 p-5 sm:p-6 lg:grid-cols-[1fr_300px]">
      <div><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-[var(--ink-muted)]">Restaurant</p><p className="mt-1 font-bold text-[var(--green)]">{preview.restaurant.name}</p></div><div className="text-right"><p className="text-xs font-bold uppercase tracking-wide text-[var(--ink-muted)]">Estimated delivery</p><p className="mt-1 inline-flex items-center gap-1 text-sm font-bold text-[var(--green)]"><Clock3 size={15} />about {preview.eta_minutes} min</p></div></div>
        <div className="mt-4 rounded-2xl border border-[var(--line)] bg-white p-4"><h3 className="font-bold text-[var(--green)]">Delivery address</h3><p className="mt-1 text-sm leading-6 text-[var(--green)]/80">{preview.address.line}<br />{preview.address.city}</p><span className="mt-2 inline-flex items-center gap-1 text-xs text-[var(--ink-muted)]"><MapPin size={13} />Selected saved address</span></div>
        <ul className="mt-4 divide-y divide-[var(--line)]">{preview.items.map((item) => <li key={item.dish_id} className="flex justify-between gap-3 py-3 text-sm"><span className="text-[var(--green)]">{item.name} <span className="text-[var(--ink-muted)]">× {item.quantity}</span></span><span className="font-semibold text-[var(--green)]">{formatRupees(item.line_total)}</span></li>)}</ul>
      </div>
      <div className="h-fit rounded-2xl bg-[#f4f5ed] p-4"><p className="text-xs font-bold uppercase tracking-wide text-[var(--ink-muted)]">Authoritative total</p><p className="mt-1 text-3xl font-extrabold text-[var(--green)]">{formatRupees(preview.total)}</p><p className="mt-1 text-xs text-[var(--ink-muted)]">Based on current catalog prices and cart version {preview.cart_version}.</p>
        {highValue && <div className={`mt-4 rounded-xl border p-3 text-xs ${highValueApproved ? 'border-[#c7ddc3] bg-[#eef6e9] text-[var(--green)]' : 'border-[#e9c48e] bg-[#fff6df] text-[#70521e]'}`}><strong>{highValueApproved ? 'Separate high-value approval recorded.' : 'Additional approval required.'}</strong><p className="mt-1">This order is above ₹2,000. Approve this exact preview before the separate place-order step.</p></div>}
        {expired ? <div role="alert" className="mt-4 rounded-xl border border-[#e7b5a4] bg-[#fff0e9] p-3 text-xs text-[#773c2b]"><strong>Preview expired.</strong> Request a fresh preview before confirming.</div> : <p className="mt-4 text-xs text-[var(--ink-muted)]">Preview expires at {expiryLabel}.</p>}
        <div className="mt-4 grid gap-2">{expired ? <Button type="button" disabled={disabled} onClick={onRefresh}>Get a fresh preview</Button> : highValue && !highValueApproved ? <Button type="button" disabled={disabled} onClick={onApprove}>{disabled ? 'Saving approval…' : 'Approve order over ₹2,000'}</Button> : <Button type="button" disabled={disabled} onClick={onPlace}>{disabled ? 'Placing order…' : 'Place this order'}</Button>}<Button type="button" variant="secondary" disabled={disabled} onClick={onCancel}>Back to cart</Button></div>
      </div>
    </div>
  </Card>;
}

function ErrorPanel({ title, message, code, onRetry, onDismiss }) {
  return <div className="rounded-2xl border border-[#e7b5a4] bg-[#fff0e9] p-4 text-sm text-[#773c2b]"><div className="flex items-start gap-2"><AlertCircle size={18} className="mt-0.5 shrink-0" /><div className="min-w-0"><p className="font-bold">{title}</p><p className="mt-1">{message}</p>{code && <p className="mt-1 font-mono text-[10px] opacity-75">{code}</p>}<div className="mt-3 flex flex-wrap gap-2">{onRetry && <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Refresh current cart</Button>}{onDismiss && <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>Dismiss</Button>}</div></div></div></div>;
}

function errorTitle(error) {
  const titles = {
    CART_VERSION_CONFLICT: 'Cart changed in another view.',
    RESTAURANT_GROUPING_CONFLICT: 'This cart is for another restaurant.',
    RESTAURANT_CLOSED: 'This restaurant is now closed.',
    RESTAURANT_CITY_MISMATCH: 'Restaurant is outside your delivery city.',
    DIET_VIOLATION: 'A dish no longer matches your dietary profile.',
    ALLERGEN_VIOLATION: 'A dish conflicts with a saved allergen restriction.',
    BUDGET_EXCEEDED: 'This change exceeds your saved budget.',
    CONFIRMATION_EXPIRED: 'Order preview expired.',
    CONFIRMATION_STALE: 'Order preview is no longer current.',
    HIGH_VALUE_APPROVAL_REQUIRED: 'Approve this high-value order first.',
  };
  return titles[error.code] || 'Checkout could not continue.';
}

function Row({ label, value, bold = false }) {
  return <div className={`flex items-center justify-between gap-3 ${bold ? 'border-t border-[var(--line)] pt-3 font-extrabold text-[var(--green)]' : 'text-[var(--ink-muted)]'}`}><span>{label}</span><span className={bold ? 'text-base' : 'font-semibold text-[var(--green)]'}>{value}</span></div>;
}
