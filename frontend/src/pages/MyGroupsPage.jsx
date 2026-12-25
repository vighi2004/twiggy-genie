import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Link2, UsersRound } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { Input } from '../components/ui/Input.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';
import { parseGroupInvitation } from '../utils/groupInvitations.js';

export default function MyGroupsPage() {
  const { token, user } = useAuth();
  const navigate = useNavigate();
  const [inviteText, setInviteText] = useState('');
  const [inputError, setInputError] = useState('');
  const userId = user?._id || user?.id;
  const groupsQuery = useQuery({ queryKey: ['my-groups', userId], queryFn: () => commerceApi.groups.list(token), enabled: Boolean(token && userId), retry: false });
  const join = useMutation({ mutationFn: (code) => commerceApi.groups.join(token, code), retry: false,
    onSuccess: ({ group }) => navigate(`/groups/${encodeURIComponent(group.group_id)}`) });
  usePageTitle('My groups');

  const submitInvite = (event) => {
    event.preventDefault();
    const code = parseGroupInvitation(inviteText);
    if (!code) { setInputError('Paste a valid Twiggy group invitation link or code.'); return; }
    setInputError('');
    join.mutate(code);
  };

  return <div className="page-enter mx-auto max-w-3xl">
    <header className="mb-5"><p className="text-xs font-bold uppercase tracking-wide text-[var(--orange)]">Shared meals</p><h1 className="mt-1 text-3xl font-extrabold text-[var(--green)]">My groups</h1><p className="mt-2 text-sm text-[var(--ink-muted)]">Reopen an active group or join with an invitation from a friend.</p></header>
    <Card className="mb-5 p-4 sm:p-5"><h2 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><Link2 size={18}/>Join a group</h2><form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={submitInvite}><Input id="group-invitation" label="Group invitation link or code" value={inviteText} onChange={(event) => { setInviteText(event.target.value); setInputError(''); }} placeholder="Paste the invitation link or code" autoComplete="off" /><Button type="submit" disabled={join.isPending}>{join.isPending ? 'Joining…' : 'Join group'}<ArrowRight size={15}/></Button></form>{inputError && <p className="mt-2 text-sm text-[#873e2c]" role="alert">{inputError}</p>}{join.isError && <p className="mt-2 text-sm text-[#873e2c]" role="alert">{join.error.message}</p>}</Card>
    {groupsQuery.isPending ? <Card className="p-5" role="status">Loading active groups…</Card> : groupsQuery.isError ? <Card className="p-5"><EmptyState title="Groups unavailable" detail={groupsQuery.error.message}/></Card> : groupsQuery.data.groups.length === 0 ? <Card className="p-5"><EmptyState title="No active groups yet" detail="Start a group from a restaurant menu or join with an invitation link."/><Link className="mt-4 inline-flex font-bold text-[var(--green)] underline" to="/restaurants">Browse restaurants</Link></Card> : <section aria-label="Active group orders" className="space-y-3">{groupsQuery.data.groups.map((group) => <Card key={group.group_id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"><div className="min-w-0"><p className="flex items-center gap-2 font-extrabold text-[var(--green)]"><UsersRound size={17}/>{group.restaurant?.name || 'Group order'}</p><p className="mt-1 text-xs text-[var(--ink-muted)]">{group.members.length} members · {group.status.toLowerCase()} · Updated total {formatRupees(group.combined_total)}</p></div><Button as="link" to={`/groups/${encodeURIComponent(group.group_id)}`} variant="secondary">Open group<ArrowRight size={15}/></Button></Card>)}</section>}
  </div>;
}
