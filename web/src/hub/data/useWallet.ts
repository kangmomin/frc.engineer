import { useEffect, useState } from 'react';
import type { PlatformLedgerEntry, PlatformMarket, PlatformWallet } from './platform';
import type { HubLedgerEntry } from './types';
import { relativeTime } from '../format';

const LEDGER_LABEL: Record<string, string> = {
  grant: '가입 보너스',
  purchase: '구매',
  sale: '판매 수익',
  fee: '수수료',
  sink_unlock: '분석 unlock',
};

// toHubLedger maps a raw platform ledger row to the Overview's display shape.
// 3D1 settles immediately, so every real entry is 'settled' (no escrow).
function toHubLedger(e: PlatformLedgerEntry): HubLedgerEntry {
  const atMs = Date.parse(e.createdAt);
  return {
    label: LEDGER_LABEL[e.kind] ?? e.kind,
    sub: Number.isNaN(atMs) ? e.ref : relativeTime(atMs, Date.now()),
    amount: e.amount,
    state: 'settled',
  };
}

interface Result<T> {
  key: string;
  value: T | null;
}

// The first wallet GET provisions the signup grant. Wait for it to commit
// before loading the ledger, and never reuse a balance from an older purchase.
export function useWallet(
  client: Pick<PlatformMarket, 'getWallet' | 'getLedger'>,
  accountId: string | null,
  epoch: number,
  showLedger: boolean,
) {
  const [revision, setRevision] = useState(0);
  const [ledgerAttempt, setLedgerAttempt] = useState(0);
  const [balance, setBalance] = useState<Result<PlatformWallet>>();
  const [entries, setEntries] = useState<Result<HubLedgerEntry[]>>();
  const key = JSON.stringify([epoch, accountId, revision]);
  const wallet = balance?.key === key ? balance.value : undefined;
  const ledgerKey = JSON.stringify([key, ledgerAttempt]);
  const ledger = entries?.key === ledgerKey ? entries.value : undefined;
  const readLedger = showLedger && !!wallet?.initialized;

  useEffect(() => {
    if (!accountId) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    void client.getWallet(signal).then((value) => {
      if (!controller.signal.aborted) setBalance({ key, value });
    }).catch(() => {
      if (!controller.signal.aborted) setBalance({ key, value: null });
    });
    return () => controller.abort();
  }, [client, accountId, key]);

  useEffect(() => {
    if (!readLedger) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    void client.getLedger(signal).then((rows) => {
      if (!controller.signal.aborted) setEntries({ key: ledgerKey, value: rows.map(toHubLedger) });
    }).catch(() => {
      if (!controller.signal.aborted) setEntries({ key: ledgerKey, value: null });
    });
    return () => controller.abort();
  }, [client, readLedger, ledgerKey]);

  return {
    wallet,
    status: !accountId ? 'anonymous' as const : wallet === undefined ? 'loading' as const : wallet === null ? 'error' as const : 'ready' as const,
    ledger,
    refresh: () => setRevision((n) => n + 1),
    retryLedger: () => setLedgerAttempt((n) => n + 1),
  };
}

export type WalletView = ReturnType<typeof useWallet>;
