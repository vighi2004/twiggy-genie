import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock3, MapPin, Minus, Plus, ShieldCheck, ShoppingBasket, Star, UsersRound, Vegan } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { Input } from '../components/ui/Input.jsx';
import { Skeleton } from '../components/ui/Skeleton.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';
import RepresentativeCuisineImage from '../components/RepresentativeCuisineImage.jsx';

const userKey = (user) => user?._id || user?.id;
const defaultFilters = { search: '', veg_type: '', jain: '', allergens: '', min_price: '', max_price: '', min_rating: '' };

export default function RestaurantMenuPage() {
  const { restaurantId } = useParams();
  const { token, user } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(defaultFilters);
  const [filters, setFilters] = useState(defaultFilters);
  const menuQuery = useQuery({
    queryKey: ['restaurant-menu', userKey(user), restaurantId, filters],
    queryFn: () => commerceApi.restaurants.getMenu(token, restaurantId, { veg_type: filters.veg_type, jain: filters.jain, allergens: filters.allergens, min_price: filters.min_price, max_price: filters.max_price, min_rating: filters.min_rating }),
    enabled: Boolean(token && user && restaurantId),
  });
  const userId = userKey(user);
  const cartQuery = useQuery({ queryKey: ['cart', userId], queryFn: () => commerceApi.checkout.getCart(token), enabled: Boolean(token && userId) });
  const addMutation = useMutation({
    mutationFn: ({ dishId, quantity }) => commerceApi.checkout.addDish(token, dishId, quantity, cartQuery.data.cart.version),
    retry: false,
    onSuccess: async (result) => {
      queryClient.setQueryData(['cart', userId], { cart: result.cart });
      await queryClient.invalidateQueries({ queryKey: ['cart', userId] });
    },
    onError: (error) => {
      if (error.code === 'CART_VERSION_CONFLICT') queryClient.invalidateQueries({ queryKey: ['cart', userId] });
    },
  });
  const groupMutation = useMutation({
    mutationFn: () => commerceApi.groups.create(token, restaurantId),
    retry: false,
    onSuccess: (result) => {
      const inviteUrl = `${window.location.origin}/groups/join/${encodeURIComponent(result.invite_code)}`;
      navigate(`/groups/${encodeURIComponent(result.group_id)}`, { state: { inviteUrl } });
    },
  });
  const restaurant = menuQuery.data?.restaurant;
  usePageTitle(restaurant?.name ? `${restaurant.name} menu` : 'Restaurant menu');
  const dishes = useMemo(() => (menuQuery.data?.items || []).filter((dish) => !filters.search || dish.name.toLocaleLowerCase().includes(filters.search.trim().toLocaleLowerCase())), [menuQuery.data, filters.search]);
  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const submit = (event) => { event.preventDefault(); setFilters({ ...draft }); };
  const clear = () => { setDraft(defaultFilters); setFilters(defaultFilters); };

  if (menuQuery.isLoading) return <div className="page-enter" role="status" aria-label="Loading restaurant menu"><Skeleton className="mb-5 h-5 w-32" /><Skeleton className="h-52 w-full rounded-[24px]" /><Skeleton className="mt-6 h-32 w-full rounded-[24px]" /><div className="mt-5 grid gap-3 sm:grid-cols-2">{[1, 2, 3, 4].map((item) => <Skeleton key={item} className="h-36 rounded-[24px]" />)}</div></div>;
  if (menuQuery.isError) return <div className="page-enter"><Link className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-[var(--green)]" to="/restaurants"><ArrowLeft size={16} />Back to restaurants</Link><Card className="p-6"><EmptyState title="Menu unavailable" detail={menuQuery.error.message || 'The restaurant or menu could not be loaded.'} /><div className="mt-4 text-center"><Button variant="secondary" onClick={() => menuQuery.refetch()}>Try again</Button></div></Card></div>;
  if (!restaurant) return <div className="page-enter"><Link className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-[var(--green)]" to="/restaurants"><ArrowLeft size={16} />Back to restaurants</Link><Card className="p-6"><EmptyState title="Restaurant not found" detail="This canonical restaurant ID is unavailable. Return to discovery to choose another place." /></Card></div>;

  return <div className="page-enter">
    <Link className="mb-5 inline-flex min-h-10 items-center gap-2 text-sm font-semibold text-[var(--green)] hover:text-[var(--orange)]" to="/restaurants"><ArrowLeft size={16} />All restaurants</Link>
    <Card className="mb-6 overflow-hidden">
      <div className="relative h-48 sm:h-60"><RepresentativeCuisineImage cuisine={restaurant.cuisine} restaurantId={restaurant.id} restaurantName={restaurant.name} className="h-full w-full object-cover" /><div className="absolute inset-0 bg-gradient-to-t from-[#172c20]/85 via-[#172c20]/10 to-transparent" /><span className="absolute right-4 top-4 rounded-full bg-white/90 px-3 py-1.5 text-[10px] font-bold text-[var(--green)]">Representative image · not this restaurant</span><div className="absolute inset-x-0 bottom-0 p-5 text-white sm:p-7"><div className="flex flex-wrap items-end justify-between gap-3"><div><p className="mb-1 text-xs font-bold uppercase tracking-wider text-white/80">{restaurant.cuisine} · {restaurant.city}</p><h1 className="text-3xl font-extrabold sm:text-4xl">{restaurant.name}</h1></div><div className="flex items-center gap-2"><span className="inline-flex items-center gap-1 rounded-full bg-[#fff6df] px-3 py-2 text-sm font-bold text-[#76531e]"><Star size={15} fill="currentColor" />{Number(restaurant.rating).toFixed(1)}</span><span className={`rounded-full px-3 py-2 text-xs font-bold ${restaurant.is_open ? 'bg-[#e8f4e4] text-[#24553b]' : 'bg-[#fff0e9] text-[#9a4931]'}`}>{restaurant.is_open ? 'Open now' : 'Currently closed'}</span></div></div></div></div>
      <div className="flex flex-wrap gap-x-6 gap-y-2 px-5 py-4 text-sm text-[var(--green)]/80"><span>Band {restaurant.price_band} · {'₹'.repeat(restaurant.price_band)}</span><span className="inline-flex items-center gap-1.5"><MapPin size={15} />{menuQuery.data.items?.[0]?.distanceKm == null ? 'Delivery distance unavailable' : `${menuQuery.data.items[0].distanceKm.toFixed(1)} km away`}</span><span className="inline-flex items-center gap-1.5"><Clock3 size={15} />Delivery estimate is shown on each dish</span></div>
    </Card>

    <div className="mb-5 flex items-start gap-3 rounded-2xl border border-[#d6e4d2] bg-[#eef5e9] p-4 text-sm text-[var(--green)]"><ShieldCheck className="mt-0.5 shrink-0" size={19} /><p><strong>Profile checked:</strong> menu results already follow your saved {user?.dietaryPreference} preference{user?.allergens?.length ? ` and exclude tagged ${user.allergens.join(', ')}` : ''}. Dataset allergen labels are informational and cannot guarantee real-world safety.</p></div>

    <Card className="mb-6 p-4 sm:p-5"><form onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Menu filters">
      <div className="sm:col-span-2"><Input id="dish-search" label="Find a dish" placeholder="Search this menu" value={draft.search} onChange={(event) => update('search', event.target.value)} /></div>
      <Select id="dish-diet" label="Dietary type" value={draft.veg_type} onChange={(value) => update('veg_type', value)} options={ [['', 'All allowed dishes'], ['veg', 'Vegetarian'], ['egg', 'Contains egg'], ['nonveg', 'Non-vegetarian']] } />
      <Select id="dish-jain" label="Jain compatibility" value={draft.jain} onChange={(value) => update('jain', value)} options={ [['', 'Any compatibility'], ['true', 'Jain friendly'], ['false', 'Not Jain friendly']] } />
      <Input id="dish-allergens" label="Exclude allergens" placeholder="e.g. dairy, soy" value={draft.allergens} hint="Comma-separated supported tags" onChange={(event) => update('allergens', event.target.value.toLowerCase().replaceAll(' ', '_'))} />
      <Input id="dish-min-price" label="Minimum price (₹)" type="number" min="1" value={draft.min_price} onChange={(event) => update('min_price', event.target.value)} />
      <Input id="dish-max-price" label="Maximum price (₹)" type="number" min="1" value={draft.max_price} onChange={(event) => update('max_price', event.target.value)} />
      <Select id="dish-rating" label="Minimum dish rating" value={draft.min_rating} onChange={(value) => update('min_rating', value)} options={ [['', 'Any rating'], ['3', '3+ stars'], ['4', '4+ stars'], ['4.5', '4.5+ stars']] } />
      <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4"><Button type="submit">Filter menu</Button><Button type="button" variant="ghost" onClick={clear}>Clear</Button></div>
    </form></Card>

    <div className="mb-4 flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-2xl font-extrabold text-[var(--green)]">Menu</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">{dishes.length} available match{dishes.length === 1 ? '' : 'es'}</p></div><div className="flex flex-wrap items-center gap-2">{restaurant.is_open && <Button type="button" variant="secondary" size="sm" disabled={groupMutation.isPending} onClick={() => groupMutation.mutate()}><UsersRound size={15}/>{groupMutation.isPending ? 'Starting group…' : 'Start group order'}</Button>}{!restaurant.is_open && <span className="rounded-full bg-[#fff0e9] px-3 py-2 text-xs font-bold text-[#9a4931]">Browsing only · restaurant is closed</span>}</div></div>
    {groupMutation.isError && <div className="mb-4 rounded-xl border border-[#e7b5a4] bg-[#fff0e9] p-3 text-sm text-[#773c2b]" role="alert">Could not start group order. {groupMutation.error.message}</div>}
    {addMutation.isError && <div role="alert" className="mb-4 rounded-2xl border border-[#e7b5a4] bg-[#fff0e9] px-4 py-3 text-sm text-[#773c2b]"><strong>{addMutation.error.code === 'CART_VERSION_CONFLICT' ? 'Your cart changed.' : 'Could not add this dish.'}</strong> {addMutation.error.code === 'CART_VERSION_CONFLICT' ? 'The current cart was refreshed. Please press Add to cart again if you still want this dish.' : addMutation.error.message} <button type="button" className="ml-2 font-bold underline" onClick={() => addMutation.reset()}>Dismiss</button></div>}
    {cartQuery.isError && <div role="alert" className="mb-4 rounded-2xl border border-[#e7b5a4] bg-[#fff0e9] px-4 py-3 text-sm text-[#773c2b]">Your current cart could not be checked, so adding dishes is temporarily disabled. {cartQuery.error.message}</div>}
    {dishes.length ? <div className="grid gap-3 sm:grid-cols-2">{dishes.map((dish) => <DishCard key={dish.id} dish={dish} restaurantOpen={restaurant.is_open} cartReady={!cartQuery.isLoading && !cartQuery.isError} busy={addMutation.isPending} adding={addMutation.isPending && addMutation.variables?.dishId === dish.id} onAdd={(quantity) => addMutation.mutate({ dishId: dish.id, quantity })} />)}</div> : <Card className="p-6"><EmptyState title="No dishes match" detail="Try another search or relax a menu filter. Dishes excluded by your saved restrictions remain hidden." /><div className="mt-4 text-center"><Button type="button" variant="secondary" onClick={clear}>Clear menu filters</Button></div></Card>}
  </div>;
}

export function DishCard({ dish, restaurantOpen, cartReady = false, busy = false, adding = false, onAdd }) {
  const [quantity, setQuantity] = useState(1);
  const allergens = Array.isArray(dish.allergens) ? dish.allergens : null;
  const safeList = allergens?.length ? allergens.join(', ') : allergens ? 'None tagged' : 'Not fully listed';
  const classification = dish.veg_type === 'veg' ? 'Vegetarian' : dish.veg_type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return <Card className={`p-4 sm:p-5 ${!restaurantOpen ? 'opacity-70' : ''}`}>
    <div className="flex items-start justify-between gap-4"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="text-base font-extrabold text-[var(--green)]">{dish.name}</h3>{dish.veg_type === 'veg' && <Vegan size={16} className="text-[#56864b]" aria-label="Vegetarian" />}</div><p className="mt-1 text-xs font-semibold text-[var(--ink-muted)]">{classification} · {dish.jain_friendly ? 'Jain friendly' : 'Not marked Jain friendly'}</p></div><strong className="shrink-0 text-lg font-extrabold text-[var(--green)]">{formatRupees(dish.price)}</strong></div>
    <div className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-[var(--line)] pt-3 text-xs text-[var(--green)]/80"><span>Allergens: {safeList}</span><span>Dish rating: {Number(dish.rating).toFixed(1)} / 5</span><span>Prep: about {dish.prep_minutes} min</span><span>Delivery: {dish.etaMinutes == null ? 'unavailable' : `about ${dish.etaMinutes} min`}</span></div>
    {!restaurantOpen ? <p className="mt-3 text-xs font-semibold text-[#994b34]" role="status">Unavailable while this restaurant is closed.</p> : <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4"><div className="inline-flex items-center rounded-full border border-[var(--line)] bg-white"><button type="button" aria-label={`Decrease ${dish.name} quantity`} className="grid size-10 place-items-center rounded-full text-[var(--green)] hover:bg-[var(--green-soft)] disabled:opacity-40" disabled={quantity <= 1 || busy} onClick={() => setQuantity((value) => Math.max(1, value - 1))}><Minus size={15} /></button><span aria-live="polite" className="min-w-7 text-center text-sm font-bold text-[var(--green)]">{quantity}</span><button type="button" aria-label={`Increase ${dish.name} quantity`} className="grid size-10 place-items-center rounded-full text-[var(--green)] hover:bg-[var(--green-soft)] disabled:opacity-40" disabled={quantity >= 99 || busy} onClick={() => setQuantity((value) => Math.min(99, value + 1))}><Plus size={15} /></button></div><Button type="button" size="sm" disabled={!cartReady || busy} onClick={() => onAdd?.(quantity)}><ShoppingBasket size={15} />{adding ? 'Adding…' : cartReady ? 'Add to cart' : 'Loading cart'}</Button></div>}
  </Card>;
}

function Select({ id, label, value, onChange, options }) {
  return <div className="grid gap-1.5"><label htmlFor={id} className="text-sm font-semibold text-[var(--green)]">{label}</label><select id={id} value={value} onChange={(event) => onChange(event.target.value)} className="min-h-12 w-full rounded-xl border border-[var(--line)] bg-[var(--paper)] px-4 text-sm text-[var(--green)] focus:border-[var(--green)] focus:outline-none focus:ring-2 focus:ring-[var(--green)]/10">{options.map(([option, title]) => <option key={option} value={option}>{title}</option>)}</select></div>;
}
