import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Clock3, MapPin, Search, SlidersHorizontal, Star, Store } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { Input } from '../components/ui/Input.jsx';
import { Skeleton } from '../components/ui/Skeleton.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import RepresentativeCuisineImage from '../components/RepresentativeCuisineImage.jsx';

const CUISINES = ['', 'South Indian', 'Chinese', 'Biryani', 'Street Food', 'Healthy', 'Desserts', 'North Indian', 'Seafood'];
const initialFilters = { name: '', cuisine: '', price_band: '', min_rating: '', availability: '', max_distance_km: '', max_eta_minutes: '', sort: 'rating' };
const userKey = (user) => user?._id || user?.id;

export default function RestaurantDiscoveryPage() {
  usePageTitle('Find restaurants');
  const { token, user } = useAuth();
  const [draft, setDraft] = useState(initialFilters);
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ['restaurants', userKey(user), filters, page],
    queryFn: () => commerceApi.restaurants.search(token, { ...filters, page, limit: 9 }),
    enabled: Boolean(token && user),
    placeholderData: (previousData) => previousData,
  });
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const submit = (event) => { event.preventDefault(); setPage(1); setFilters({ ...draft }); };
  const clear = () => { setDraft(initialFilters); setFilters(initialFilters); setPage(1); };
  const profileLabel = useMemo(() => `${user?.dietaryPreference || 'your'} diet${user?.allergens?.length ? ` · avoiding ${user.allergens.join(', ')}` : ''}`, [user]);

  return <div className="page-enter">
    <header className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="mb-2 text-xs font-bold uppercase tracking-[1.5px] text-[var(--orange)]">A good meal is close</p><h1 className="text-3xl font-extrabold tracking-tight text-[var(--green)] sm:text-4xl">Restaurants in {user?.city}</h1><p className="mt-2 max-w-2xl text-sm text-[var(--ink-muted)]">Showing places with menu options that match <span className="font-semibold text-[var(--green)]">{profileLabel}</span>. Your saved restrictions are checked by the restaurant service.</p></div>
      <div className="flex items-center gap-2 rounded-2xl border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm font-semibold text-[var(--green)]"><Store size={17} /> {query.data?.total ?? '…'} places</div>
    </header>

    <Card className="mb-7 p-4 sm:p-5">
      <form onSubmit={submit} aria-label="Restaurant filters" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2"><Input id="restaurant-search" label="Search restaurants" placeholder="Name or a few letters" value={draft.name} onChange={(event) => update('name', event.target.value)} /></div>
        <Select id="cuisine" label="Cuisine" value={draft.cuisine} onChange={(value) => update('cuisine', value)} options={CUISINES.map((value) => [value, value || 'All cuisines'])} />
        <Select id="price-band" label="Price band" value={draft.price_band} onChange={(value) => update('price_band', value)} options={['', '1', '2', '3', '4'].map((value) => [value, value ? `${'₹'.repeat(Number(value))} · band ${value}` : 'Any price'])} />
        <Select id="min-rating" label="Minimum rating" value={draft.min_rating} onChange={(value) => update('min_rating', value)} options={['', '3', '3.5', '4', '4.5'].map((value) => [value, value ? `${value}+ stars` : 'Any rating'])} />
        <Select id="availability" label="Availability" value={draft.availability} onChange={(value) => update('availability', value)} options={ [['', 'Open or closed'], ['true', 'Open now'], ['false', 'Closed']] } />
        <Select id="sort" label="Sort by" value={draft.sort} onChange={(value) => update('sort', value)} options={ [['rating', 'Top rated'], ['distance', 'Nearest'], ['eta', 'Fastest delivery']] } />
        <Input id="max-distance" label="Within (km)" type="number" min="0" max="1000" step="0.1" placeholder="Any distance" value={draft.max_distance_km} onChange={(event) => update('max_distance_km', event.target.value)} />
        <Input id="max-eta" label="Delivery within (min)" type="number" min="0" max="10000" placeholder="Any ETA" value={draft.max_eta_minutes} onChange={(event) => update('max_eta_minutes', event.target.value)} />
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4"><Button type="submit"><SlidersHorizontal size={16} />Apply filters</Button><Button type="button" variant="ghost" onClick={clear}>Clear</Button></div>
      </form>
    </Card>

    {query.isLoading ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading restaurants">{Array.from({ length: 6 }, (_, index) => <Card key={index} className="overflow-hidden p-3"><Skeleton className="h-40 rounded-2xl" /><Skeleton className="mt-4 h-5 w-2/3" /><Skeleton className="mt-3 h-4 w-1/2" /><Skeleton className="mt-5 h-10 w-full" /></Card>)}</div> : query.isError ? <Card className="p-6"><EmptyState title="Restaurants didn’t load" detail={query.error.message || 'Please check your connection and try again.'} /><div className="mt-4 text-center"><Button type="button" variant="secondary" onClick={() => query.refetch()}>Try again</Button></div></Card> : query.data?.items?.length ? <>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{query.data.items.map((restaurant) => <RestaurantCard key={restaurant.id} restaurant={restaurant} />)}</div>
      <div className="mt-7 flex flex-col items-center justify-between gap-3 sm:flex-row"><p className="text-sm text-[var(--ink-muted)]">Page {query.data.page} of {Math.max(1, query.data.pages)} · {query.data.total} restaurants</p><div className="flex gap-2"><Button type="button" variant="secondary" disabled={page <= 1 || query.isFetching} onClick={() => setPage((current) => current - 1)}>Previous</Button><Button type="button" variant="secondary" disabled={page >= query.data.pages || query.isFetching} onClick={() => setPage((current) => current + 1)}>Next</Button></div></div>
    </> : <Card className="p-6"><EmptyState title="No restaurants match those filters" detail="Try widening the distance or delivery time, or clear a filter. Profile safety restrictions still apply." /><div className="mt-4 text-center"><Button type="button" variant="secondary" onClick={clear}>Clear filters</Button></div></Card>}
  </div>;
}

export function RestaurantCard({ restaurant }) {
  const open = restaurant.is_open;
  return <Card className="group flex h-full flex-col overflow-hidden p-3 transition hover:-translate-y-0.5 hover:shadow-[0_15px_36px_rgba(35,60,43,0.09)]">
    <div className="relative h-40 overflow-hidden rounded-[18px] bg-[#e9eddf]">
      <RepresentativeCuisineImage cuisine={restaurant.cuisine} restaurantId={restaurant.id} restaurantName={restaurant.name} className="h-full w-full object-cover transition duration-500 group-hover:scale-[1.03]" />
      <span className={`absolute left-3 top-3 rounded-full px-3 py-1.5 text-xs font-bold ${open ? 'bg-[#edf7e9] text-[#2d633d]' : 'bg-[#fff0e9] text-[#a44c32]'}`}>{open ? 'Open now' : 'Currently closed'}</span>
      <span className="absolute bottom-3 right-3 rounded-full bg-white/90 px-3 py-1.5 text-[10px] font-semibold text-[var(--green)]">Representative image · not this restaurant</span>
    </div>
    <div className="flex flex-1 flex-col px-2 pb-2 pt-4">
      <div className="flex items-start justify-between gap-3"><div><h2 className="text-lg font-extrabold leading-snug text-[var(--green)]">{restaurant.name}</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">{restaurant.cuisine} · {restaurant.city}</p></div><span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#fff6df] px-2.5 py-1.5 text-xs font-bold text-[#8c6421]"><Star size={13} fill="currentColor" />{Number(restaurant.rating).toFixed(1)}</span></div>
      <div className="mt-4 grid grid-cols-2 gap-x-2 gap-y-3 text-xs text-[var(--green)]/80"><span>Band {restaurant.price_band} · {'₹'.repeat(restaurant.price_band)}</span><span className="flex items-center gap-1"><Clock3 size={13} />{restaurant.etaMinutes == null ? 'ETA unavailable' : `${restaurant.etaMinutes} min`}</span><span className="flex items-center gap-1"><MapPin size={13} />{restaurant.distanceKm == null ? 'Distance unavailable' : `${restaurant.distanceKm.toFixed(1)} km away`}</span><span>Prep about {restaurant.prepMinutes} min</span></div>
      <Button as="link" to={`/restaurants/${encodeURIComponent(restaurant.id)}`} variant="secondary" className="mt-5 w-full justify-between" aria-label={`View ${restaurant.name} menu`}>View menu <ArrowRight size={16} /></Button>
    </div>
  </Card>;
}

function Select({ id, label, value, onChange, options }) {
  return <div className="grid gap-1.5"><label htmlFor={id} className="text-sm font-semibold text-[var(--green)]">{label}</label><select id={id} value={value} onChange={(event) => onChange(event.target.value)} className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-4 text-sm text-[var(--green)] focus:border-[var(--green)] focus:outline-none focus:ring-2 focus:ring-[var(--green)]/10">{options.map(([option, title]) => <option key={option} value={option}>{title}</option>)}</select></div>;
}
