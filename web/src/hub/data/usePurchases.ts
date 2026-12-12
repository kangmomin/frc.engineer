import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformListingCard, PlatformMarket } from './platform';

export type Ownership = 'checking' | 'unavailable' | 'owned' | 'locked';

// Hub remounts the private subtree on session changes. Only cards live here.
// Each time the modal opens, the server rechecks settlement before revealing data.
export function usePurchases(market: PlatformMarket, accountId: string | null) {
  const [cards, setCards] = useState<PlatformListingCard[] | null>(null);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const reload = useCallback(() => {
    pending.current?.abort();
    const current = ++generation.current;
    setCards(null);
    setError('');
    if (!accountId) return;
    const controller = new AbortController();
    pending.current = controller;
    void market.listMyPurchases(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])).then((rows) => {
      if (generation.current === current) setCards(rows);
    }).catch(() => {
      if (generation.current === current) setError('구매 내역을 불러오지 못했습니다.');
    });
  }, [market, accountId]);
  useEffect(() => {
    reload();
    return () => { pending.current?.abort(); generation.current += 1; };
  }, [reload]);

  const owned = useMemo(() => new Set(cards?.map((card) => card.id)), [cards]);
  const ownership = (id: string): Ownership => {
    if (!accountId) return 'locked';
    if (error) return 'unavailable';
    if (!cards) return 'checking';
    return owned.has(id) ? 'owned' : 'locked';
  };
  const add = (card: PlatformListingCard) => {
    generation.current += 1;
    setError('');
    setCards((rows) => [card, ...(rows ?? []).filter((row) => row.id !== card.id)]);
  };
  return { cards, error, reload, ownership, add };
}
