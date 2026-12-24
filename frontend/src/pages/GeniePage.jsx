import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bot, Check, Clock3, LoaderCircle, RotateCcw, Send, ShieldCheck, Sparkles, X } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { aiApi } from '../services/aiApi.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';
import { genieErrorMessage } from '../utils/genieErrors.js';

const starters = ['Find a veg dinner under ₹500', 'Mujhe Jain-friendly dinner suggest karo', 'Show my cart and help me check out'];
const staleCodes = new Set(['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE', 'CONFIRMATION_CONSUMED', 'CONFIRMATION_REPLAYED', 'INVALID_APPROVAL']);
const errorText = genieErrorMessage;

export default function GeniePage() {
  usePageTitle('Genie AI');
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const userId = user?._id || user?.id;
  const cartQuery = useQuery({ queryKey: ['cart', userId], queryFn: () => commerceApi.checkout.getCart(token), enabled: Boolean(token && userId) });
  const [conversationId, setConversationId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [catalog, setCatalog] = useState({});
  const [catalogDetails, setCatalogDetails] = useState([]);
  const [cart, setCart] = useState({});
  const [pending, setPending] = useState(null);
  const [pendingCancellation, setPendingCancellation] = useState(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);
  const busyRef = useRef(false);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages, busy, pending, pendingCancellation]);
  const restaurantIds = Array.isArray(catalog.selected_restaurant_ids) ? catalog.selected_restaurant_ids : [];
  const dishIds = Array.isArray(catalog.selected_dish_ids) ? catalog.selected_dish_ids : [];
  const restaurantKey = restaurantIds.join(',');
  const dishKey = dishIds.join(',');
  useEffect(() => {
    let active = true;
    if (!restaurantIds.length) { setCatalogDetails([]); return () => { active = false; }; }
    Promise.all(restaurantIds.slice(0, 5).map(async (restaurantId) => {
      const [restaurantResult, menuResult] = await Promise.all([
        commerceApi.restaurants.getRestaurant(token, restaurantId),
        commerceApi.restaurants.getMenu(token, restaurantId),
      ]);
      const restaurant = restaurantResult?.restaurant;
      const items = menuResult?.items || [];
      const selected = dishIds.length ? items.filter((item) => dishIds.includes(item.id || item.dish_id)) : items.slice(0, 4);
      return { restaurant, items: selected };
    })).then((results) => { if (active) setCatalogDetails(results.filter((item) => item.restaurant)); })
      .catch(() => { if (active) setCatalogDetails([]); });
    return () => { active = false; };
  }, [token, restaurantKey, dishKey]);

  const syncCommerce = async (result = {}) => {
    if (result.cart && typeof result.cart === 'object') setCart(result.cart);
    await queryClient.invalidateQueries({ queryKey: ['cart', userId] });
    if (result.order || result.cancellation || result.tracking || result.status === 'cancelled' || result.status === 'placed') {
      await queryClient.invalidateQueries({ queryKey: ['orders', userId] });
    }
  };
  const appendResult = async (result, userText = null) => {
    setConversationId(result.conversation_id || conversationId);
    setMessages((current) => [...current, ...(userText ? [{ role: 'user', content: userText }] : []), { role: 'assistant', content: result.assistant_message || 'I could not produce a response.', order: result.order || null }]);
    setCatalog(result.catalog || catalog);
    setCart(result.cart || cart);
    setPending(result.pending_confirmation || null);
    setPendingCancellation(result.pending_cancellation || null);
    await syncCommerce(result);
  };
  const submit = async (text = draft) => {
    const message = text.trim();
    if (!message || busyRef.current || pending || pendingCancellation) return;
    busyRef.current = true; setBusy(true); setError(''); setDraft('');
    try {
      if (/\b(?:place (?:the |this |my |an )?order|checkout|order this|buy now|order place karo|order kar do|checkout karo)\b/i.test(message)) {
        const current = await commerceApi.checkout.getCart(token);
        if (current.cart?.items?.length) {
          const { preview } = await commerceApi.checkout.previewOrder(token);
          setMessages((items) => [...items, { role: 'user', content: message }, { role: 'assistant', content: 'Here is the current server preview. Review it and explicitly approve to continue; nothing has been placed.' }]);
          setCart(current.cart); setPending({ preview, confirmation_id: preview.confirmation_id, direct: true });
          await queryClient.invalidateQueries({ queryKey: ['cart', userId] });
          return;
        }
      }
      if (/\b(?:latest order|most recent order|mera latest order|mera last order|latest wala order)\b/i.test(message)) {
        const { orders = [] } = await commerceApi.checkout.getOrders(token);
        const latest = [...orders].sort((a, b) => new Date(b.placed_at).getTime() - new Date(a.placed_at).getTime())[0];
        if (!latest) { setMessages((current) => [...current, { role: 'user', content: message }, { role: 'assistant', content: 'You do not have an order yet.' }]); return; }
        const { tracking } = await commerceApi.checkout.trackOrder(token, latest.order_id);
        const deliveredAt = tracking.status_history?.find((entry) => entry.status === 'DELIVERED')?.at;
        const when = tracking.status === 'DELIVERED' && deliveredAt ? ` Delivered at ${serverDate(deliveredAt)}.` : tracking.estimated_delivery_at ? ` Server ETA: ${serverDate(tracking.estimated_delivery_at)}.` : '';
        setMessages((current) => [...current, { role: 'user', content: message }, { role: 'assistant', content: `Your latest order from ${tracking.restaurant.name} is ${tracking.status.replaceAll('_', ' ')}. Total ${formatRupees(tracking.total)}.${when}`, order: tracking }]);
        setConversationId(null);
        await queryClient.invalidateQueries({ queryKey: ['orders', userId] });
        return;
      }
      const result = conversationId ? await aiApi.sendMessage(conversationId, message, token) : await aiApi.createConversation(message, token);
      await appendResult(result, message);
    } catch (caught) {
      const body = caught.response;
      if (body?.preview) setPending({ preview: body.preview, confirmation_id: body.preview.confirmation_id });
      if (body?.pending_cancellation) setPendingCancellation(body.pending_cancellation);
      setError(errorText(caught));
      setDraft(message);
    } finally { busyRef.current = false; setBusy(false); }
  };
  const reset = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError('');
    try { if (conversationId) await aiApi.reset(conversationId, token); setConversationId(null); setMessages([]); setCatalog({}); setCatalogDetails([]); setCart({}); setPending(null); setPendingCancellation(null); }
    catch (caught) { setError(errorText(caught)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const decideApproval = async (decision) => {
    if (busyRef.current || !pending || !conversationId) return;
    busyRef.current = true; setBusy(true); setError('');
    const stage = pending.approval_stage || (pending.preview?.high_value ? 'primary' : 'primary');
    const id = pending.confirmation_id || pending.preview?.confirmation_id;
    try {
      if (pending.direct) {
        if (decision === 'reject') { setPending(null); setMessages((current) => [...current, { role: 'assistant', content: 'Preview rejected. Nothing was placed.' }]); return; }
        if (stage !== 'high_value' && (pending.preview?.high_value || pending.preview?.additional_approval_required)) {
          await commerceApi.checkout.approveHighValue(token, id);
          setPending({ ...pending, approval_stage: 'high_value' });
          setMessages((current) => [...current, { role: 'assistant', content: 'Separate approval recorded for this order over ₹2,000. Review once more, then explicitly place it.' }]);
          return;
        }
        const { order } = await commerceApi.checkout.placeOrder(token, id);
        setPending(null);
        setMessages((current) => [...current, { role: 'assistant', content: `Order ${order.order_id} was placed successfully. Delivery and payment are simulated.`, order }]);
        await syncCommerce({ order });
        return;
      }
      const result = await aiApi.approve(conversationId, id, decision, stage, token);
      setMessages((current) => [...current, { role: 'assistant', content: result.assistant_message || 'Approval completed.', order: result.order || null }]);
      setPending(result.status === 'pending_approval' ? { confirmation_id: result.pending_preview_id, preview: result.preview, approval_stage: result.approval_stage } : null);
      if (result.status === 'expired' || result.status === 'stale' || result.error_code || result.status === 'failed') setError(result.error_code ? `This preview expired or became stale (${result.error_code}). Ask Genie to create a fresh preview.` : result.assistant_message);
      if (result.order) await syncCommerce({ order: result.order });
    } catch (caught) { setError(staleCodes.has(caught.code) ? 'This preview expired or became stale. Nothing was placed; start a fresh preview.' : errorText(caught)); if (staleCodes.has(caught.code)) setPending(null); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const decideCancellation = async (decision) => {
    if (busyRef.current || !pendingCancellation || !conversationId) return;
    busyRef.current = true; setBusy(true); setError('');
    try {
      const result = await aiApi.confirmCancellation(conversationId, pendingCancellation.order_id, decision, token);
      setMessages((current) => [...current, { role: 'assistant', content: result.assistant_message || 'Cancellation confirmation completed.' }]);
      setPendingCancellation(null);
      if (result.status === 'failed' || result.status === 'not_allowed' || result.error_code) setError(result.assistant_message || 'Cancellation could not be completed.');
      if (result.cancellation) await syncCommerce({ cancellation: result.cancellation });
    } catch (caught) { setError(errorText(caught)); }
    finally { busyRef.current = false; setBusy(false); }
  };

  return <div className="page-enter mx-auto grid max-w-5xl gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
    <section className="min-w-0">
      <header className="mb-5 flex items-center justify-between gap-3"><div><p className="mb-1 text-xs font-bold uppercase tracking-[1.4px] text-[var(--orange)]">Your food companion</p><h1 className="text-3xl font-extrabold text-[var(--green)]">Genie AI</h1></div><Button type="button" variant="secondary" size="sm" disabled={busy} onClick={reset}><RotateCcw size={15} />New chat</Button></header>
      <Card className="overflow-hidden">
        <div className="flex min-h-[58vh] max-h-[70vh] flex-col overflow-y-auto p-4 sm:p-6" aria-live="polite" aria-label="Conversation messages">
          {!messages.length && <div className="m-auto max-w-lg py-8 text-center"><span className="mx-auto grid size-14 place-items-center rounded-2xl bg-[var(--green-soft)] text-[var(--green)]"><Sparkles size={25} /></span><h2 className="mt-4 text-xl font-extrabold text-[var(--green)]">What sounds good?</h2><p className="mt-2 text-sm text-[var(--ink-muted)]">Chat in English or Hinglish. Genie checks your saved food restrictions and current menu.</p><div className="mt-5 flex flex-wrap justify-center gap-2">{starters.map((item) => <button key={item} type="button" disabled={busy} onClick={() => submit(item)} className="rounded-full border border-[var(--line)] bg-white px-3 py-2 text-left text-xs font-semibold text-[var(--green)] hover:border-[var(--orange)] disabled:opacity-50">{item}</button>)}</div></div>}
          <div className="space-y-4">{messages.map((message, index) => <Message key={`${index}-${message.role}`} message={message} />)}</div>
          {busy && <div className="mt-4 flex items-center gap-2 text-sm text-[var(--ink-muted)]" role="status"><LoaderCircle className="animate-spin" size={16} />Genie is thinking…</div>}
          {pending && <PreviewApproval pending={pending} busy={busy} onApprove={() => decideApproval('approve')} onReject={() => decideApproval('reject')} />}
          {pendingCancellation && <Card className="mt-4 border-[#efc0a9] bg-[#fff8f2] p-4"><h3 className="font-bold text-[var(--green)]">Confirm cancellation</h3><p className="mt-2 text-sm">Order <span className="font-mono">{pendingCancellation.order_id}</span>{pendingCancellation.order?.restaurant?.name ? ` · ${pendingCancellation.order.restaurant.name}` : ''}</p><p className="mt-1 text-xs text-[var(--ink-muted)]">This will use the authenticated cancellation workflow.</p><div className="mt-3 flex gap-2"><Button type="button" variant="accent" disabled={busy} onClick={() => decideCancellation('approve')}><Check size={15} />Confirm cancellation</Button><Button type="button" variant="secondary" disabled={busy} onClick={() => decideCancellation('reject')}><X size={15} />Keep order</Button></div></Card>}
          <div ref={bottomRef} />
        </div>
        {error && <div className="mx-4 mb-3 rounded-xl border border-[#e9b9a8] bg-[#fff4ef] p-3 text-sm text-[#88422d]" role="alert">{error}</div>}
        <form className="border-t border-[var(--line)] bg-white/60 p-3 sm:p-4" onSubmit={(event) => { event.preventDefault(); submit(); }}><label htmlFor="genie-message" className="sr-only">Message Genie</label><div className="flex items-end gap-2"><textarea id="genie-message" rows="1" maxLength="4000" value={draft} disabled={busy || Boolean(pending || pendingCancellation)} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); } }} placeholder="Ask in English or Hinglish…" className="max-h-36 min-h-12 flex-1 resize-y rounded-2xl border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm text-[var(--green)] placeholder:text-[var(--ink-muted)]"/><Button type="submit" aria-label="Send message" disabled={busy || !draft.trim() || Boolean(pending || pendingCancellation)} className="size-12 shrink-0 rounded-2xl p-0"><Send size={18}/></Button></div><p className="mt-2 px-1 text-[10px] text-[var(--ink-muted)]">Enter to send · Shift+Enter for a new line</p></form>
      </Card>
    </section>
    <aside className="space-y-4"><Card className="p-4"><h2 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><Bot size={17}/>Current cart</h2>{cartQuery.isPending ? <p className="mt-2 text-sm text-[var(--ink-muted)]" role="status">Loading your current cart…</p> : cartQuery.isError ? <div className="mt-2 text-sm text-[#873e2c]" role="alert"><p>{cartQuery.error.message}</p><button type="button" className="mt-2 font-bold underline" onClick={() => cartQuery.refetch()}>Retry cart</button></div> : cartQuery.data?.cart?.items?.length ? <><p className="mt-2 text-xs text-[var(--ink-muted)]">{cartQuery.data.cart.restaurant?.name || 'Restaurant'}</p><div className="mt-3 space-y-2">{cartQuery.data.cart.items.map((item) => <div key={item.dish_id} className="flex justify-between gap-2 text-xs"><span>{item.quantity} × {item.name} <small className="text-[var(--ink-muted)]">({item.dish_id})</small></span><strong>{formatRupees(item.line_total ?? item.unit_price * item.quantity)}</strong></div>)}</div><div className="mt-3 flex justify-between border-t border-[var(--line)] pt-3 text-sm font-bold"><span>Total</span><span>{formatRupees(cartQuery.data.cart.total)}</span></div>{cartQuery.data.cart.eta_minutes != null && <p className="mt-2 flex items-center gap-1 text-xs text-[var(--ink-muted)]"><Clock3 size={13}/>ETA {cartQuery.data.cart.eta_minutes} min</p>}</> : <p className="mt-2 text-sm text-[var(--ink-muted)]">Your authenticated cart is empty.</p>}</Card>
      <Card className="p-4"><h2 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><ShieldCheck size={17}/>Order safety</h2><p className="mt-2 text-xs leading-5 text-[var(--ink-muted)]">Genie can prepare a preview. Placement and cancellation always wait for your explicit confirmation. Orders above ₹2,000 need a separate approval.</p></Card>
      {catalogDetails.length > 0 && <Card className="p-4"><h2 className="font-extrabold text-[var(--green)]">Catalog Genie checked</h2><div className="mt-3 space-y-3">{catalogDetails.map(({ restaurant, items }) => <div key={restaurant.id} className="rounded-xl bg-white p-3"><div className="flex justify-between gap-2"><strong className="text-sm">{restaurant.name}</strong><span className="text-[10px] text-[var(--ink-muted)]">{restaurant.id}</span></div><p className="mt-1 text-[10px] text-[var(--ink-muted)]">{restaurant.cuisine?.join(', ') || 'Restaurant'} · {restaurant.is_open ? 'Open' : 'Closed'}</p>{items.map((item) => <div key={item.id} className="mt-2 flex justify-between gap-2 border-t border-[var(--line)] pt-2 text-xs"><span>{item.name}<small className="block text-[10px] text-[var(--ink-muted)]">{item.id} · {item.veg_type}{item.jain_friendly ? ' · Jain-friendly' : ''}</small></span><span className="text-right"><strong>{formatRupees(item.price)}</strong><small className="block text-[10px] text-[var(--ink-muted)]">ETA {item.etaMinutes ?? '—'} min</small></span></div>)}</div>)}</div></Card>}
    </aside>
  </div>;
}

export function Message({ message }) {
  const user = message.role === 'user';
  return <div className={`flex gap-2.5 ${user ? 'justify-end' : 'justify-start'}`}><div className={`max-w-[88%] overflow-x-auto rounded-2xl px-4 py-3 text-sm leading-6 ${user ? 'bg-[var(--green)] text-white' : 'bg-[var(--green-soft)] text-[var(--green)]'}`}><div className="mb-1 text-[10px] font-bold uppercase tracking-wide opacity-70">{user ? 'You' : 'Genie'}</div><SafeMarkdown text={message.content}/>{message.order && <OrderSuccess order={message.order}/>}</div></div>;
}

export function SafeMarkdown({ text }) {
  return <div className="genie-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{String(text || '')}</ReactMarkdown></div>;
}
export function OrderSuccess({ order }) {
  return <Card className="mt-3 border-[#c7ddc3] bg-white p-3"><p className="font-bold text-[var(--green)]">{order.status === 'PLACED' ? 'Order placed · simulated' : 'Order update · simulated'}</p><dl className="mt-2 grid gap-1 text-xs"><div><dt className="inline text-[var(--ink-muted)]">Order ID: </dt><dd className="inline break-all font-mono">{order.order_id}</dd></div><div><dt className="inline text-[var(--ink-muted)]">Total: </dt><dd className="inline font-bold">{formatRupees(order.total)}</dd></div><div><dt className="inline text-[var(--ink-muted)]">Status: </dt><dd className="inline">{order.status}</dd></div></dl><Link to={`/orders/${encodeURIComponent(order.order_id)}`} className="mt-3 inline-flex rounded-full bg-[var(--green)] px-3 py-2 text-xs font-bold text-white">Track order</Link></Card>;
}
const serverDate = (value) => new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value));

function PreviewApproval({ pending, busy, onApprove, onReject }) {
  const preview = pending.preview || {};
  const items = preview.items || [];
  const highValueStage = pending.approval_stage === 'high_value';
  return <Card className="mt-4 border-[#e9b789] bg-[#fffaf3] p-4" aria-label="Authoritative order preview"><h3 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><ShieldCheck size={17}/> {highValueStage ? 'Second approval required' : 'Order preview'}</h3>{items.length > 0 && <div className="mt-3 space-y-2">{items.map((item) => <div key={item.dish_id} className="flex justify-between gap-2 text-sm"><span>{item.quantity} × {item.name} <small className="text-[var(--ink-muted)]">({item.dish_id})</small></span><strong>{formatRupees(item.line_total)}</strong></div>)}</div>}<div className="mt-3 grid gap-1 border-t border-[#ecd8bd] pt-3 text-xs text-[var(--ink-muted)]"><p>Restaurant: <strong className="text-[var(--green)]">{preview.restaurant?.name || preview.restaurant_name || 'As shown by server'}</strong></p><p>Delivery: {preview.address?.line || 'Current saved address'}{preview.address?.city ? `, ${preview.address.city}` : ''}</p><p>Total: <strong className="text-sm text-[var(--green)]">{formatRupees(preview.total)}</strong></p>{preview.eta_minutes != null && <p>ETA: {preview.eta_minutes} minutes</p>}{preview.expires_at && <p>Preview expires: {new Date(preview.expires_at).toLocaleTimeString()}</p>}</div><p className="mt-3 text-xs">{highValueStage ? 'This order is above ₹2,000. Approve this separate high-value challenge to place it.' : preview.high_value ? 'A separate high-value approval will follow.' : 'Review the server preview and explicitly approve or reject it.'}</p><div className="mt-3 flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={onApprove}><Check size={15}/>{highValueStage ? 'Approve high-value order' : 'Approve order'}</Button><Button type="button" variant="secondary" disabled={busy} onClick={onReject}><X size={15}/>Reject</Button></div></Card>;
}
