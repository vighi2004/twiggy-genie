import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Bot, Check, Clock3, LoaderCircle, Mic, MicOff, RotateCcw, Send, ShieldCheck, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { Button } from '../components/ui/Button.jsx';
import { Card } from '../components/ui/Card.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { usePageTitle } from '../hooks/usePageTitle.js';
import { aiApi, streamConversation } from '../services/aiApi.js';
import { commerceApi } from '../services/commerceApi.js';
import { formatRupees } from '../utils/format.js';
import { detectGenieResponseLanguage, genieErrorMessage } from '../utils/genieErrors.js';
import { isPersonalizationEnabled } from '../utils/personalization.js';
import { claimAutoReadResponse, createSpeechRecognition, isSpeechRecognitionSupported, isSpeechSynthesisSupported, startSpeechOutput } from '../utils/voice.js';
import { createConversationEventGate, createNewChatUiState } from '../utils/genieConversation.js';

const starters = ['Find a veg dinner under ₹500', 'Mujhe Jain-friendly dinner suggest karo', 'Show my cart and help me check out'];
const staleCodes = new Set(['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE', 'CONFIRMATION_CONSUMED', 'CONFIRMATION_REPLAYED', 'INVALID_APPROVAL']);
export default function GeniePage() {
  usePageTitle('Genie AI');
  const { token, user } = useAuth();
  const errorText = (error) => genieErrorMessage(error, voiceLanguage);
  const location = useLocation();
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
  const [activity, setActivity] = useState([]);
  const [voiceLanguage, setVoiceLanguage] = useState('en-IN');
  const [recording, setRecording] = useState(false);
  const [voiceError, setVoiceError] = useState('');
  const [speakingMessage, setSpeakingMessage] = useState(null);
  const [autoReadReplies, setAutoReadReplies] = useState(true);
  const [speechMuted, setSpeechMuted] = useState(false);
  const autoReadRepliesRef = useRef(true);
  const speechMutedRef = useRef(false);
  const bottomRef = useRef(null);
  const busyRef = useRef(false);
  const streamRequestRef = useRef(null);
  const recognitionRef = useRef(null);
  const recognitionGenerationRef = useRef(0);
  const voiceDraftRef = useRef(false);
  const speechControllerRef = useRef(null);
  const speechGenerationRef = useRef(0);
  const autoReadRequestIdsRef = useRef(new Set());
  const conversationEventGateRef = useRef(createConversationEventGate());
  const scrollContainerRef = useRef(null);
  const resetScrollPendingRef = useRef(false);
  const voiceInputSupported = isSpeechRecognitionSupported();
  const voiceOutputSupported = isSpeechSynthesisSupported();
  useEffect(() => {
    const requestedMessage = new URLSearchParams(location.search).get('message');
    if (requestedMessage && requestedMessage.length <= 4000) setDraft(requestedMessage);
  }, [location.search]);
  useEffect(() => {
    if (resetScrollPendingRef.current) {
      if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
      if (!busy) resetScrollPendingRef.current = false;
      return;
    }
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, busy, pending, pendingCancellation]);
  useEffect(() => () => {
    recognitionRef.current?.abort?.();
    speechGenerationRef.current += 1;
    speechControllerRef.current?.stop();
  }, []);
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
    if (result.order) await queryClient.invalidateQueries({ queryKey: ['order-preferences', userId] });
    if (result.order || result.cancellation || result.tracking || result.status === 'cancelled' || result.status === 'placed') {
      await queryClient.invalidateQueries({ queryKey: ['orders', userId] });
    }
  };
  const stopRecording = () => {
    try { recognitionRef.current?.stop(); }
    catch { setRecording(false); recognitionRef.current = null; }
  };
  const startRecording = () => {
    if (!voiceInputSupported || recognitionRef.current || busyRef.current || pending || pendingCancellation) return;
    stopSpeaking();
    setVoiceError('');
    const generation = ++recognitionGenerationRef.current;
    let recognition;
    recognition = createSpeechRecognition(globalThis, {
      language: voiceLanguage,
      isCurrent: () => recognitionRef.current === recognition && recognitionGenerationRef.current === generation,
      onStart: () => setRecording(true),
      onEnd: () => {
        if (recognitionRef.current === recognition) recognitionRef.current = null;
        setRecording(false);
      },
      onError: (message) => {
        setVoiceError(message);
        setRecording(false);
        if (recognitionRef.current === recognition) {
          recognitionGenerationRef.current += 1;
          recognitionRef.current = null;
        }
      },
      onNoResult: () => setVoiceError('No final transcript was received. Check the selected speech language or try again.'),
      onTranscript: (transcript) => setDraft((current) => {
        voiceDraftRef.current = true;
        const separator = current && !/\s$/.test(current) ? ' ' : '';
        return `${current}${separator}${transcript}`.slice(0, 4000);
      }),
    });
    if (!recognition) { setVoiceError('Voice input is not supported in this browser. You can type your message.'); return; }
    recognitionRef.current = recognition;
    try { recognition.start(); setRecording(true); }
    catch { recognitionRef.current = null; setRecording(false); setVoiceError('The microphone could not start. Check browser permission or type your message.'); }
  };
  const stopSpeaking = () => {
    speechGenerationRef.current += 1;
    speechControllerRef.current?.stop();
    speechControllerRef.current = null;
    setSpeakingMessage(null);
  };
  const playSpeech = (text, messageId, responseLanguage = voiceLanguage) => {
    if (speechMutedRef.current) return;
    speechGenerationRef.current += 1;
    const generation = speechGenerationRef.current;
    speechControllerRef.current?.stop();
    speechControllerRef.current = null;
    setSpeakingMessage(null);
    setVoiceError('');
    const controller = startSpeechOutput(text, {
      language: responseLanguage,
      onEnd: () => { if (speechGenerationRef.current === generation) { speechControllerRef.current = null; setSpeakingMessage(null); } },
      onError: (message) => { if (speechGenerationRef.current === generation) { speechControllerRef.current = null; setSpeakingMessage(null); setVoiceError(message); } },
    });
    if (!controller.supported) { setVoiceError('Voice playback is not supported in this browser.'); return; }
    speechControllerRef.current = controller;
    setSpeakingMessage(messageId);
  };
  const readAloud = (text, messageId, responseLanguage) => {
    if (speakingMessage === messageId) { stopSpeaking(); return; }
    playSpeech(text, messageId, responseLanguage || voiceLanguage);
  };
  const autoReadResponse = (text, requestId, wasVoice, responseLanguage) => {
    if (claimAutoReadResponse({ requestId, conversationId, voiceOriginated: wasVoice,
      enabled: autoReadRepliesRef.current, muted: speechMutedRef.current,
      response: text, seenRequestIds: autoReadRequestIdsRef.current })) {
      playSpeech(text, `auto-${requestId}`, responseLanguage);
    }
  };
  const appendResult = async (result, userText = null, responseLanguage = 'en-IN') => {
    setConversationId(result.conversation_id || conversationId);
    setMessages((current) => [...current, ...(userText ? [{ role: 'user', content: userText }] : []), {
      role: 'assistant', content: result.assistant_message || 'I could not produce a response.',
      order: result.order || result.tracking || null, orders: result.orders || [], responseLanguage,
    }]);
    setCatalog(result.catalog || catalog);
    setCart(result.cart || cart);
    setPending(result.pending_confirmation || null);
    setPendingCancellation(result.pending_cancellation || null);
    await syncCommerce(result);
  };
  const submit = async (text = draft) => {
    const message = text.trim();
    if (!message || busyRef.current || pending || pendingCancellation) return;
    const previousLanguage = [...messages].reverse().find((item) => item.role === 'assistant')?.responseLanguage || 'en-IN';
    const responseLanguage = detectGenieResponseLanguage(message, voiceLanguage, previousLanguage);
    let requestGeneration = null;
    let requestId = null;
    const wasVoiceDraft = voiceDraftRef.current;
    voiceDraftRef.current = false;
    busyRef.current = true; setBusy(true); setError(''); setDraft('');
    try {
      setActivity([]);
      const resumable = streamRequestRef.current;
      const cameFromVoice = wasVoiceDraft || Boolean(resumable?.cameFromVoice && resumable.message === message && resumable.conversationId === conversationId);
      requestId = resumable && resumable.message === message && resumable.conversationId === conversationId
        ? resumable.requestId : crypto.randomUUID();
      streamRequestRef.current = { requestId, message, conversationId, cameFromVoice };
      requestGeneration = conversationEventGateRef.current.begin(requestId);
      const result = await streamConversation({
        conversationId, message, token, requestId, personalizationEnabled: isPersonalizationEnabled(userId),
        responseLanguage,
        onEvent: (type, event) => {
          if (!conversationEventGateRef.current.accepts(requestGeneration, requestId)) return;
          if (type === 'request_started') setActivity([{ id: 'request', label: 'Request started', status: 'active', startedAt: performance.now() }]);
          else if (type === 'model_processing') setActivity((items) => [...items, { id: event.event_id, label: 'Genie is processing your request', status: 'active', startedAt: performance.now() }]);
          else if (type === 'model_completed' || type === 'model_failed') setActivity((items) => items.map((item) => item.id === event.event_id ? { ...item, ...event, status: type === 'model_completed' ? 'success' : 'failed' } : item));
          else if (type === 'tool_started') setActivity((items) => [...items, { ...event, id: event.event_id, status: 'active', startedAt: performance.now() }]);
          else if (type === 'tool_completed' || type === 'tool_failed') setActivity((items) => items.map((item) => item.id === event.event_id ? { ...item, ...event, status: type === 'tool_completed' ? 'success' : 'failed' } : item));
          else if (type === 'pending_approval') setActivity((items) => [...items, { id: `approval-${items.length}`, label: 'Waiting for your approval', status: 'pending', startedAt: performance.now() }]);
          else if (type === 'error' || type === 'structured_error') setActivity((items) => [...items, { id: `error-${items.length}`, label: event.message || 'Request failed safely', status: 'failed' }]);
          else if (type === 'final_response') setActivity((items) => completeActiveActivities(items, event, performance.now()));
        },
      });
      if (!conversationEventGateRef.current.accepts(requestGeneration, requestId)) return;
      await appendResult(result, message, responseLanguage);
      if (!conversationEventGateRef.current.accepts(requestGeneration, requestId)) return;
      if (streamRequestRef.current?.requestId === requestId) streamRequestRef.current = null;
      if (result.error_code) setError(genieErrorMessage({ code: result.error_code }, responseLanguage));
      else autoReadResponse(result.assistant_message, requestId, cameFromVoice, responseLanguage);
    } catch (caught) {
      if (requestGeneration != null && !conversationEventGateRef.current.accepts(requestGeneration, requestId)) return;
      const body = caught.response;
      if (body?.preview) setPending({ preview: body.preview, confirmation_id: body.preview.confirmation_id });
      if (body?.pending_cancellation) setPendingCancellation(body.pending_cancellation);
      setError(genieErrorMessage(caught, responseLanguage));
      setDraft(message);
    } finally {
      const requestStillOwnsUi = requestGeneration == null
        || conversationEventGateRef.current.complete(requestGeneration, requestId);
      if (requestStillOwnsUi) {
        busyRef.current = false; setBusy(false);
      }
    }
  };
  const reset = async () => {
    const nextState = createNewChatUiState({ busy: busyRef.current, pending, pendingCancellation });
    if (!nextState) return;
    if (recognitionRef.current) {
      const recognition = recognitionRef.current;
      recognitionGenerationRef.current += 1;
      recognitionRef.current = null;
      try { recognition.abort?.(); } catch { /* recording is already invalidated */ }
    }
    setRecording(false);
    stopSpeaking();
    busyRef.current = true; setBusy(true); setError('');
    try {
      if (conversationId) await aiApi.reset(conversationId, token);
      conversationEventGateRef.current.reset();
      streamRequestRef.current = null;
      autoReadRequestIdsRef.current.clear();
      voiceDraftRef.current = nextState.voiceDraft;
      resetScrollPendingRef.current = true;
      setConversationId(nextState.conversationId);
      setMessages(nextState.messages);
      setCatalog(nextState.catalog);
      setCatalogDetails(nextState.catalogDetails);
      setPending(nextState.pending);
      setPendingCancellation(nextState.pendingCancellation);
      setDraft(nextState.draft);
      setError(nextState.error);
      setActivity(nextState.activity);
      setVoiceError(nextState.voiceError);
    }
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
      <header className="mb-5 flex items-center justify-between gap-3"><div><p className="mb-1 text-xs font-bold uppercase tracking-[1.4px] text-[var(--orange)]">Your food companion</p><h1 className="text-3xl font-extrabold text-[var(--green)]">Genie AI</h1></div><Button type="button" variant="secondary" size="sm" disabled={busy || Boolean(pending || pendingCancellation)} onClick={reset}><RotateCcw size={15} />New chat</Button></header>
      <Card className="overflow-hidden">
      <div ref={scrollContainerRef} className="flex min-h-[58vh] max-h-[70vh] flex-col overflow-y-auto p-4 sm:p-6" aria-live="polite" aria-label="Conversation messages">
          {!messages.length && <div className="m-auto max-w-lg py-8 text-center"><span className="mx-auto grid size-14 place-items-center rounded-2xl bg-[var(--green-soft)] text-[var(--green)]"><Sparkles size={25} /></span><h2 className="mt-4 text-xl font-extrabold text-[var(--green)]">What sounds good?</h2><p className="mt-2 text-sm text-[var(--ink-muted)]">Chat in English or Hinglish. Genie checks your saved food restrictions and current menu.</p><div className="mt-5 flex flex-wrap justify-center gap-2">{starters.map((item) => <button key={item} type="button" disabled={busy} onClick={() => submit(item)} className="rounded-full border border-[var(--line)] bg-white px-3 py-2 text-left text-xs font-semibold text-[var(--green)] hover:border-[var(--orange)] disabled:opacity-50">{item}</button>)}</div></div>}
          <div className="space-y-4">{messages.map((message, index) => <Message key={`${index}-${message.role}`} message={message} messageId={`${index}-${message.role}`} speaking={speakingMessage === `${index}-${message.role}`} speechSupported={voiceOutputSupported} speechMuted={speechMuted} onReadAloud={readAloud} />)}</div>
          {activity.length > 0 && <LiveActivity items={activity} busy={busy} />}
          {pending && <PreviewApproval pending={pending} busy={busy} onApprove={() => decideApproval('approve')} onReject={() => decideApproval('reject')} />}
          {pendingCancellation && <Card className="mt-4 border-[#efc0a9] bg-[#fff8f2] p-4"><h3 className="font-bold text-[var(--green)]">Confirm cancellation</h3><p className="mt-2 text-sm">Order <span className="font-mono">{pendingCancellation.order_id}</span>{pendingCancellation.order?.restaurant?.name ? ` · ${pendingCancellation.order.restaurant.name}` : ''}</p><p className="mt-1 text-xs text-[var(--ink-muted)]">This will use the authenticated cancellation workflow.</p><div className="mt-3 flex gap-2"><Button type="button" variant="accent" disabled={busy} onClick={() => decideCancellation('approve')}><Check size={15} />Confirm cancellation</Button><Button type="button" variant="secondary" disabled={busy} onClick={() => decideCancellation('reject')}><X size={15} />Keep order</Button></div></Card>}
          <div ref={bottomRef} />
        </div>
        {error && <div className="mx-4 mb-3 rounded-xl border border-[#e9b9a8] bg-[#fff4ef] p-3 text-sm text-[#88422d]" role="alert">{error}</div>}
        <form className="border-t border-[var(--line)] bg-white/60 p-3 sm:p-4" onSubmit={(event) => { event.preventDefault(); submit(); }}><label htmlFor="genie-message" className="sr-only">Message Genie</label><div className="flex items-end gap-2"><textarea id="genie-message" rows="1" maxLength="4000" value={draft} disabled={busy || Boolean(pending || pendingCancellation)} onChange={(event) => { voiceDraftRef.current = false; setDraft(event.target.value); }} onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); } }} placeholder="Ask in English or Hinglish…" className="max-h-36 min-h-12 flex-1 resize-y rounded-2xl border border-[var(--line)] bg-[var(--paper)] px-4 py-3 text-sm text-[var(--green)] placeholder:text-[var(--ink-muted)]"/><Button type="submit" aria-label="Send message" disabled={busy || !draft.trim() || Boolean(pending || pendingCancellation)} className="size-12 shrink-0 rounded-2xl p-0"><Send size={18}/></Button></div><div className="mt-2 flex flex-wrap items-center gap-2"><label htmlFor="voice-language" className="sr-only">Speech language</label><select id="voice-language" value={voiceLanguage} onChange={(event) => { if (recognitionRef.current) { recognitionGenerationRef.current += 1; const oldRecognition = recognitionRef.current; recognitionRef.current = null; oldRecognition.abort?.(); setRecording(false); } setVoiceLanguage(event.target.value); }} className="min-h-9 rounded-full border border-[var(--line)] bg-white px-3 text-xs text-[var(--green)]"><option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option></select><Button type="button" variant="secondary" size="sm" disabled={!voiceInputSupported || busy || Boolean(pending || pendingCancellation)} aria-label={recording ? 'Stop recording' : 'Start voice input'} title={!voiceInputSupported ? 'Voice input is not supported in this browser' : undefined} onClick={recording ? stopRecording : startRecording}>{recording ? <><MicOff size={14}/>Stop recording</> : <><Mic size={14}/>Speak</>}</Button><Button type="button" variant="secondary" size="sm" aria-pressed={autoReadReplies} onClick={() => { const next = !autoReadRepliesRef.current; autoReadRepliesRef.current = next; setAutoReadReplies(next); }}>{autoReadReplies ? 'Auto read: on' : 'Auto read: off'}</Button><Button type="button" variant="secondary" size="sm" aria-pressed={speechMuted} onClick={() => { const next = !speechMutedRef.current; if (next) stopSpeaking(); speechMutedRef.current = next; setSpeechMuted(next); }}>{speechMuted ? <><Volume2 size={14}/>Unmute speech</> : <><VolumeX size={14}/>Mute speech</>}</Button>{recording && <span className="text-xs text-[var(--orange)]" role="status">Listening… Your speech will stay in the draft until you send it.</span>}</div>{!voiceInputSupported && <p className="mt-2 text-xs text-[var(--ink-muted)]">Voice input is unavailable in this browser. Type your message as usual.</p>}{!voiceOutputSupported && <p className="mt-1 text-xs text-[var(--ink-muted)]">Voice playback is unavailable in this browser; Genie responses remain readable.</p>}{voiceError && <p className="mt-2 text-xs text-[#873e2c]" role="alert">{voiceError}</p>}<p className="mt-2 px-1 text-[10px] text-[var(--ink-muted)]">Enter to send · Shift+Enter for a new line. Speech recognition fills this editable draft; it never sends automatically.</p></form>
      </Card>
    </section>
    <aside className="space-y-4"><Card className="p-4"><h2 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><Bot size={17}/>Current cart</h2>{cartQuery.isPending ? <p className="mt-2 text-sm text-[var(--ink-muted)]" role="status">Loading your current cart…</p> : cartQuery.isError ? <div className="mt-2 text-sm text-[#873e2c]" role="alert"><p>{cartQuery.error.message}</p><button type="button" className="mt-2 font-bold underline" onClick={() => cartQuery.refetch()}>Retry cart</button></div> : cartQuery.data?.cart?.items?.length ? <><p className="mt-2 text-xs text-[var(--ink-muted)]">{cartQuery.data.cart.restaurant?.name || 'Restaurant'}</p><div className="mt-3 space-y-2">{cartQuery.data.cart.items.map((item) => <div key={item.dish_id} className="flex justify-between gap-2 text-xs"><span>{item.quantity} × {item.name} <small className="text-[var(--ink-muted)]">({item.dish_id})</small></span><strong>{formatRupees(item.line_total ?? item.unit_price * item.quantity)}</strong></div>)}</div><div className="mt-3 flex justify-between border-t border-[var(--line)] pt-3 text-sm font-bold"><span>Total</span><span>{formatRupees(cartQuery.data.cart.total)}</span></div>{cartQuery.data.cart.eta_minutes != null && <p className="mt-2 flex items-center gap-1 text-xs text-[var(--ink-muted)]"><Clock3 size={13}/>ETA {cartQuery.data.cart.eta_minutes} min</p>}</> : <p className="mt-2 text-sm text-[var(--ink-muted)]">Your authenticated cart is empty.</p>}</Card>
      <Card className="p-4"><h2 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><ShieldCheck size={17}/>Order safety</h2><p className="mt-2 text-xs leading-5 text-[var(--ink-muted)]">Genie can prepare a preview. Placement and cancellation always wait for your explicit confirmation. Orders above ₹2,000 need a separate approval.</p></Card>
      {catalogDetails.length > 0 && <Card className="p-4"><h2 className="font-extrabold text-[var(--green)]">Catalog Genie checked</h2><div className="mt-3 space-y-3">{catalogDetails.map(({ restaurant, items }) => <div key={restaurant.id} className="rounded-xl bg-white p-3"><div className="flex justify-between gap-2"><strong className="text-sm">{restaurant.name}</strong><span className="text-[10px] text-[var(--ink-muted)]">{restaurant.id}</span></div><p className="mt-1 text-[10px] text-[var(--ink-muted)]">{restaurant.cuisine?.join(', ') || 'Restaurant'} · {restaurant.is_open ? 'Open' : 'Closed'}</p>{items.map((item) => <div key={item.id} className="mt-2 flex justify-between gap-2 border-t border-[var(--line)] pt-2 text-xs"><span>{item.name}<small className="block text-[10px] text-[var(--ink-muted)]">{item.id} · {item.veg_type}{item.jain_friendly ? ' · Jain-friendly' : ''}</small></span><span className="text-right"><strong>{formatRupees(item.price)}</strong><small className="block text-[10px] text-[var(--ink-muted)]">ETA {item.etaMinutes ?? '—'} min</small></span></div>)}</div>)}</div></Card>}
    </aside>
  </div>;
}

export function LiveActivity({ items, busy }) {
  if (!items.length) return null;
  return <section className="mt-4 rounded-xl border border-[var(--line)] bg-white/80 p-3" aria-label="Genie live activity" aria-live="polite">
    <h2 className="mb-2 text-xs font-bold uppercase tracking-wide text-[var(--ink-muted)]">Live activity</h2>
    <ol className="space-y-2">{items.map((item) => <ActivityRow key={item.id} item={item} busy={busy} />)}</ol>
  </section>;
}

export function completeActiveActivities(items, event, endedAt = performance.now()) {
  const succeeded = event?.result?.status !== 'error';
  return items.map((item) => item.status !== 'active' ? item : {
    ...item,
    status: succeeded ? 'success' : 'failed',
    duration_ms: item.startedAt == null ? item.duration_ms : Math.max(0, Math.round(endedAt - item.startedAt)),
  });
}

function ActivityRow({ item, busy }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!item.startedAt || item.status === 'success' || item.status === 'failed') return undefined;
    const update = () => setElapsed(Math.max(0, Math.round(performance.now() - item.startedAt)));
    update();
    const timer = setInterval(update, 100);
    return () => clearInterval(timer);
  }, [item.startedAt, item.status]);
  const duration = item.duration_ms ?? elapsed;
  const icon = item.status === 'failed' ? <X size={14} className="text-[#a3432d]" /> : item.status === 'success' ? <Check size={14} className="text-[var(--green)]" /> : item.status === 'pending' ? <ShieldCheck size={14} /> : <LoaderCircle size={14} className="animate-spin" />;
  return <li className="flex min-w-0 items-center gap-2 text-xs text-[var(--green)]">{icon}<span className="min-w-0 flex-1 truncate">{item.label}</span>{item.status === 'failed' ? <span className="text-[#a3432d]">Failed</span> : item.status === 'pending' ? <span>Waiting</span> : <span className="tabular-nums text-[var(--ink-muted)]">{(duration / 1000).toFixed(1)}s</span>}</li>;
}

export function Message({ message, messageId, speaking = false, speechSupported = true, speechMuted = false, onReadAloud }) {
  const user = message.role === 'user';
  return <div className={`flex gap-2.5 ${user ? 'justify-end' : 'justify-start'}`}><div className={`max-w-[88%] overflow-x-auto rounded-2xl px-4 py-3 text-sm leading-6 ${user ? 'bg-[var(--green)] text-white' : 'bg-[var(--green-soft)] text-[var(--green)]'}`}><div className="mb-1 text-[10px] font-bold uppercase tracking-wide">{user ? 'You' : 'Genie'}</div><SafeMarkdown text={message.content}/>{message.order && <OrderSuccess order={message.order}/>} {message.orders?.length > 0 && <OrderHistoryList orders={message.orders} language={message.responseLanguage}/>} {!user && <Button type="button" variant="ghost" size="sm" disabled={!speechSupported || speechMuted} title={!speechSupported ? 'Voice playback is not supported in this browser' : speechMuted ? 'Unmute speech to read this response' : undefined} aria-label={speaking ? 'Stop reading response' : 'Read response aloud'} onClick={() => onReadAloud?.(message.content, messageId, message.responseLanguage)} className="mt-2 min-h-8 px-2 text-xs">{speaking ? <><VolumeX size={14}/>Stop reading</> : <><Volume2 size={14}/>Read aloud</>}</Button>}</div></div>;
}

export function SafeMarkdown({ text }) {
  return <div className="genie-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{String(text || '')}</ReactMarkdown></div>;
}
export function OrderSuccess({ order }) {
  return <Card className="mt-3 border-[#c7ddc3] bg-white p-3"><p className="font-bold text-[var(--green)]">{order.status === 'PLACED' ? 'Order placed · simulated' : 'Order update · simulated'}</p><dl className="mt-2 grid gap-1 text-xs"><div><dt className="inline text-[var(--ink-muted)]">Order ID: </dt><dd className="inline break-all font-mono">{order.order_id}</dd></div><div><dt className="inline text-[var(--ink-muted)]">Total: </dt><dd className="inline font-bold">{formatRupees(order.total)}</dd></div><div><dt className="inline text-[var(--ink-muted)]">Status: </dt><dd className="inline">{order.status}</dd></div></dl><Link to={`/orders/${encodeURIComponent(order.order_id)}`} className="mt-3 inline-flex rounded-full bg-[var(--green)] px-3 py-2 text-xs font-bold text-white">Track order</Link></Card>;
}

export function OrderHistoryList({ orders, language = 'en-IN' }) {
  const hindi = language === 'hi-IN';
  const hinglish = language === 'hinglish';
  return <section className="mt-3 space-y-2" aria-label={hindi ? 'ऑर्डर इतिहास' : 'Order history'}>
    {orders.map((order) => {
      const placedAt = order.placed_at && Number.isFinite(Date.parse(order.placed_at))
        ? new Intl.DateTimeFormat(hindi ? 'hi-IN' : 'en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }).format(new Date(order.placed_at))
        : null;
      return <article key={order.order_id} className="rounded-xl border border-[var(--line)] bg-white p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2"><strong className="text-[var(--green)]">{order.restaurant?.name || 'Restaurant'}</strong><span className="font-bold">{order.status}</span></div>
        <p className="mt-1 text-[var(--ink-muted)]">{order.items?.map((item) => `${item.quantity} × ${item.name}`).join(', ')}</p>
        <p className="mt-1">{hindi ? 'कुल' : hinglish ? 'Total' : 'Total'}: <strong>{formatRupees(order.total)}</strong></p>
        {placedAt && <p className="mt-1 text-[var(--ink-muted)]">{hindi ? 'ऑर्डर समय' : hinglish ? 'Order time' : 'Placed'}: {placedAt}</p>}
        <Link to={`/orders/${encodeURIComponent(order.order_id)}`} className="mt-2 inline-flex font-bold text-[var(--green)] underline">{hindi ? 'ट्रैक करें' : 'Track order'}</Link>
      </article>;
    })}
  </section>;
}
function PreviewApproval({ pending, busy, onApprove, onReject }) {
  const preview = pending.preview || {};
  const items = preview.items || [];
  const highValueStage = pending.approval_stage === 'high_value';
  return <Card className="mt-4 border-[#e9b789] bg-[#fffaf3] p-4" aria-label="Authoritative order preview"><h3 className="flex items-center gap-2 font-extrabold text-[var(--green)]"><ShieldCheck size={17}/> {highValueStage ? 'Second approval required' : 'Order preview'}</h3>{items.length > 0 && <div className="mt-3 space-y-2">{items.map((item) => <div key={item.dish_id} className="flex justify-between gap-2 text-sm"><span>{item.quantity} × {item.name} <small className="text-[var(--ink-muted)]">({item.dish_id})</small></span><strong>{formatRupees(item.line_total)}</strong></div>)}</div>}<div className="mt-3 grid gap-1 border-t border-[#ecd8bd] pt-3 text-xs text-[var(--ink-muted)]"><p>Restaurant: <strong className="text-[var(--green)]">{preview.restaurant?.name || preview.restaurant_name || 'As shown by server'}</strong></p><p>Delivery: {preview.address?.line || 'Current saved address'}{preview.address?.city ? `, ${preview.address.city}` : ''}</p><p>Total: <strong className="text-sm text-[var(--green)]">{formatRupees(preview.total)}</strong></p>{preview.eta_minutes != null && <p>ETA: {preview.eta_minutes} minutes</p>}{preview.expires_at && <p>Preview expires: {new Date(preview.expires_at).toLocaleTimeString()}</p>}</div><p className="mt-3 text-xs">{highValueStage ? 'This order is above ₹2,000. Approve this separate high-value challenge to place it.' : preview.high_value ? 'A separate high-value approval will follow.' : 'Review the server preview and explicitly approve or reject it.'}</p><div className="mt-3 flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={onApprove}><Check size={15}/>{highValueStage ? 'Approve high-value order' : 'Approve order'}</Button><Button type="button" variant="secondary" disabled={busy} onClick={onReject}><X size={15}/>Reject</Button></div></Card>;
}
