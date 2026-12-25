import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Link2, Minus, Plus, ShieldCheck, Trash2, UsersRound, X } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';

const key = (user, groupId) => ['group-order', user?._id || user?.id, groupId];

export function groupContributionChange(dishId, quantity, version, operation) {
  if (operation === 'remove' || (operation === 'decrement' && quantity <= 1)) return { dishId, version, remove: true };
  const nextQuantity = operation === 'increment' ? quantity + 1 : quantity - 1;
  return { dishId, quantity: nextQuantity, version };
}

export function GroupCheckoutPreview({ preview, busy, onApprove, onApproveHighValue, onPlace, onReject }) {
  if (!preview) return null;
  return <Card className="border-[#e9b789] bg-[#fffaf3] p-4"><h2 className="font-extrabold text-[var(--green)]">Review server preview</h2><p className="mt-2 text-xs">{preview.items.map((item) => `${item.quantity} × ${item.name}`).join(' · ')}</p><p className="mt-2 text-sm">Total: <strong>{formatRupees(preview.total)}</strong></p><p className="mt-1 text-xs text-[var(--ink-muted)]">Delivery to {preview.address.line}, {preview.address.city}. ETA {preview.eta_minutes} min.</p><p className="mt-1 text-[10px] text-[var(--ink-muted)]">Preview expires {new Date(preview.expires_at).toLocaleTimeString()}.</p>{preview.high_value && <p className="mt-2 text-xs font-semibold text-[#873e2c]">Over ₹2,000: separate high-value approval is required.</p>}<div className="mt-3 grid gap-2">{!preview.primary_approved ? <Button type="button" disabled={busy} onClick={onApprove}><Check size={14}/>Approve group preview</Button> : preview.high_value && !preview.high_value_approved ? <Button type="button" disabled={busy} onClick={onApproveHighValue}><ShieldCheck size={14}/>Approve high-value order separately</Button> : <Button type="button" disabled={busy} onClick={onPlace}><Check size={14}/>Place group order</Button>}<Button type="button" variant="secondary" disabled={busy} onClick={onReject}><X size={14}/>Reject preview</Button></div></Card>;
}

export function GroupInvitePage() {
  const { inviteCode } = useParams();
  const { token } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const started = useRef(false);
  const join = useMutation({ mutationFn: () => commerceApi.groups.join(token, inviteCode), retry: false,
    onSuccess: ({ group }) => navigate(`/groups/${encodeURIComponent(group.group_id)}`, { replace: true }) });
  useEffect(() => { if (token && inviteCode && !started.current) { started.current = true; join.mutate(); } }, [token, inviteCode]);
  useEffect(() => { if (join.isError) setError(join.error.message); }, [join.isError, join.error]);
  usePageTitle('Join group order');
  return <Card className="mx-auto max-w-lg p-6"><h1 className="text-xl font-extrabold text-[var(--green)]">Join a group order</h1>
    {error ? <div className="mt-4" role="alert"><p className="text-sm text-[#873e2c]">{error}</p><Link className="mt-3 inline-block font-bold underline" to="/restaurants">Browse restaurants</Link></div>
      : <p className="mt-3 text-sm text-[var(--ink-muted)]" role="status">Checking this secure invitation…</p>}</Card>;
}

export default function GroupOrderPage() {
  const { groupId } = useParams();
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const location = useLocation();
  const [inviteUrl, setInviteUrl] = useState(location.state?.inviteUrl || '');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const groupKey = key(user, groupId);
  const groupQuery = useQuery({ queryKey: groupKey, queryFn: async () => (await commerceApi.groups.get(token, groupId)).group,
    enabled: Boolean(token && groupId), refetchInterval: (query) => ['OPEN', 'PREVIEWED'].includes(query.state.data?.status) ? 3500 : false,
    retry: false });
  const group = groupQuery.data;
  useEffect(() => {
    setPreview(group?.status === 'PREVIEWED' ? group.active_preview || null : null);
  }, [group?.active_preview?.confirmation_id, group?.version, group?.status]);
  const menuQuery = useQuery({ queryKey: ['group-menu', user?._id || user?.id, group?.restaurant?.id],
    queryFn: () => commerceApi.restaurants.getMenu(token, group.restaurant.id), enabled: Boolean(token && group?.restaurant?.id) });
  const ownItems = useMemo(() => new Map((group?.members || []).find((member) => member.is_you)?.items.map((item) => [item.dish_id, item]) || []), [group]);
  const refresh = async () => {
    setPreview(null);
    setError('');
    await queryClient.invalidateQueries({ queryKey: groupKey, exact: true });
    await groupQuery.refetch();
  };
  const contribution = useMutation({
    mutationFn: ({ dishId, quantity, version, remove = false }) => remove
      ? commerceApi.groups.removeContribution(token, groupId, dishId, version)
      : commerceApi.groups.setContribution(token, groupId, dishId, quantity, version),
    retry: false,
    onSuccess: refresh,
    onError: async (failure) => { setError(failure.message); if (failure.code === 'GROUP_VERSION_CONFLICT') await groupQuery.refetch(); },
  });
  const previewOrder = useMutation({ mutationFn: () => commerceApi.groups.preview(token, groupId, group.version), retry: false,
    onSuccess: (value) => { setPreview(value.preview); setError(''); }, onError: (failure) => setError(failure.message) });
  const approve = useMutation({
    mutationFn: ({ stage, decision = 'approve' }) => commerceApi.groups.approve(token, groupId, preview.confirmation_id, stage, decision),
    retry: false,
    onSuccess: async (result, variables) => {
      if (result.status === 'rejected') { setPreview(null); await groupQuery.refetch(); }
      else setPreview((current) => ({ ...current, primary_approved: current.primary_approved || variables.stage === 'primary',
        high_value_approved: current.high_value_approved || variables.stage === 'high_value' }));
      setError('');
    },
    onError: (failure) => setError(failure.message),
  });
  const place = useMutation({ mutationFn: () => commerceApi.groups.place(token, groupId, preview.confirmation_id), retry: false,
    onSuccess: async () => { setPreview(null); await groupQuery.refetch(); }, onError: (failure) => setError(failure.message) });
  usePageTitle(group?.restaurant?.name ? `Group order · ${group.restaurant.name}` : 'Group order');

  if (groupQuery.isPending) return <Card className="mx-auto max-w-3xl p-6" role="status">Loading group order…</Card>;
  if (groupQuery.isError) return <Card className="mx-auto max-w-xl p-6"><EmptyState title="Group order unavailable" detail={groupQuery.error.message} /><Link className="mt-4 inline-block font-bold underline" to="/restaurants">Browse restaurants</Link></Card>;
  const busy = contribution.isPending || previewOrder.isPending || approve.isPending || place.isPending;
  const canEdit = ['OPEN', 'PREVIEWED'].includes(group.status);
  const activePreview = preview?.group_version === group.version && group.status === 'PREVIEWED' ? preview : null;
  const clipboard = async () => { try { await navigator.clipboard.writeText(inviteUrl); setError('Invitation link copied.'); } catch { setError('Copy was blocked. Select and copy the invitation link.'); } };
  return <div className="page-enter mx-auto max-w-4xl">
    <Link to="/restaurants" className="mb-4 inline-flex items-center gap-2 text-sm font-semibold text-[var(--green)]"><ArrowLeft size={16}/>Restaurants</Link>
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-[var(--orange)]">Shared meal</p><h1 className="mt-1 text-3xl font-extrabold text-[var(--green)]">{group.restaurant?.name || 'Group order'}</h1><p className="mt-1 text-sm text-[var(--ink-muted)]">Members manage only their own items. The host controls checkout.</p></div><span className="rounded-full bg-[var(--green-soft)] px-3 py-1.5 text-xs font-bold text-[var(--green)]">{group.status}</span></header>
    {inviteUrl && group.is_host && canEdit && <Card className="mb-4 border-[#d6e4d2] bg-[#f5f9f1] p-4"><div className="flex items-start gap-3"><Link2 className="mt-1 shrink-0" size={17}/><div className="min-w-0 flex-1"><h2 className="font-bold text-[var(--green)]">Invite friends</h2><p className="mt-1 break-all text-xs text-[var(--ink-muted)]">{inviteUrl}</p><p className="mt-1 text-[10px] text-[var(--ink-muted)]">This link expires with the group order.</p></div><Button type="button" size="sm" variant="secondary" onClick={clipboard}><Copy size={14}/>Copy</Button></div></Card>}
    {group.status === 'EXPIRED' && <Card className="mb-4 p-4 text-sm text-[#873e2c]">This group invitation and order have expired.</Card>}
    {!group.restaurant?.is_open && canEdit && <Card className="mb-4 p-4 text-sm text-[#873e2c]">This restaurant is currently closed; contributions and checkout are unavailable.</Card>}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
      <section className="space-y-4">
        <Card className="p-4"><h2 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><UsersRound size={18}/>Members and contributions</h2><div className="mt-3 space-y-3">{group.members.map((member) => <section key={member.member_key} className="rounded-xl border border-[var(--line)] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-sm text-[var(--green)]">{member.name}{member.is_host ? ' · Host' : ''}{member.is_you ? ' · You' : ''}</strong><strong className="text-sm">{formatRupees(member.subtotal)}</strong></div>{member.items.length ? <ul className="mt-2 divide-y divide-[var(--line)]">{member.items.map((item) => <li key={`${member.member_key}:${item.dish_id}`} data-dish-id={item.dish_id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"><span>{item.name} × {item.quantity}{item.available ? '' : ' · Unavailable'}</span><span className="flex items-center gap-2">{item.line_total == null ? '—' : formatRupees(item.line_total)}{member.is_you && canEdit && <span className="inline-flex items-center gap-1"><Button type="button" size="sm" variant="ghost" disabled={busy || !item.available} aria-label={`Decrease ${item.name}`} data-dish-id={item.dish_id} onClick={() => contribution.mutate(groupContributionChange(item.dish_id, item.quantity, group.version, 'decrement'))}><Minus size={13}/></Button><span className="min-w-5 text-center font-bold" aria-label={`${item.quantity} items`}>{item.quantity}</span><Button type="button" size="sm" variant="ghost" disabled={busy || item.quantity >= 99 || !item.available} aria-label={`Increase ${item.name}`} data-dish-id={item.dish_id} onClick={() => contribution.mutate(groupContributionChange(item.dish_id, item.quantity, group.version, 'increment'))}><Plus size={13}/></Button><Button type="button" size="sm" variant="ghost" disabled={busy || !item.available} aria-label={`Remove ${item.name}`} data-dish-id={item.dish_id} onClick={() => contribution.mutate(groupContributionChange(item.dish_id, item.quantity, group.version, 'remove'))}><Trash2 size={13}/></Button></span>}</span></li>)}</ul> : <p className="mt-2 text-xs text-[var(--ink-muted)]">No dishes contributed yet.</p>}</section>)}</div><div className="mt-4 flex justify-between border-t border-[var(--line)] pt-3 text-sm font-extrabold text-[var(--green)]"><span>Combined current total</span><span>{formatRupees(group.combined_total)}</span></div></Card>
        {canEdit && group.restaurant?.is_open && <Card className="p-4"><h2 className="font-extrabold text-[var(--green)]">Browse this restaurant’s menu</h2>{menuQuery.isPending ? <p className="mt-2 text-sm" role="status">Loading menu…</p> : menuQuery.isError ? <p className="mt-2 text-sm text-[#873e2c]" role="alert">{menuQuery.error.message}</p> : <ul className="mt-3 divide-y divide-[var(--line)]">{(menuQuery.data?.items || []).map((dish) => { const own = ownItems.get(dish.id); return <li key={dish.id} data-dish-id={dish.id} className="flex items-center justify-between gap-3 py-3"><div className="min-w-0"><strong className="text-sm text-[var(--green)]">{dish.name}</strong><p className="mt-1 text-xs text-[var(--ink-muted)]">{formatRupees(dish.price)} · {dish.veg_type}{dish.allergens?.length ? ` · Contains tagged allergens: ${dish.allergens.join(', ')}` : ''}</p></div><Button type="button" size="sm" disabled={busy || !group.restaurant.is_open || (own?.quantity ?? 0) >= 99} data-dish-id={dish.id} onClick={() => contribution.mutate(groupContributionChange(dish.id, own?.quantity ?? 0, group.version, 'increment'))}><Plus size={14}/>{own ? 'Add one' : 'Add'}</Button></li>; })}</ul>}<p className="mt-3 text-[10px] text-[var(--ink-muted)]">The server rechecks current prices and each member’s saved restrictions and budget.</p></Card>}
      </section>
      <aside className="space-y-4"><Card className="p-4"><h2 className="font-extrabold text-[var(--green)]">Group checkout</h2><p className="mt-2 text-sm">Combined total: <strong>{formatRupees(group.combined_total)}</strong></p><p className="mt-2 text-xs text-[var(--ink-muted)]">Checkout uses the host’s saved delivery address and restrictions. Your personal cart is not changed.</p>{group.is_host && canEdit && <Button type="button" className="mt-4 w-full" disabled={busy || group.combined_total <= 0 || !group.restaurant?.is_open} onClick={() => previewOrder.mutate()}><ShieldCheck size={15}/>Prepare authoritative preview</Button>}{group.status === 'PLACED' && <p className="mt-3 text-sm text-[var(--green)]" role="status">Group order placed. {group.is_host && group.order_id && <Link to={`/orders/${encodeURIComponent(group.order_id)}`} className="font-bold underline">View order</Link>}</p>}</Card>
        {activePreview && group.is_host && <GroupCheckoutPreview preview={activePreview} busy={busy}
          onApprove={() => approve.mutate({ stage: 'primary' })}
          onApproveHighValue={() => approve.mutate({ stage: 'high_value' })}
          onPlace={() => place.mutate()}
          onReject={() => approve.mutate({ stage: activePreview.high_value && activePreview.primary_approved ? 'high_value' : 'primary', decision: 'reject' })} />}
      </aside>
    </div>
    {error && <p role="alert" className="mt-4 rounded-xl border border-[#e7b5a4] bg-[#fff0e9] p-3 text-sm text-[#773c2b]">{error}</p>}
    {groupQuery.isRefetching && <p className="mt-3 text-xs text-[var(--ink-muted)]" role="status">Refreshing shared contributions…</p>}
  </div>;
}
