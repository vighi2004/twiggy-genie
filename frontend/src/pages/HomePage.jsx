import { ArrowUpRight, Clock3, Heart, ShieldCheck, Utensils } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import mealImage from '../assets/twiggy-home-meal.png';

const notes = [
  { icon: ShieldCheck, title: 'Your choices come first', body: 'Food preferences and dietary needs stay part of every decision.' },
  { icon: Clock3, title: 'Clear from the start', body: 'See what you are choosing before anything is confirmed.' },
  { icon: Heart, title: 'Made to feel easy', body: 'A calmer way to find a meal that feels right today.' },
];

export default function HomePage() {
  usePageTitle('Home');
  return <div className="page-enter">
    <section className="grid overflow-hidden rounded-[30px] bg-[var(--green)] text-white lg:min-h-[430px] lg:grid-cols-[1fr_0.92fr]">
      <div className="flex flex-col justify-center px-6 py-8 sm:px-10 sm:py-10 lg:px-12 lg:py-12"><h1 className="max-w-xl text-[clamp(2.2rem,6vw,4rem)] font-bold leading-[1.04] tracking-[-2px]">Good food,<br /><span className="text-[#f6a878]">good feeling.</span></h1><p className="mt-4 max-w-md text-sm leading-6 text-white/80 sm:text-base sm:leading-7">Tell your Genie what sounds good. We’ll help you find a meal that fits your day and your preferences.</p><div className="mt-6 flex flex-wrap gap-3"><Button as="link" to="/genie" variant="accent" size="lg">Meet your Genie <ArrowUpRight size={17} /></Button><Button as="link" to="/profile" variant="secondary" size="lg" className="border-white/25 bg-white text-[var(--green)] hover:bg-[#f4f2e9]">Set your preferences</Button></div></div>
      <div className="relative min-h-[220px] overflow-hidden sm:min-h-[300px] lg:min-h-full"><img src={mealImage} alt="A colorful Indian meal with dal, rice, fresh salad and roti" className="absolute inset-0 h-full w-full object-cover object-center" /><div className="absolute inset-0 bg-gradient-to-t from-[var(--green)]/25 to-transparent lg:bg-gradient-to-r lg:from-[var(--green)]/15 lg:to-transparent" /></div>
    </section>
    <section className="mt-9 sm:mt-12"><div className="flex items-end justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[1.4px] text-[var(--orange)]">The Twiggy feeling</p><h2 className="mt-2 text-2xl font-bold tracking-tight text-[var(--green)] sm:text-[28px]">A better kind of food day</h2></div><Utensils className="mb-1 hidden text-[var(--green)]/30 sm:block" size={27} /></div><div className="mt-5 grid gap-3 sm:grid-cols-3">{notes.map(({ icon: Icon, title, body }, index) => <Card key={title} className="p-5 sm:p-6"><span className={`grid size-10 place-items-center rounded-2xl ${index === 1 ? 'bg-[#fff0e6] text-[var(--orange)]' : 'bg-[var(--green-soft)] text-[var(--green)]'}`}><Icon size={19} /></span><h3 className="mt-4 font-bold text-[var(--green)]">{title}</h3><p className="mt-2 text-sm leading-6 text-[var(--ink-muted)]">{body}</p></Card>)}</div></section>
    <Card className="mt-5 flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6"><div><p className="text-xs font-bold uppercase tracking-[1.2px] text-[var(--orange)]">Ready when you are</p><p className="mt-1 text-base font-bold text-[var(--green)]">Start with a craving, a mood, or a budget.</p></div><Link to="/genie" className="inline-flex items-center gap-2 text-sm font-bold text-[var(--green)] hover:text-[var(--orange)]">Say hello <ArrowUpRight size={16} /></Link></Card>
  </div>;
}
