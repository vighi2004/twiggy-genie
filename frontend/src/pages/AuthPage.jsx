import { useState } from 'react';
import { ArrowLeft, ArrowRight, Eye, EyeOff, Leaf, LockKeyhole, Mail, MapPin, Sparkles, UserRound } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { getAuthDestination, withAuthDestination } from '../utils/authReturnTo.js';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function LoginPage() {
  return <AuthPage mode="login" />;
}

export function SignupPage() {
  return <AuthPage mode="signup" />;
}

function AuthPage({ mode }) {
  const isSignup = mode === 'signup';
  const { isAuthenticated, signIn, signUp } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: '', email: '', password: '', city: '' });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const destination = getAuthDestination(location);
  usePageTitle(isSignup ? 'Create account' : 'Sign in');

  if (isAuthenticated) return <Navigate to={destination} replace />;

  const update = (event) => {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: '' }));
    setServerError('');
  };

  const validate = () => {
    const nextErrors = {};
    if (isSignup && !form.name.trim()) nextErrors.name = 'Enter your name.';
    if (!EMAIL_PATTERN.test(form.email.trim())) nextErrors.email = 'Enter a valid email address.';
    if (!form.password) nextErrors.password = 'Enter your password.';
    else if (isSignup && (form.password.length < 10 || form.password.length > 128)) nextErrors.password = 'Use 10 to 128 characters.';
    if (isSignup && !form.city) nextErrors.city = 'Choose your city.';
    setErrors(nextErrors);
    return Object.keys(nextErrors).length === 0;
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!validate()) return;
    setSubmitting(true);
    setServerError('');
    try {
      const credentials = { email: form.email.trim(), password: form.password };
      if (isSignup) await signUp({ name: form.name.trim(), ...credentials, dietaryPreference: 'veg', allergens: [], city: form.city, defaultBudget: 500 });
      else await signIn(credentials);
      navigate(destination, { replace: true });
    } catch (error) {
      setServerError(error.message || 'We couldn’t complete that request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const expired = location.state?.reason === 'expired';
  return <div className="page-enter mx-auto grid max-w-[1000px] overflow-hidden rounded-[30px] border border-[var(--line)] bg-[var(--paper)] shadow-[0_24px_80px_-55px_rgba(24,59,42,0.35)] md:grid-cols-[0.9fr_1.1fr]">
    <aside className="relative hidden min-h-[560px] flex-col justify-between overflow-hidden bg-[var(--green)] p-9 text-white md:flex lg:p-11">
      <div className="absolute -right-20 -top-20 size-64 rounded-full border border-white/10" /><div className="absolute -right-8 -top-8 size-40 rounded-full border border-white/10" />
      <Link to="/" className="relative inline-flex w-fit items-center gap-2 text-lg font-extrabold tracking-tight"><span className="grid size-9 place-items-center rounded-xl bg-white/10"><Leaf size={19} /></span>twiggy<span className="text-[#f6a878]">.</span></Link>
      <div className="relative"><span className="grid size-11 place-items-center rounded-2xl bg-white/10 text-[#f6a878]"><Sparkles size={21} /></span><h1 className="mt-5 max-w-sm text-4xl font-bold leading-tight tracking-[-1.3px]">Good food starts with knowing you.</h1><p className="mt-4 max-w-sm text-sm leading-6 text-white/70">Your preferences stay close, so choosing what feels right can feel a little easier.</p></div>
      <p className="relative text-xs text-white/55">Thoughtful choices, one good meal at a time.</p>
    </aside>
    <section className="px-6 py-7 sm:px-10 sm:py-10 lg:px-12 lg:py-12">
      <Link to="/" className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink-muted)] hover:text-[var(--green)] md:hidden"><ArrowLeft size={14} /> Home</Link>
      <div className="mt-5 md:mt-0"><p className="text-xs font-bold uppercase tracking-[1.2px] text-[var(--orange)]">{isSignup ? 'Your table is waiting' : 'Welcome back'}</p><h2 className="mt-2 text-3xl font-bold tracking-[-0.8px] text-[var(--green)]">{isSignup ? 'Create your account' : 'Sign in to Twiggy'}</h2><p className="mt-2 text-sm text-[var(--ink-muted)]">{isSignup ? 'A few details to make your food choices feel personal.' : 'Pick up where your next good meal begins.'}</p></div>
      {expired && <div role="status" className="mt-5 rounded-xl border border-[#f2cfb9] bg-[#fff5ed] px-4 py-3 text-sm text-[#84411f]">Your session expired. Sign in again to continue.</div>}
      {serverError && <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm leading-5 text-red-800">{serverError}</div>}
      <form onSubmit={submit} noValidate className="mt-6 grid gap-4">
        {isSignup && <FormField id="name" label="Your name" icon={UserRound} value={form.name} error={errors.name} onChange={update} autoComplete="name" placeholder="What should we call you?" />}
        <FormField id="email" label="Email address" icon={Mail} value={form.email} error={errors.email} onChange={update} type="email" autoComplete="email" placeholder="you@example.com" />
        <div><label htmlFor="password" className="mb-1.5 block text-sm font-semibold text-[var(--green)]">Password</label><div className={`flex min-h-12 items-center rounded-xl border bg-[var(--paper)] px-3 transition focus-within:border-[var(--green)] focus-within:ring-2 focus-within:ring-[var(--green)]/10 ${errors.password ? 'border-red-400' : 'border-[var(--line)]'}`}><LockKeyhole className="ml-1 text-[#94a198]" size={17} /><input id="password" name="password" type={showPassword ? 'text' : 'password'} value={form.password} onChange={update} autoComplete={isSignup ? 'new-password' : 'current-password'} aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? 'password-help' : undefined} className="min-w-0 flex-1 bg-transparent px-3 py-3 text-sm text-[var(--green)] outline-none placeholder:text-[#9ca89f]" placeholder={isSignup ? 'At least 10 characters' : 'Your password'} /><button type="button" onClick={() => setShowPassword((shown) => !shown)} aria-label={showPassword ? 'Hide password' : 'Show password'} className="grid size-9 place-items-center rounded-lg text-[var(--ink-muted)] hover:bg-[var(--green-soft)]">{showPassword ? <EyeOff size={17} /> : <Eye size={17} />}</button></div>{errors.password && <p id="password-help" className="mt-1.5 text-xs text-red-700">{errors.password}</p>}</div>
        {isSignup && <div><label htmlFor="city" className="mb-1.5 block text-sm font-semibold text-[var(--green)]">Your city</label><div className={`flex min-h-12 items-center rounded-xl border bg-[var(--paper)] px-3 ${errors.city ? 'border-red-400' : 'border-[var(--line)]'}`}><MapPin className="ml-1 shrink-0 text-[#94a198]" size={17} /><select id="city" name="city" value={form.city} onChange={update} aria-invalid={Boolean(errors.city)} className="min-w-0 flex-1 bg-transparent px-3 py-3 text-sm text-[var(--green)] outline-none"><option value="">Choose your city</option>{CITIES.map((city) => <option key={city} value={city}>{city}</option>)}</select></div>{errors.city && <p className="mt-1.5 text-xs text-red-700">{errors.city}</p>}</div>}
        {isSignup && <Card className="flex items-start gap-3 border-transparent bg-[var(--green-soft)] p-3.5"><Leaf className="mt-0.5 shrink-0 text-[var(--green)]" size={16} /><p className="text-xs leading-5 text-[var(--green)]">We’ll start with vegetarian preferences. You can update your food choices later.</p></Card>}
        <Button type="submit" size="lg" disabled={submitting} className="mt-1 w-full rounded-xl">{submitting ? <><span className="size-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />{isSignup ? 'Creating your account…' : 'Signing you in…'}</> : <>{isSignup ? 'Create account' : 'Sign in'} <ArrowRight size={17} /></>}</Button>
      </form>
      <p className="mt-5 text-center text-sm text-[var(--ink-muted)]">{isSignup ? 'Already have an account?' : 'New to Twiggy?'} <Link to={withAuthDestination(isSignup ? '/login' : '/signup', destination)} className="font-bold text-[var(--green)] underline decoration-[var(--orange)] decoration-2 underline-offset-4">{isSignup ? 'Sign in' : 'Create an account'}</Link></p>
      <p className="mt-6 text-center text-[11px] leading-5 text-[var(--ink-muted)]">Your account helps keep your preferences and orders connected to you.</p>
    </section>
  </div>;
}

function FormField({ id, label, icon: Icon, value, error, onChange, ...props }) {
  return <div><label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-[var(--green)]">{label}</label><div className={`flex min-h-12 items-center rounded-xl border bg-[var(--paper)] px-3 transition focus-within:border-[var(--green)] focus-within:ring-2 focus-within:ring-[var(--green)]/10 ${error ? 'border-red-400' : 'border-[var(--line)]'}`}><Icon className="ml-1 shrink-0 text-[#94a198]" size={17} /><input id={id} name={id} value={value} onChange={onChange} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-help` : undefined} className="min-w-0 flex-1 bg-transparent px-3 py-3 text-sm text-[var(--green)] outline-none placeholder:text-[#9ca89f]" {...props} /></div>{error && <p id={`${id}-help`} className="mt-1.5 text-xs text-red-700">{error}</p>}</div>;
}
