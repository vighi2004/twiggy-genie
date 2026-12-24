import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Crosshair, MapPin, Pencil, Plus, Save, ShieldCheck, Star, Trash2, X } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { EmptyState } from '../components/ui/EmptyState.jsx';
import { Input } from '../components/ui/Input.jsx';
import { PageSkeleton } from '../components/ui/Skeleton.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { commerceApi } from '../services/commerceApi.js';
import {
  ALLERGEN_OPTIONS,
  DIETARY_PREFERENCES,
  PROFILE_CITIES,
  requestBrowserCoordinates,
  validateAddressDraft,
  validateProfileDraft,
} from '../utils/profileValidation.js';

const EMPTY_ADDRESS = { label: '', line: '', city: '', lat: '', lng: '' };
const profileKey = (userId) => ['profile', userId];
const toProfileDraft = (profile) => ({
  name: profile.name ?? '',
  city: profile.city ?? '',
  dietaryPreference: profile.dietaryPreference ?? 'veg',
  allergens: [...(profile.allergens ?? [])],
  defaultBudget: String(profile.defaultBudget ?? 500),
});

export default function ProfilePage() {
  usePageTitle('Your profile');
  const { token, user: sessionUser, updateUser } = useAuth();
  const queryClient = useQueryClient();
  const userId = sessionUser?._id || sessionUser?.id;
  const key = useMemo(() => profileKey(userId), [userId]);
  const [profileDraft, setProfileDraft] = useState(null);
  const [profileErrors, setProfileErrors] = useState({});
  const [profileNotice, setProfileNotice] = useState('');
  const [addressDraft, setAddressDraft] = useState(EMPTY_ADDRESS);
  const [addressErrors, setAddressErrors] = useState({});
  const [editingAddressId, setEditingAddressId] = useState(null);
  const [addressEditorOpen, setAddressEditorOpen] = useState(false);
  const [locationMessage, setLocationMessage] = useState('');
  const [addressNotice, setAddressNotice] = useState('');

  const profileQuery = useQuery({
    queryKey: key,
    queryFn: () => commerceApi.profile.getProfile(token),
    enabled: Boolean(token && userId),
  });
  const profile = profileQuery.data?.user;

  useEffect(() => {
    if (!profile) return;
    setProfileDraft((current) => current ?? toProfileDraft(profile));
  }, [profile]);

  const invalidateProfileData = async (includePreferenceResults = false) => {
    await queryClient.invalidateQueries({ queryKey: key });
    if (includePreferenceResults) {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['restaurants'] }),
        queryClient.invalidateQueries({ queryKey: ['cart'] }),
      ]);
    }
  };

  const saveProfile = useMutation({
    mutationFn: (body) => commerceApi.profile.updateProfile(token, body),
    onSuccess: async ({ user: updatedUser }) => {
      if (updatedUser) {
        queryClient.setQueryData(key, { user: updatedUser });
        updateUser(updatedUser);
        setProfileDraft(toProfileDraft(updatedUser));
      }
      await invalidateProfileData(true);
      setProfileNotice('Your preferences have been saved.');
      setProfileErrors({});
    },
  });

  const addressAction = useMutation({
    mutationFn: async (action) => {
      if (action.kind === 'create') return commerceApi.profile.createAddress(token, action.address);
      if (action.kind === 'edit') return commerceApi.profile.updateAddress(token, action.addressId, action.address);
      if (action.kind === 'delete') return commerceApi.profile.deleteAddress(token, action.addressId);
      return commerceApi.profile.setDefaultAddress(token, action.addressId);
    },
    onSuccess: async (_result, action) => {
      await invalidateProfileData();
      const latestUser = queryClient.getQueryData(key)?.user;
      if (latestUser) updateUser(latestUser);
      const messages = {
        create: 'Delivery address added.',
        edit: 'Delivery address updated.',
        delete: 'Delivery address removed.',
        default: 'Default delivery address updated.',
      };
      setAddressNotice(messages[action.kind]);
      setAddressErrors({});
      setLocationMessage('');
      if (action.kind === 'create' || action.kind === 'edit') {
        setAddressEditorOpen(false);
        setEditingAddressId(null);
        setAddressDraft(EMPTY_ADDRESS);
      }
    },
  });

  const busy = saveProfile.isPending || addressAction.isPending;

  const submitProfile = (event) => {
    event.preventDefault();
    if (!profileDraft) return;
    setProfileNotice('');
    const { errors, value } = validateProfileDraft(profileDraft);
    setProfileErrors(errors);
    if (Object.keys(errors).length) return;
    saveProfile.mutate(value);
  };

  const toggleAllergen = (allergen) => {
    setProfileDraft((current) => ({
      ...current,
      allergens: current.allergens.includes(allergen)
        ? current.allergens.filter((value) => value !== allergen)
        : [...current.allergens, allergen],
    }));
    setProfileErrors((current) => ({ ...current, allergens: '' }));
    setProfileNotice('');
  };

  const openNewAddress = () => {
    setAddressNotice('');
    setAddressErrors({});
    setLocationMessage('');
    setEditingAddressId(null);
    setAddressDraft({ ...EMPTY_ADDRESS, city: profile?.city ?? '' });
    setAddressEditorOpen(true);
  };

  const editAddress = (address) => {
    setAddressNotice('');
    setAddressErrors({});
    setLocationMessage('');
    setEditingAddressId(address._id);
    setAddressDraft({
      label: address.label ?? '',
      line: address.line ?? '',
      city: address.city ?? '',
      lat: String(address.lat ?? ''),
      lng: String(address.lng ?? ''),
    });
    setAddressEditorOpen(true);
  };

  const submitAddress = (event) => {
    event.preventDefault();
    setAddressNotice('');
    const { errors, value } = validateAddressDraft(addressDraft);
    setAddressErrors(errors);
    if (Object.keys(errors).length) return;
    addressAction.mutate(editingAddressId
      ? { kind: 'edit', addressId: editingAddressId, address: value }
      : { kind: 'create', address: value });
  };

  const useCurrentLocation = async () => {
    setLocationMessage('Asking your browser for location permission…');
    try {
      const coordinates = await requestBrowserCoordinates();
      setAddressDraft((current) => ({ ...current, lat: String(coordinates.lat), lng: String(coordinates.lng) }));
      setAddressErrors((current) => ({ ...current, lat: '', lng: '' }));
      setLocationMessage('Coordinates added from your device. Review them before saving.');
    } catch (error) {
      setLocationMessage(error.message);
    }
  };

  const deleteAddress = (address) => {
    if (!window.confirm(`Remove ${address.label || 'this delivery address'}?`)) return;
    setAddressNotice('');
    addressAction.mutate({ kind: 'delete', addressId: address._id });
  };

  if (profileQuery.isLoading) return <div className="page-enter"><PageSkeleton /></div>;
  if (profileQuery.isError) return <Card className="page-enter"><EmptyState title="We couldn’t load your profile" detail={profileQuery.error.message || 'Check your connection and try again.'} action={<Button onClick={() => profileQuery.refetch()}>Try again</Button>} /></Card>;
  if (!profile || !profileDraft) return <Card><EmptyState title="Profile unavailable" detail="Sign in again to load your saved profile." /></Card>;

  const defaultAddressId = String(profile.defaultAddressId ?? '');
  const addresses = profile.deliveryAddresses ?? [];
  return <div className="page-enter mx-auto max-w-[960px]">
    <header className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div><p className="text-xs font-bold uppercase tracking-[1.3px] text-[var(--orange)]">Your account</p><h1 className="mt-1 text-3xl font-bold tracking-[-0.8px] text-[var(--green)]">Your profile</h1><p className="mt-2 text-sm text-[var(--ink-muted)]">Keep your food preferences and delivery details up to date.</p></div>
      <div className="flex items-center gap-2 self-start rounded-full bg-[var(--green-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--green)] sm:self-auto"><ShieldCheck size={16} /> Private to your account</div>
    </header>

    <div className="grid gap-5">
      <Card className="p-5 sm:p-7">
        <div className="mb-5"><h2 className="text-lg font-bold text-[var(--green)]">Personal details</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">These details help Twiggy apply your preferences consistently.</p></div>
        <form onSubmit={submitProfile} className="grid gap-4 sm:grid-cols-2">
          <Input id="profile-name" label="Name" value={profileDraft.name} error={profileErrors.name} autoComplete="name" maxLength={100} disabled={busy} onChange={(event) => { setProfileDraft({ ...profileDraft, name: event.target.value }); setProfileErrors({ ...profileErrors, name: '' }); setProfileNotice(''); }} />
          <SelectField id="profile-city" label="City" value={profileDraft.city} error={profileErrors.city} disabled={busy} onChange={(value) => { setProfileDraft({ ...profileDraft, city: value }); setProfileErrors({ ...profileErrors, city: '' }); setProfileNotice(''); }} options={PROFILE_CITIES.map((city) => [city, city])} />
          <SelectField id="profile-diet" label="Dietary preference" value={profileDraft.dietaryPreference} error={profileErrors.dietaryPreference} disabled={busy} onChange={(value) => { setProfileDraft({ ...profileDraft, dietaryPreference: value }); setProfileErrors({ ...profileErrors, dietaryPreference: '' }); setProfileNotice(''); }} options={DIETARY_PREFERENCES.map((diet) => [diet, diet === 'veg' ? 'Vegetarian' : diet === 'jain' ? 'Jain' : diet === 'eggetarian' ? 'Eggetarian' : 'Non-vegetarian'])} />
          <Input id="profile-budget" label="Default meal budget (₹)" type="number" min="1" max="100000" step="1" inputMode="numeric" value={profileDraft.defaultBudget} error={profileErrors.defaultBudget} disabled={busy} onChange={(event) => { setProfileDraft({ ...profileDraft, defaultBudget: event.target.value }); setProfileErrors({ ...profileErrors, defaultBudget: '' }); setProfileNotice(''); }} />
          <fieldset className="sm:col-span-2"><legend className="text-sm font-semibold text-[var(--green)]">Avoid these ingredients</legend><p className="mt-1 text-xs text-[var(--ink-muted)]">Select any restrictions you want applied to food choices.</p><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">{ALLERGEN_OPTIONS.map(({ value, label }) => { const selected = profileDraft.allergens.includes(value); return <label key={value} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-medium transition ${selected ? 'border-[var(--green)] bg-[var(--green-soft)] text-[var(--green)]' : 'border-[var(--line)] bg-white text-[var(--ink-muted)] hover:border-[#aeb9af]'}`}><input type="checkbox" checked={selected} disabled={busy} onChange={() => toggleAllergen(value)} className="size-4 accent-[var(--green)]" />{label}</label>; })}</div>{profileErrors.allergens && <FieldError>{profileErrors.allergens}</FieldError>}</fieldset>
          <div className="flex flex-col gap-3 border-t border-[var(--line)] pt-4 sm:col-span-2 sm:flex-row sm:items-center sm:justify-between">{profileNotice ? <p role="status" className="flex items-center gap-2 text-sm font-medium text-[var(--green)]"><Check size={16} />{profileNotice}</p> : <span className="text-xs text-[var(--ink-muted)]">Your changes apply to future food suggestions and orders.</span>}<Button type="submit" disabled={busy} className="w-full sm:w-auto"><Save size={16} />{saveProfile.isPending ? 'Saving…' : 'Save preferences'}</Button></div>
          {saveProfile.isError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 sm:col-span-2">{saveProfile.error.message || 'Could not save your preferences. Try again.'}</p>}
        </form>
      </Card>

      <Card className="p-5 sm:p-7">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h2 className="text-lg font-bold text-[var(--green)]">Delivery addresses</h2><p className="mt-1 text-sm text-[var(--ink-muted)]">Choose a saved address or add another place you order from.</p></div><Button type="button" variant="secondary" size="sm" onClick={openNewAddress} disabled={busy || addresses.length >= 10}><Plus size={16} />Add address</Button></div>
        {addressNotice && <p role="status" className="mt-4 flex items-center gap-2 text-sm font-medium text-[var(--green)]"><Check size={16} />{addressNotice}</p>}
        {addressAction.isError && <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{addressAction.error.message || 'Could not update that address. Try again.'}</p>}
        {addresses.length === 0 ? <div className="mt-3 rounded-2xl bg-[#f8f7f1]"><EmptyState title="No delivery addresses yet" detail="Add an address with its city and coordinates to use it for future orders." /></div> : <div className="mt-4 grid gap-3">{addresses.map((address) => { const isDefault = String(address._id) === defaultAddressId; return <article key={address._id} className={`rounded-2xl border p-4 sm:p-5 ${isDefault ? 'border-[#b7c8b8] bg-[#f4f8f2]' : 'border-[var(--line)] bg-white'}`}><div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h3 className="font-bold text-[var(--green)]">{address.label || 'Delivery address'}</h3>{isDefault && <span className="inline-flex items-center gap-1 rounded-full bg-[var(--green)] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-white"><Star size={11} fill="currentColor" /> Default</span>}</div><p className="mt-1 text-sm leading-6 text-[var(--green)]/80">{address.line}<br />{address.city}</p><p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--ink-muted)]"><MapPin size={13} />{Number(address.lat).toFixed(5)}, {Number(address.lng).toFixed(5)}</p></div><div className="flex flex-wrap gap-2"><Button type="button" variant="secondary" size="sm" onClick={() => editAddress(address)} disabled={busy}><Pencil size={14} />Edit</Button>{!isDefault && <Button type="button" variant="ghost" size="sm" onClick={() => { setAddressNotice(''); addressAction.mutate({ kind: 'default', addressId: address._id }); }} disabled={busy}>Make default</Button>}<button type="button" onClick={() => deleteAddress(address)} disabled={busy} aria-label={`Remove ${address.label || 'delivery address'}`} className="grid size-10 place-items-center rounded-full text-[#9a5140] transition hover:bg-[#fff0eb] disabled:opacity-50"><Trash2 size={16} /></button></div></div></article>; })}</div>}
        {addressEditorOpen && <form onSubmit={submitAddress} className="mt-5 rounded-2xl border border-[#cbd7cb] bg-[#f7faf5] p-4 sm:p-5"><div className="mb-4 flex items-center justify-between gap-4"><div><h3 className="font-bold text-[var(--green)]">{editingAddressId ? 'Edit delivery address' : 'Add delivery address'}</h3><p className="mt-1 text-xs text-[var(--ink-muted)]">Enter coordinates manually or ask your browser to share its location.</p></div><button type="button" onClick={() => { setAddressEditorOpen(false); setAddressErrors({}); setLocationMessage(''); }} aria-label="Cancel address editing" className="grid size-9 shrink-0 place-items-center rounded-full hover:bg-[var(--green-soft)]"><X size={18} /></button></div>
          <div className="grid gap-4 sm:grid-cols-2"><Input id="address-label" label="Label (optional)" value={addressDraft.label} error={addressErrors.label} maxLength={40} placeholder="Home, work…" disabled={busy} onChange={(event) => { setAddressDraft({ ...addressDraft, label: event.target.value }); setAddressErrors({ ...addressErrors, label: '' }); }} /><SelectField id="address-city" label="City" value={addressDraft.city} error={addressErrors.city} disabled={busy} onChange={(value) => { setAddressDraft({ ...addressDraft, city: value }); setAddressErrors({ ...addressErrors, city: '' }); }} options={PROFILE_CITIES.map((city) => [city, city])} /><div className="sm:col-span-2"><Input id="address-line" label="Street address" value={addressDraft.line} error={addressErrors.line} maxLength={200} autoComplete="street-address" placeholder="Flat, building, street and area" disabled={busy} onChange={(event) => { setAddressDraft({ ...addressDraft, line: event.target.value }); setAddressErrors({ ...addressErrors, line: '' }); }} /></div><Input id="address-lat" label="Latitude" type="number" step="any" min="-90" max="90" inputMode="decimal" value={addressDraft.lat} error={addressErrors.lat} placeholder="For example, 18.5204" disabled={busy} onChange={(event) => { setAddressDraft({ ...addressDraft, lat: event.target.value }); setAddressErrors({ ...addressErrors, lat: '' }); }} /><Input id="address-lng" label="Longitude" type="number" step="any" min="-180" max="180" inputMode="decimal" value={addressDraft.lng} error={addressErrors.lng} placeholder="For example, 73.8567" disabled={busy} onChange={(event) => { setAddressDraft({ ...addressDraft, lng: event.target.value }); setAddressErrors({ ...addressErrors, lng: '' }); }} /></div>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"><Button type="button" variant="ghost" size="sm" onClick={useCurrentLocation} disabled={busy} className="self-start"><Crosshair size={15} />Use my current location</Button><p role={locationMessage.startsWith('Could not') || locationMessage.startsWith('Location permission') || locationMessage.startsWith('Location is') ? 'alert' : 'status'} className="min-h-5 text-xs text-[var(--ink-muted)]">{locationMessage}</p></div>
          <div className="mt-3 flex flex-col-reverse gap-2 border-t border-[#dce6da] pt-4 sm:flex-row sm:justify-end"><Button type="button" variant="secondary" onClick={() => { setAddressEditorOpen(false); setAddressErrors({}); }}>Cancel</Button><Button type="submit" disabled={busy}><Save size={15} />{addressAction.isPending ? 'Saving…' : editingAddressId ? 'Save address' : 'Add address'}</Button></div>
        </form>}
      </Card>
    </div>
  </div>;
}

function SelectField({ id, label, value, onChange, options, error, disabled }) {
  return <div className="grid gap-1.5"><label htmlFor={id} className="text-sm font-semibold text-[var(--green)]">{label}</label><select id={id} value={value} disabled={disabled} aria-invalid={Boolean(error)} className={`min-h-12 w-full rounded-xl border bg-[var(--paper)] px-4 text-sm text-[var(--green)] focus:border-[var(--green)] focus:outline-none focus:ring-2 focus:ring-[var(--green)]/10 disabled:opacity-60 ${error ? 'border-red-400' : 'border-[var(--line)]'}`} onChange={(event) => onChange(event.target.value)}><option value="">Choose an option</option>{options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}</select>{error && <FieldError>{error}</FieldError>}</div>;
}

function FieldError({ children }) {
  return <p role="alert" className="mt-1.5 text-xs text-red-700">{children}</p>;
}
