import { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

const slides = [
  { src: '/images/home-carousel/thali.webp', alt: 'Indian thali with dal, rice, roti and fresh salad', label: 'Indian thali' },
  { src: '/images/home-carousel/biryani.webp', alt: 'Bowl of fragrant biryani with herbs and raita', label: 'Biryani' },
  { src: '/images/home-carousel/masala-dosa.webp', alt: 'Golden masala dosa with sambar and coconut chutney', label: 'Masala dosa' },
  { src: '/images/home-carousel/paneer.webp', alt: 'Paneer butter masala with naan', label: 'Paneer meal' },
  { src: '/images/home-carousel/dessert.webp', alt: 'Gulab jamun and rasmalai with pistachio', label: 'Indian dessert' },
];

export function canAutoAdvance({ reducedMotion, manuallyPaused, hovered, keyboardFocused, documentVisible }) {
  return !reducedMotion && !manuallyPaused && !hovered && !keyboardFocused && documentVisible;
}

export default function HomeHeroCarousel() {
  const [activeIndex, setActiveIndex] = useState(0);
  const [loadedSlides, setLoadedSlides] = useState([0]);
  const [manuallyPaused, setManuallyPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [documentVisible, setDocumentVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const loadedRef = useRef(new Set([0]));
  const pendingRef = useRef(new Map());

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(query.matches);
    update();
    if (query.addEventListener) query.addEventListener('change', update);
    else query.addListener?.(update);
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', update);
      else query.removeListener?.(update);
    };
  }, []);

  useEffect(() => {
    const update = () => setDocumentVisible(document.visibilityState !== 'hidden');
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);

  const preloadSlide = useCallback((index) => {
    if (loadedRef.current.has(index)) return Promise.resolve();
    if (pendingRef.current.has(index)) return pendingRef.current.get(index);
    const promise = new Promise((resolve, reject) => {
      const image = new window.Image();
      image.decoding = 'async';
      image.onload = () => {
        loadedRef.current.add(index);
        setLoadedSlides((current) => current.includes(index) ? current : [...current, index]);
        pendingRef.current.delete(index);
        resolve();
      };
      image.onerror = () => { pendingRef.current.delete(index); reject(new Error('Food image could not be loaded.')); };
      image.src = slides[index].src;
    });
    pendingRef.current.set(index, promise);
    return promise;
  }, []);

  useEffect(() => {
    const next = (activeIndex + 1) % slides.length;
    preloadSlide(next).catch(() => {});
  }, [activeIndex, preloadSlide]);

  useEffect(() => {
    if (!canAutoAdvance({ reducedMotion, manuallyPaused, hovered, keyboardFocused, documentVisible })) return undefined;
    const timer = window.setTimeout(async () => {
      const next = (activeIndex + 1) % slides.length;
      try { await preloadSlide(next); setActiveIndex(next); } catch { /* Keep the current local image if an asset fails. */ }
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [activeIndex, documentVisible, hovered, keyboardFocused, manuallyPaused, preloadSlide, reducedMotion]);

  const showSlide = async (index) => {
    try { await preloadSlide(index); setActiveIndex(index); } catch { /* The current slide remains available. */ }
  };
  const onBlur = (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocused(false);
  };

  return <div
    className="home-hero-carousel group relative min-h-[220px] overflow-hidden bg-[#e8e0ce] sm:min-h-[300px] lg:min-h-full"
    role="region"
    aria-label="Food photography carousel"
    onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => setHovered(false)}
    onFocusCapture={() => setKeyboardFocused(true)}
    onBlurCapture={onBlur}
  >
    {slides.map((slide, index) => loadedSlides.includes(index) && <img
      key={slide.src}
      src={slide.src}
      alt={slide.alt}
      aria-hidden={index !== activeIndex}
      fetchPriority={index === 0 ? 'high' : 'auto'}
      decoding="async"
      className={`home-hero-photo ${index === activeIndex ? 'is-active' : ''}`}
    />)}
    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#183b2a]/35 via-transparent to-transparent lg:bg-gradient-to-r lg:from-[#183b2a]/10 lg:via-transparent lg:to-transparent" />
    <div className="absolute inset-x-3 bottom-3 flex items-end justify-between gap-3 sm:inset-x-5 sm:bottom-5">
      <div className="flex min-w-0 items-center gap-1.5 rounded-full bg-[#183b2a]/75 p-1.5 backdrop-blur-sm" role="group" aria-label="Choose food photograph">
        {slides.map((slide, index) => <button
          key={slide.src}
          type="button"
          aria-label={`Show ${slide.label}`}
          aria-current={index === activeIndex ? 'true' : undefined}
          onClick={() => showSlide(index)}
          className={`size-2.5 rounded-full transition-all duration-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:size-3 ${index === activeIndex ? 'scale-110 bg-white' : 'bg-white/55 hover:bg-white/85'}`}
        />)}
      </div>
      <button
        type="button"
        aria-label={manuallyPaused ? 'Resume slideshow' : 'Pause slideshow'}
        onClick={() => {
          if (manuallyPaused) { setManuallyPaused(false); setKeyboardFocused(false); }
          else setManuallyPaused(true);
        }}
        className="grid size-9 shrink-0 place-items-center rounded-full bg-[#183b2a]/75 text-white shadow-sm backdrop-blur-sm transition hover:scale-105 hover:bg-[#183b2a] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:size-10"
      >{manuallyPaused ? <Play size={16} fill="currentColor" /> : <Pause size={16} fill="currentColor" />}</button>
    </div>
    <span className="sr-only" aria-live="off">{slides[activeIndex].label}</span>
  </div>;
}

export { slides as HOME_HERO_SLIDES };
