import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Clock3, Heart, ShieldCheck, Utensils } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';
import { isPersonalizationEnabled, setPersonalizationEnabled } from '../utils/personalization.js';
import HomeHeroCarousel from '../components/HomeHeroCarousel.jsx';
import RepresentativeCuisineImage from '../components/RepresentativeCuisineImage.jsx';

const notes = [
  { icon: ShieldCheck, title: 'Your choices come first', body: 'Food preferences and dietary needs stay part of every decision.' },
  { icon: Clock3, title: 'Clear from the start', body: 'See what you are choosing before anything is confirmed.' },
  { icon: Heart, title: 'Made to feel easy', body: 'A calmer way to find a meal that feels right today.' },
];

export default function HomePage() {
  usePageTitle('Home');
  const { token, user } = useAuth();
  const userId = user?._id || user?.id;
  const [personalizationState, setPersonalizationState] = useState({ userId: null, enabled: true });
  const personalizationEnabled = personalizationState.userId === userId
    ? personalizationState.enabled : isPersonalizationEnabled(userId);
  const preferences = useQuery({
    queryKey: ['meal-recommendations', userId, personalizationEnabled],
    queryFn: () => commerceApi.checkout.getTimeAwareRecommendations(token, personalizationEnabled),
    enabled: Boolean(token && userId),
    staleTime: 60 * 1000,
  });
  const togglePersonalization = (enabled) => {
    setPersonalizationState({ userId, enabled });
    setPersonalizationEnabled(userId, enabled);
  };

  return <div className="page-enter">
    <section className="grid overflow-hidden rounded-[30px] bg-[var(--green)] text-white lg:min-h-[430px] lg:grid-cols-[1fr_0.92fr]">
      <div className="flex flex-col justify-center px-6 py-8 sm:px-10 sm:py-10 lg:px-12 lg:py-12">
        <h1 className="hero-copy-in hero-copy-in-1 max-w-xl text-[clamp(2.2rem,6vw,4rem)] font-bold leading-[1.04] tracking-[-2px]">Good food,<br /><span className="text-[#f6a878]">good feeling.</span></h1>
        <p className="hero-copy-in hero-copy-in-2 mt-4 max-w-md text-sm leading-6 text-white/80 sm:text-base sm:leading-7">Tell your Genie what sounds good. Weâ€™ll help you find a meal that fits your day and your preferences.</p>
        <div className="home-hero-actions hero-copy-in hero-copy-in-3 mt-6 flex flex-wrap gap-3">
          <Button as="link" to="/genie" variant="accent" size="lg">Meet your Genie <ArrowUpRight size={17} /></Button>
          <Button as="link" to="/profile" variant="secondary" size="lg" className="border-white/25 bg-white text-[var(--green)] hover:bg-[#f4f2e9]">Set your preferences</Button>
        </div>
      </div>
      <HomeHeroCarousel />
    </section>
    {userId && <ScrollReveal><MealPeriodRecommendations data={preferences.data} isPending={preferences.isPending} isError={preferences.isError} /></ScrollReveal>}
    {userId && <ScrollReveal><PersonalizedRecommendations preferences={{ ...preferences, data: preferences.data?.preference_summary }} enabled={personalizationEnabled} onToggle={togglePersonalization} /></ScrollReveal>}
    <ScrollReveal><section className="mt-9 sm:mt-12"><div className="flex items-end justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[1.4px] text-[var(--orange)]">The Twiggy feeling</p><h2 className="mt-2 text-2xl font-bold tracking-tight text-[var(--green)] sm:text-[28px]">A better kind of food day</h2></div><Utensils className="mb-1 hidden text-[var(--green)]/30 sm:block" size={27} /></div><div className="mt-5 grid gap-3 sm:grid-cols-3">{notes.map(({ icon: Icon, title, body }, index) => <Card key={title} className="p-5 sm:p-6"><span className={`grid size-10 place-items-center rounded-2xl ${index === 1 ? 'bg-[#fff0e6] text-[var(--orange)]' : 'bg-[var(--green-soft)] text-[var(--green)]'}`}><Icon size={19} /></span><h3 className="mt-4 font-bold text-[var(--green)]">{title}</h3><p className="mt-2 text-sm leading-6 text-[var(--ink-muted)]">{body}</p></Card>)}</div></section></ScrollReveal>
    <ScrollReveal><Card className="mt-5 flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6"><div><p className="text-xs font-bold uppercase tracking-[1.2px] text-[var(--orange)]">Ready when you are</p><p className="mt-1 text-base font-bold text-[var(--green)]">Start with a craving, a mood, or a budget.</p></div><Link to="/genie" className="inline-flex items-center gap-2 text-sm font-bold text-[var(--green)] transition duration-200 hover:translate-x-1 hover:text-[var(--orange)]">Say hello <ArrowUpRight size={16} /></Link></Card></ScrollReveal>
  </div>;
}

export function ScrollReveal({ children }) {
  const elementRef = useRef(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!elementRef.current || typeof window.IntersectionObserver === 'undefined') { setVisible(true); return undefined; }
    const observer = new window.IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) { setVisible(true); observer.disconnect(); }
    }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });
    observer.observe(elementRef.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={elementRef} className={`home-scroll-reveal ${visible ? 'is-visible' : ''}`}>{children}</div>;
}
export function MealPeriodRecommendations({ data, isPending = false, isError = false }) {
  const label = data?.meal_label || 'Meal';
  return <section className="mt-5" aria-label="Meal period recommendations">
    <Card className="p-5 sm:p-6">
      <p className="text-xs font-bold uppercase tracking-[1.2px] text-[var(--orange)]">A good fit for right now</p>
      <h2 className="mt-1 text-xl font-bold text-[var(--green)]">{label} picks for you</h2>
      {isPending && <p className="mt-2 text-sm text-[var(--ink-muted)]">Checking open menus that fit your preferencesâ€¦</p>}
      {isError && <p className="mt-2 text-sm text-[var(--ink-muted)]">Meal picks are unavailable right now. Genie can still search the current catalog.</p>}
      {!isPending && !isError && data?.picks?.length > 0 && <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {data.picks.map((pick) => <article key={pick.dish_id} className="overflow-hidden rounded-2xl border border-[var(--line)] bg-white">
          <div className="relative aspect-[4/3] overflow-hidden bg-[var(--green-soft)]"><RepresentativeCuisineImage cuisine={pick.cuisine} restaurantId={pick.restaurant_id || pick.restaurant_name} restaurantName={pick.restaurant_name} className="h-full w-full object-cover" /><span className="absolute bottom-2 right-2 rounded-full bg-white/90 px-2.5 py-1 text-[10px] font-semibold text-[var(--green)]">Representative image · not this restaurant</span></div>
          <div className="p-4"><div className="flex items-start justify-between gap-3"><div><h3 className="font-bold text-[var(--green)]">{pick.name}</h3><p className="mt-1 text-xs text-[var(--ink-muted)]">{pick.restaurant_name} · {pick.cuisine}</p></div><span className="shrink-0 text-sm font-bold text-[var(--green)]">{formatRupees(pick.price)}</span></div></div>
        </article>)}
      </div>}
      {!isPending && !isError && !data?.picks?.length && <p className="mt-2 text-sm text-[var(--ink-muted)]">{data?.message || 'No matching dishes are available right now. Try Genie again later.'}</p>}
      {!isPending && data?.fallback && data.picks?.length > 0 && <p className="mt-3 text-xs text-[var(--ink-muted)]">{data.message}</p>}
    </Card>
  </section>;
}

export function PersonalizedRecommendations({ preferences, enabled, onToggle }) {
  return <section className="mt-5" aria-label="Personalized recommendations">
      <Card className="p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-[1.2px] text-[var(--orange)]">For you</p>
            <h2 className="mt-1 text-xl font-bold text-[var(--green)]">Recommendations from your delivered orders</h2>
            {!enabled && <p className="mt-2 text-sm text-[var(--ink-muted)]">Order history is not used for recommendations on this device.</p>}
            {enabled && preferences.data?.available && <>
              <p className="mt-2 text-sm text-[var(--ink-muted)]">Based on {preferences.data.completed_order_count} delivered {preferences.data.completed_order_count === 1 ? 'order' : 'orders'}.</p>
              <div className="mt-3 flex flex-wrap gap-2">{preferences.data.cuisines?.slice(0, 3).map((item) => <span key={item.name} className="rounded-full bg-[var(--green-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--green)]">{item.name} Â· {item.orders} {item.orders === 1 ? 'order' : 'orders'}</span>)}</div>
              {preferences.data.dishes?.[0] && <p className="mt-3 text-sm text-[var(--green)]">You often order <strong>{preferences.data.dishes[0].name}</strong> from {preferences.data.dishes[0].restaurant_name}. Genie will check what is currently available before recommending a similar dish.</p>}
              {preferences.data.typical_spend && <p className="mt-1 text-xs text-[var(--ink-muted)]">Typical delivered-order spend: {formatRupees(preferences.data.typical_spend.low)}â€“{formatRupees(preferences.data.typical_spend.high)}</p>}
              <Link to={`/genie?message=${encodeURIComponent('Recommend my favorite cuisine')}`} className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--green)] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#254d30]">Find a current match <ArrowUpRight size={15} /></Link>
            </>}
            {enabled && !preferences.isPending && !preferences.isError && preferences.data && !preferences.data.available && <p className="mt-2 text-sm text-[var(--ink-muted)]">After a delivered order, Genie can use your usual cuisines and dishes as recommendation hints.</p>}
            {enabled && preferences.isError && <p className="mt-2 text-sm text-[var(--ink-muted)]">Your order patterns are unavailable right now. Genie can still make a fresh catalog recommendation.</p>}
          </div>
          <label className="flex shrink-0 items-center gap-2 text-xs font-semibold text-[var(--green)]"><input type="checkbox" checked={enabled} onChange={(event) => onToggle(event.target.checked)} className="size-4 accent-[var(--green)]" />Use my order history</label>
        </div>
      </Card>
  </section>;
}
