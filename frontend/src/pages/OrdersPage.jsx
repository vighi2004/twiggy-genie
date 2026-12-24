import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock3, PackageCheck, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { PageSkeleton } from '../components/ui/Skeleton.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';

const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const terminal = new Set(['DELIVERED', 'CANCELLED']);
const orderKey = (userId, id) => ['order', userId, id];
const stamp = (value) => value ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(value)) : '—';
const readable = (value) => value.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());

export default function OrdersPage() {
  const { orderId } = useParams();
  const { token, user } = useAuth();
  const userId = user?._id || user?.id;
  const client = useQueryClient();
  const [filter, setFilter] = useState('active');
  const [actionError, setActionError] = useState('');
  const [sseUnavailable, setSseUnavailable] = useState(false);
  const pollAttempts = useRef(0);
  const cancelPending = useRef(false);
  usePageTitle(orderId ? 'Order details' : 'Your orders');
  const history = useQuery({ queryKey: ['orders', userId], queryFn: () => commerceApi.checkout.getOrders(token), enabled: Boolean(token && userId) });
  const detail = useQuery({ queryKey: orderKey(userId, orderId), queryFn: async () => { if (sseUnavailable) pollAttempts.current += 1; return commerceApi.checkout.trackOrder(token, orderId); }, enabled: Boolean(token && userId && orderId), refetchInterval: (query) => !sseUnavailable || terminal.has(query.state.data?.tracking?.status) || pollAttempts.current >= 60 ? false : 10000 });
  const order = detail.data?.tracking;
  useEffect(() => {
    pollAttempts.current = 0;
    setSseUnavailable(false);
  }, [orderId]);
  useEffect(() => {
    if (!orderId || !token || !order || terminal.has(order.status)) return undefined;
    const controller = new AbortController();
    commerceApi.streamOrder(token, orderId, { signal: controller.signal, onUpdate: (next) => {
      client.setQueryData(orderKey(userId, orderId), { tracking: next });
      client.invalidateQueries({ queryKey: ['orders', userId] });
    }, onError: () => setSseUnavailable(true) }).then(() => { if (!controller.signal.aborted) setSseUnavailable(true); });
    return () => controller.abort();
  }, [orderId, token, userId, order?.status, client]);
  const cancel = async () => {
    if (!order || cancelPending.current || !window.confirm(`Cancel order ${order.order_id}? This request is sent once and follows the server's current eligibility rules.`)) return;
    cancelPending.current = true;
    setActionError('');
    try { const result = await commerceApi.checkout.cancelOrder(token, order.order_id); client.setQueryData(orderKey(userId, orderId), { tracking: result.order }); await client.invalidateQueries({ queryKey: ['orders', userId] }); }
    catch (error) { setActionError(error.message); await detail.refetch(); }
    finally { cancelPending.current = false; }
  };
  if (!orderId) {
    if (history.isPending) return <PageSkeleton />;
    if (history.isError) return <ErrorCard message={history.error.message} onRetry={() => history.refetch()} />;
    const all = history.data?.orders || [];
    const visible = all.filter((item) => filter === 'active' ? !terminal.has(item.status) : filter === 'completed' ? item.status === 'DELIVERED' : item.status === 'CANCELLED');
    return <div className="page-enter"><header className="mb-6"><p className="text-xs font-bold uppercase tracking-[1.4px] text-[var(--orange)]">Your meal history</p><h1 className="mt-1 text-3xl font-extrabold text-[var(--green)]">Your orders</h1><p className="mt-2 text-sm text-[var(--ink-muted)]">All order and delivery activity is simulated. No payment or delivery occurs.</p></header><div className="mb-4 flex flex-wrap gap-2">{[['active','Active'],['completed','Completed'],['cancelled','Cancelled']].map(([id,label]) => <button key={id} type="button" aria-pressed={filter===id} onClick={() => setFilter(id)} className={`rounded-full px-4 py-2 text-sm font-semibold ${filter===id?'bg-[var(--green)] text-white':'border border-[var(--line)] bg-white text-[var(--green)]'}`}>{label}</button>)}</div>{!visible.length ? <Card><EmptyState title={`No ${filter} orders`} detail="Orders placed from your reviewed cart will appear here." /></Card> : <div className="grid gap-3">{visible.map((item) => <OrderSummary key={item.order_id} order={item} />)}</div>}</div>;
  }
  if (detail.isPending) return <PageSkeleton />;
  if (detail.isError) return <ErrorCard message={detail.error.message} onRetry={() => detail.refetch()} />;
  return <div className="page-enter mx-auto max-w-3xl"><Link to="/orders" className="mb-4 inline-flex items-center gap-2 text-sm font-semibold text-[var(--green)]"><ArrowLeft size={16}/>All orders</Link><header className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-[var(--orange)]">Simulated order details</p><h1 className="mt-1 text-2xl font-extrabold text-[var(--green)]">{order.restaurant.name}</h1><p className="mt-1 break-all font-mono text-xs text-[var(--ink-muted)]">{order.order_id}</p></div><Status status={order.status}/></header><Card className="p-5"><div className="grid gap-3 border-b border-[var(--line)] pb-4 text-sm sm:grid-cols-2"><Fact label="Placed" value={stamp(order.placed_at)}/><Fact label={order.status==='CANCELLED'?'Delivery':'Estimated delivery'} value={order.status==='CANCELLED'?'Delivery cancelled':order.status==='DELIVERED' ? stamp(order.status_history?.find((entry)=>entry.status==='DELIVERED')?.at) : stamp(order.estimated_delivery_at)}/><Fact label="Total" value={formatRupees(order.total)}/><Fact label="Payment" value="Simulated · no charge"/></div><ul className="divide-y divide-[var(--line)]">{order.items.map((item)=><li key={item.dish_id} className="flex justify-between gap-3 py-3 text-sm"><span>{item.name} <span className="text-[var(--ink-muted)]">× {item.quantity}</span></span><strong>{formatRupees(item.line_total)}</strong></li>)}</ul></Card><Card className="mt-4 p-5"><div className="flex items-center gap-2 font-bold text-[var(--green)]"><PackageCheck size={18}/>Delivery lifecycle</div>{order.status==='CANCELLED' ? <div className="mt-4 rounded-xl bg-[#fff0e9] p-4 text-sm text-[#873e2c]"><strong>Delivery cancelled</strong><p className="mt-1">{stamp(order.status_history?.find((entry)=>entry.status==='CANCELLED')?.at)}</p></div> : <ol className="mt-5 grid gap-3 sm:grid-cols-5">{stages.map((stage)=>{const reached=order.status_history?.find((entry)=>entry.status===stage);return <li key={stage} className={`rounded-xl border p-3 ${reached?'border-[#c7ddc3] bg-[#eef6e9]':'border-[var(--line)] bg-white'}`}><span className={`mb-2 block size-2 rounded-full ${reached?'bg-[var(--green)]':'bg-[#c9c9bd]'}`}/><strong className="text-xs">{readable(stage)}</strong><span className="mt-1 block text-[10px] text-[var(--ink-muted)]">{reached?stamp(reached.at):'Waiting'}</span></li>})}</ol>}<p className="mt-4 text-xs text-[var(--ink-muted)]">Delivery status is simulated and follows timestamps stored by the server.</p>{order.cancellation_eligible && <Button type="button" variant="secondary" className="mt-4" onClick={cancel}><XCircle size={15}/>Cancel order</Button>}{actionError&&<p role="alert" className="mt-3 text-sm text-[#873e2c]">{actionError}</p>}</Card><p className="mt-3 flex items-center gap-2 text-xs text-[var(--ink-muted)]"><RefreshCw size={13}/>Live server updates stop when this order reaches a terminal status.</p></div>;
}

export function OrderSummary({order}) { return <Link to={`/orders/${encodeURIComponent(order.order_id)}`} className="block rounded-2xl border border-[var(--line)] bg-[var(--paper)] p-4 transition hover:border-[#b7c6aa]"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="font-bold text-[var(--green)]">{order.restaurant.name}</h2><p className="mt-1 font-mono text-[10px] text-[var(--ink-muted)]">{order.order_id}</p></div><Status status={order.status}/></div><p className="mt-3 text-sm">{order.items.map((item)=>`${item.quantity} × ${item.name}`).join(' · ')}</p><div className="mt-3 flex flex-wrap justify-between gap-2 border-t border-[var(--line)] pt-3 text-xs text-[var(--ink-muted)]"><span>{stamp(order.placed_at)}</span><span className="font-bold text-[var(--green)]">{formatRupees(order.total)}</span><span className="inline-flex items-center gap-1"><Clock3 size={13}/>{order.status==='CANCELLED'?'Delivery cancelled':order.status==='DELIVERED'?'Delivered':`ETA ${stamp(order.estimated_delivery_at)}`}</span></div><p className="mt-2 text-[10px] text-[var(--ink-muted)]">Simulated delivery · No payment charged</p></Link>; }
export function Status({status}) { const cancelled = status === 'CANCELLED'; return <span className={`rounded-full px-3 py-1 text-xs font-bold ${cancelled?'border border-[#e8b79f] bg-[#fff0e9] text-[#873e2c]':'bg-[var(--green-soft)] text-[var(--green)]'}`}>{cancelled?'Delivery cancelled':readable(status)}</span>; }
export function Fact({label,value}) { return <div><p className="text-[10px] font-bold uppercase tracking-wide text-[var(--ink-muted)]">{label}</p><p className="mt-1 font-semibold text-[var(--green)]">{value}</p></div>; }
function ErrorCard({message,onRetry}) { return <Card className="mx-auto max-w-xl p-5"><p role="alert" className="text-sm text-[#873e2c]">{message}</p><Button className="mt-3" variant="secondary" onClick={onRetry}>Try again</Button></Card>; }
