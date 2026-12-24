import { useEffect } from 'react';

export function usePageTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} · Twiggy Genie` : 'Twiggy Genie · Good food, good feeling';
  }, [title]);
}
