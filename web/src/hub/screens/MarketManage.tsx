// MarketManage — the Market screen. It talks entirely to the hosted platform
// (cmd/platform): browse real listings by the shared track+format context, buy
// them (payload unlocks, 3D1), review what you bought, and — when logged in —
// sell/manage your own listings (3C). No demo data: empty conditions render
// explicit empty states.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ModalDialog } from '../../ui/ModalDialog';
import { formatSetupValue, SETUP_FIELDS } from '../data/setupFields';
import { usePurchases, type Ownership } from '../data/usePurchases';
import type { HubTheme } from '../theme';
import { msToTimeShort } from '../format';
import {
  PlatformMarket, ListingError, isStintPayload,
  type PlatformSellableRace, type PlatformListingCard, type PlatformListingDetail,
  type PlatformReview, type PlatformReviewPerf, type ListingKind,
} from '../data/platform';
import type { PlatformAccount } from '../data/session';
import { HUB_TRACKS, HUB_FORMATS, trackName } from '../data/tracks';
import type { TrackContext } from '../data/tracks';
import { SelectChip } from '../components/SelectChip';
import { refreshPrivateRows } from '../data/privateRows';
import { loadOwnerListingDetail, type OwnerListingDetail } from '../data/ownerListingDetail';

const MONO = "'JetBrains Mono',monospace";
const MIN_STRATEGY_LAPS = 5; // mirrors the backend's minStrategyLaps gate
type Payload = PlatformListingDetail['payload'];

interface Props {
  t: HubTheme;
  configured: boolean;
  account: PlatformAccount | null;
  market: PlatformMarket;
  trackCtx: TrackContext;
  onSetTrackCtx: (c: TrackContext) => void;
  onEconomyChange?: () => void; // called after a purchase so the wallet card refreshes
  // A global-search setup selection is consumed once and opens the same public
  // buyer modal as a card click. It deliberately does not require login.
  searchBuyer?: PlatformListingCard | null;
  onSearchBuyerOpened?: () => void;
  viewOnly?: boolean;
}

export function MarketManage(p: Props) {
  const { t, configured, account, market, viewOnly = false } = p;
  const { searchBuyer, onSearchBuyerOpened } = p;
  const [listings, setListings] = useState<PlatformListingCard[] | null>(null);
  const [detail, setDetail] = useState<OwnerListingDetail | null>(null);
  const [buyer, setBuyer] = useState<PlatformListingCard | null>(null); // browsed listing being viewed
  const purchases = usePurchases(market, configured && !viewOnly ? account?.id ?? null : null);
  const [note, setNote] = useState<string>('');
  const [sellOpen, setSellOpen] = useState(false);
  const privateRowsGeneration = useRef(0);
  const ownerDetailGeneration = useRef(0);

  useEffect(() => {
    if (!searchBuyer) return;
    setBuyer(searchBuyer);
    onSearchBuyerOpened?.();
  }, [searchBuyer, onSearchBuyerOpened]);

  const refresh = useCallback(() => {
    if (!account) return;
    const generation = ++privateRowsGeneration.current;
    ownerDetailGeneration.current += 1;
    setDetail(null);
    void refreshPrivateRows(() => market.listMyListings(), setListings, setNote, msgOf, () => generation === privateRowsGeneration.current);
  }, [account, market]);

  useEffect(() => {
    if (!configured || !account) { privateRowsGeneration.current += 1; setListings(null); return; }
    refresh();
    return () => { privateRowsGeneration.current += 1; ownerDetailGeneration.current += 1; };
  }, [configured, account, refresh]);

  if (!configured) {
    return (
      <Bar t={t}>
        <span style={{ fontFamily: MONO, fontSize: 11.5, letterSpacing: '.04em', color: t.t2 }}>
          마켓플레이스는 Pitwall Cloud 플랫폼에 연결됐을 때 표시됩니다.
        </span>
      </Bar>
    );
  }

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 18, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-.01em', color: t.t1 }}>Marketplace</div>
          <div style={{ fontSize: 12.5, color: t.t2, marginTop: 4 }}>
            유저 제작 셋업·전략 · 불변 스냅샷 · <span style={{ color: t.ok, fontWeight: 600 }}>구매 후 공개</span>
          </div>
        </div>
        {account && !viewOnly ? (
          <button onClick={() => setSellOpen(true)} style={{ background: t.acc, color: t.onAcc, border: 0, borderRadius: 8, padding: '10px 16px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>＋ 내 기록 판매</button>
        ) : viewOnly ? (
          <span style={{ fontFamily: MONO, fontSize: 10.5, letterSpacing: '.04em', color: t.t3 }}>VIEW AS · 리스팅 읽기 전용</span>
        ) : (
          <span style={{ fontFamily: MONO, fontSize: 10.5, letterSpacing: '.04em', color: t.t3 }}>PROFILE에서 로그인하면 판매·구매 가능</span>
        )}
      </div>

      {account && (
        <div style={{ background: t.panel, border: `1px solid ${t.line}`, borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
            <span style={{ fontFamily: MONO, fontSize: 11, letterSpacing: '.14em', color: t.t2, fontWeight: 600 }}>
              내 리스팅 · {account.persona}
            </span>
            <button onClick={refresh} style={ghostBtn(t)}>새로고침</button>
          </div>
          {note && <div style={{ fontSize: 11.5, color: t.t3, marginBottom: 8 }}>{note}</div>}
          {listings == null ? (
            <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3 }}>불러오는 중…</div>
          ) : listings.length === 0 ? (
            <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3 }}>아직 등록한 리스팅이 없습니다. ‘＋ 내 기록 판매’로 시작하세요.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {listings.map((c) => (
                <MyListingRow key={c.id} t={t} c={c}
                  onOpen={() => {
                    const generation = ++ownerDetailGeneration.current;
                    void loadOwnerListingDetail(
                      () => market.getListing(c.id),
                      () => market.getSimilar(c.id),
                      () => generation === ownerDetailGeneration.current,
                      () => setDetail(null),
                    ).then((value) => { if (value) setDetail(value); }).catch((e: unknown) => {
                      if (generation === ownerDetailGeneration.current) setNote(msgOf(e));
                    });
                  }}
                  onDelist={viewOnly ? undefined : () => doDelist(market, c.id, setNote, refresh)} />
              ))}
            </div>
          )}
        </div>
      )}

      {account && !viewOnly && (
        <section aria-label="구매 내역" style={{ background: t.panel, border: `1px solid ${t.line}`, borderRadius: 12, padding: 16, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
            <h2 style={{ margin: 0, fontSize: 14, color: t.t1 }}>구매 내역{purchases.cards ? ' · ' + purchases.cards.length : ''}</h2>
            <button type="button" onClick={purchases.reload} style={ghostBtn(t)}>구매 내역 새로고침</button>
          </div>
          {purchases.error ? <div role="alert" style={{ fontSize: 13, color: t.t2 }}>{purchases.error}</div>
            : !purchases.cards ? <div role="status" style={{ fontSize: 13, color: t.t2 }}>보유 상품 확인 중…</div>
            : !purchases.cards.length ? <div style={{ fontSize: 13, color: t.t2 }}>구매한 셋업과 전략은 판매가 끝나도 여기에서 다시 열 수 있습니다.</div>
            : (
              <div style={{ display: 'grid', gap: 6, maxHeight: 255, overflow: 'auto', padding: 3 }}>
                {purchases.cards.map((card) => (
                  <button key={card.id} type="button" aria-haspopup="dialog" onClick={() => setBuyer(card)} className="hubCard"
                    style={{ display: 'flex', textAlign: 'left', alignItems: 'center', gap: 12, padding: '10px 12px', background: t.inset, border: `1px solid ${t.line}`, borderRadius: 8, cursor: 'pointer' }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: 'block', color: t.t1, fontSize: 14, fontWeight: 700, overflowWrap: 'anywhere' }}>{card.title}</span>
                      <span style={{ color: t.t2, fontSize: 12 }}>{card.kind === 'setup' ? '셋업' : '전략'} · {trackName(card.trackId)} · {card.gameFormat}{card.status !== 'active' && ' · 판매 종료'}</span>
                    </span>
                    <span style={{ color: t.accInk, fontWeight: 700, fontSize: 13 }}>다시 열기</span>
                  </button>
                ))}
              </div>
            )}
        </section>
      )}

      <BuyerBrowse ownership={purchases.ownership} t={t} market={market} trackCtx={p.trackCtx} onSetTrackCtx={p.onSetTrackCtx}
        onOpen={setBuyer} onError={setNote} />

      {sellOpen && !viewOnly && (
        <SellModal t={t} market={market}
          onClose={() => setSellOpen(false)}
          onCreated={() => { setSellOpen(false); refresh(); }} />
      )}

      {detail && <OwnerDetailModal t={t} data={detail} onClose={() => { ownerDetailGeneration.current += 1; setDetail(null); }} />}

      {buyer && (
        <BuyerDetailModal key={buyer.id} t={t} market={market} card={buyer} canBuy={!!account && !viewOnly} readOnly={viewOnly} canReview={!viewOnly}
          ownership={purchases.ownership(buyer.id)}
          onRetry={purchases.reload}
          onPurchased={() => { purchases.add(buyer); p.onEconomyChange?.(); }}
          onClose={() => setBuyer(null)} />
      )}
    </>
  );
}

const ownershipLabel: Record<Ownership, string> = {
  checking: '보유 여부 확인 중…',
  unavailable: '보유 여부 확인 필요',
  owned: '보유 중 · 열기',
  locked: '구매 후 공개',
};

function BuyerBrowse({ t, market, trackCtx, onSetTrackCtx, onOpen, onError, ownership }: {
  ownership: (id: string) => Ownership;
  t: HubTheme; market: PlatformMarket; trackCtx: TrackContext;
  onSetTrackCtx: (c: TrackContext) => void;
  onOpen: (c: PlatformListingCard) => void; onError: (s: string) => void;
}) {
  const [kind, setKind] = useState<ListingKind>('setup');
  const [cards, setCards] = useState<PlatformListingCard[] | null>(null);

  // Auto-browse whenever the kind or the shared track/format context changes.
  useEffect(() => {
    let alive = true;
    setCards(null);
    market.browse(kind, trackCtx.trackId, trackCtx.format)
      .then((rows) => { if (alive) setCards(rows); })
      .catch((e: unknown) => { if (alive) { setCards([]); onError(msgOf(e)); } });
    return () => { alive = false; };
  }, [market, kind, trackCtx, onError]);

  return (
    <div style={{ background: t.panel, border: `1px solid ${t.line}`, borderRadius: 12, padding: 16, marginBottom: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <KindTab t={t} on={kind === 'setup'} disabled={false} label="셋업" onClick={() => setKind('setup')} />
          <KindTab t={t} on={kind === 'strategy'} disabled={false} label="전략" onClick={() => setKind('strategy')} />
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <SelectChip t={t} label="TRACK" value={String(trackCtx.trackId)} onChange={(v) => onSetTrackCtx({ ...trackCtx, trackId: Number(v) })}
            options={HUB_TRACKS.map((tr) => ({ value: String(tr.id), label: tr.name }))} />
          <SelectChip t={t} label="FORMAT" value={trackCtx.format} onChange={(f) => onSetTrackCtx({ ...trackCtx, format: f })}
            options={HUB_FORMATS.map((f) => ({ value: f, label: f }))} />
        </div>
      </div>
      {cards == null ? (
        <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3, padding: '8px 0' }}>불러오는 중…</div>
      ) : cards.length === 0 ? (
        <div style={{ fontSize: 12.5, color: t.t3, padding: '20px 0', textAlign: 'center', lineHeight: 1.6 }}>
          {trackName(trackCtx.trackId)} · {trackCtx.format} · {kind === 'setup' ? '셋업' : '전략'}으로 등록된 리스팅이 없습니다.
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(min(240px, 100%),1fr))', gap: 10 }}>
          {cards.map((c) => (
            <button type="button" aria-haspopup="dialog" key={c.id} onClick={() => onOpen(c)} className="hubCard"
              style={{ display: 'flex', minWidth: 0, textAlign: 'left', flexDirection: 'column', gap: 8, padding: '12px 13px', background: t.inset, border: `1px solid ${t.line}`, borderRadius: 10, cursor: 'pointer' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={kindChip(t)}>{c.kind === 'setup' ? '셋업' : '전략'}</span>
                <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 700, color: t.t1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.title}</span>
              </span>
              <span style={{ fontFamily: MONO, fontSize: 10, color: t.t3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {c.sellerPersona}
                {c.reviewCount > 0 && <span style={{ color: t.accInk }}> · ★ {c.rating.toFixed(1)} ({c.reviewCount})</span>}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 }}>
                <span style={{ fontFamily: MONO, fontSize: 11.5, color: ownership(c.id) === 'owned' ? t.accInk : t.t2 }}>{ownershipLabel[ownership(c.id)]}</span>
                <span style={{ fontFamily: MONO, fontSize: 13, fontWeight: 700, color: t.accInk }}>⬢ {c.priceCredits}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function BuyerDetailModal({ t, market, card, canBuy, readOnly, canReview, ownership, onRetry, onPurchased, onClose }: {
  t: HubTheme; market: PlatformMarket; card: PlatformListingCard; canBuy: boolean;
  readOnly: boolean; canReview: boolean;
  ownership: Ownership; onRetry: () => void; onPurchased: () => void; onClose: () => void;
}) {
  const [payload, setPayload] = useState<Payload | undefined>();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const owned = ownership === 'owned' || payload !== undefined;
  const locked = !owned && ownership === 'locked';

  const buy = () => {
    if (busy || !canBuy || !locked) return;
    setBusy(true); setErr('');
    market.purchase(card.id)
      .then((r) => { setPayload(r.payload); onPurchased(); })
      .catch((e: unknown) => setErr(msgOf(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Overlay label={card.title} onClose={onClose}>
      <div style={modalCard(t)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: t.t1 }}>{card.title}</div>
          <button onClick={onClose} style={ghostBtn(t)}>닫기</button>
        </div>
        <div style={{ fontFamily: MONO, fontSize: 10, color: t.t3, marginTop: 4, marginBottom: 12 }}>
          {card.kind === 'setup' ? '셋업' : '전략'} · {card.sellerPersona} · {trackName(card.trackId)} · {card.gameFormat} · ⬢ {card.priceCredits}
          {card.reviewCount > 0 && <span style={{ color: t.accInk }}> · ★ {card.rating.toFixed(1)} ({card.reviewCount})</span>}
        </div>

        <Label t={t}>{owned ? '구매한 상품' : ownershipLabel[ownership]}</Label>
        {owned ? (
          payload !== undefined ? <PayloadView t={t} payload={payload} /> : <PurchasedValues t={t} market={market} id={card.id} />
        ) : ownership === 'unavailable' ? (
          <button type="button" onClick={onRetry} style={ghostBtn(t)}>구매 내역 다시 확인</button>
        ) : locked && (
          <div style={{ height: 40, borderRadius: 7, border: `1px dashed ${t.line2}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: MONO, fontSize: 10, letterSpacing: '.08em', color: t.t3, marginBottom: 12 }}>
            ••• LOCKED
          </div>
        )}

        {locked && (canBuy ? (
          <button onClick={buy} disabled={busy}
            style={{ ...primaryBtn(t), width: '100%', opacity: busy ? 0.5 : 1, cursor: busy ? 'not-allowed' : 'pointer', marginBottom: 4 }}>
            {busy ? '구매 중…' : `⬢ ${card.priceCredits} 구매 · 언락`}
          </button>
        ) : readOnly ? (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3, textAlign: 'center', padding: '8px 0', marginBottom: 4 }}>View As에서는 구매할 수 없습니다.</div>
        ) : (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3, textAlign: 'center', padding: '8px 0', marginBottom: 4 }}>PROFILE에서 로그인하면 구매할 수 있습니다.</div>
        ))}
        {err && <div style={{ fontSize: 11.5, color: '#e0392b', margin: '6px 0' }}>{err}</div>}

        {card.status === 'active' && (
          <ListingReviews market={market} t={t} listingId={card.id} canReview={owned && canReview} />
        )}
      </div>
    </Overlay>
  );
}

function PurchasedValues({ t, market, id }: { t: HubTheme; market: PlatformMarket; id: string }) {
  const [payload, setPayload] = useState<Payload>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setPayload(undefined);
    // Opening, then immediately leaving a card (including a StrictMode mount)
    // should not start or finish a private read after cleanup.
    queueMicrotask(() => {
      if (signal.aborted) return;
      void market.purchasedSnapshot(id, AbortSignal.any([signal, AbortSignal.timeout(10000)])).then((data) => {
        if (!signal.aborted) setPayload(data);
      }).catch((e: unknown) => {
        if (!signal.aborted) setError(msgOf(e));
      });
    });
    return () => controller.abort();
  }, [id, market, attempt]);

  if (error) return (
    <div role="alert" style={{ color: t.t2, fontSize: 13 }}>
      {error} <button type="button" style={ghostBtn(t)} onClick={() => setAttempt((n) => n + 1)}>다시 시도</button>
    </div>
  );
  if (payload === undefined) return <div role="status" style={{ color: t.t2, fontSize: 13 }}>구매 당시 값을 불러오는 중…</div>;
  return <PayloadView t={t} payload={payload} />;
}

// Reviews belong to the active public listing. Purchased snapshots remain
// available independently, including after the seller has delisted them.
function ListingReviews({ t, market, listingId, canReview }: {
  t: HubTheme; market: PlatformMarket; listingId: string; canReview: boolean;
}) {
  const [reviews, setReviews] = useState<PlatformReview[] | null | undefined>(null);
  const [revision, refresh] = useState(0);
  const reload = () => refresh(n => n + 1);
  useEffect(() => {
    let current = true;
    market.listReviews(listingId)
      .then(rows => { if (current) setReviews(rows); })
      .catch(() => { if (current) setReviews(undefined); });
    return () => { current = false; };
  }, [market, listingId, revision]);

  return (
    <>
      <div style={{ marginTop: 14 }}>
        <Label t={t}>리뷰</Label>
        {reviews === undefined ? (
          <button type="button" onClick={reload} style={ghostBtn(t)}>리뷰 다시 불러오기</button>
        ) : reviews === null ? (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3 }}>불러오는 중…</div>
        ) : reviews.length === 0 ? (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3 }}>아직 리뷰가 없습니다.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {reviews.map((r, i) => (
              <div key={i} style={{ padding: '8px 10px', background: t.inset, border: `1px solid ${t.line}`, borderRadius: 7 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 600, color: t.t1 }}>{r.author}</span>
                  <span style={{ fontFamily: MONO, fontSize: 11, color: t.accInk }}>{'★'.repeat(r.stars)}</span>
                </div>
                {r.body && <div style={{ fontSize: 11.5, color: t.t2, marginTop: 4 }}>{r.body}</div>}
              </div>
            ))}
          </div>
        )}
      </div>

      {canReview && (
        <ReviewForm t={t} market={market} listingId={listingId} onDone={reload} />
      )}
    </>
  );
}

function ReviewForm({ t, market, listingId, onDone }: { t: HubTheme; market: PlatformMarket; listingId: string; onDone: () => void }) {
  const [stars, setStars] = useState(5);
  const [perf, setPerf] = useState<PlatformReviewPerf>({ downforce: 70, topSpeed: 70, cornering: 70, tyre: 70, response: 70 });
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const submit = () => {
    setBusy(true); setMsg('');
    market.createReview(listingId, { stars, perf, body: body.trim() })
      .then(() => { setMsg('리뷰가 등록되었습니다.'); setBody(''); onDone(); })
      .catch((e: unknown) => setMsg(msgOf(e)))
      .finally(() => setBusy(false));
  };

  const axes: Array<[keyof PlatformReviewPerf, string]> = [
    ['downforce', '다운포스'], ['topSpeed', '최고속'], ['cornering', '코너링'], ['tyre', '타이어'], ['response', '반응'],
  ];
  return (
    <div style={{ marginTop: 14, borderTop: `1px solid ${t.line}`, paddingTop: 12 }}>
      <Label t={t}>리뷰 작성 (구매 인증)</Label>
      <fieldset aria-label="별점" disabled={busy} style={{ display: 'flex', gap: 4, marginBottom: 10, border: 0, padding: 0 }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <label key={n} className="hubStar">
            <input type="radio" name="review-rating" aria-label={n + '점'} checked={stars === n} onChange={() => setStars(n)} />
            <span aria-hidden="true">{n <= stars ? '★' : '☆'}</span>
          </label>
        ))}
      </fieldset>
      {axes.map(([k, label]) => (
        <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
          <span style={{ fontFamily: MONO, fontSize: 12, color: t.t2, width: 52 }}>{label}</span>
          <input type="range" aria-label={label} disabled={busy} min={0} max={100} value={perf[k]} onChange={(e) => setPerf((s) => ({ ...s, [k]: Number(e.target.value) }))} style={{ flex: 1, minWidth: 0, minHeight: 28, accentColor: t.accInk }} />
          <span style={{ fontFamily: MONO, fontSize: 10, color: t.t2, width: 26, textAlign: 'right' }}>{perf[k]}</span>
        </div>
      ))}
      <textarea aria-label="후기 (선택)" disabled={busy} value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} placeholder="간단한 후기 (선택)"
        style={{ ...inputStyle(t), minHeight: 52, resize: 'vertical', marginTop: 6 }} />
      {msg && <div role="status" style={{ fontSize: 11.5, color: t.t2, marginBottom: 6 }}>{msg}</div>}
      <button onClick={submit} disabled={busy} style={{ ...primaryBtn(t), width: '100%', opacity: busy ? 0.5 : 1 }}>{busy ? '등록 중…' : '리뷰 등록'}</button>
    </div>
  );
}

function PayloadView({ t, payload }: { t: HubTheme; payload: Payload }) {
  if (payload && isStintPayload(payload)) {
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 12 }}>
        {payload.map((st, i) => (
          <div key={i} style={{ flex: st.laps, minWidth: 84, minHeight: 36, background: t.inset, border: `1px solid ${t.line}`, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontFamily: MONO, fontSize: 10, fontWeight: 700, color: t.t1 }}>{st.compound}·{st.laps}</span>
          </div>
        ))}
      </div>
    );
  }
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(121px, 1fr))', gap: 1, background: t.line, border: `1px solid ${t.line}`, borderRadius: 7, overflow: 'hidden', marginBottom: 12 }}>
      {Object.entries(payload ?? {}).map(([key, value]) => {
        const field = SETUP_FIELDS.find((f) => f.key === key);
        return (
          <div key={key} style={{ background: t.inset, padding: '8px 4px', textAlign: 'center' }}>
            <div style={{ fontFamily: MONO, fontSize: 11, color: t.t2, overflowWrap: 'anywhere' }}>{field?.label ?? key}</div>
            <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 700, color: t.t1, marginTop: 2 }}>
              {formatSetupValue(value, field?.unit)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// --- owner side (3C) ---

function MyListingRow({ t, c, onOpen, onDelist }: { t: HubTheme; c: PlatformListingCard; onOpen: () => void; onDelist?: () => void }) {
  const active = c.status === 'active';
  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10, padding: '9px 11px', background: t.inset, border: `1px solid ${t.line}`, borderRadius: 8 }}>
      <span style={kindChip(t)}>{c.kind === 'setup' ? '셋업' : '전략'}</span>
      <div style={{ flex: '1 1 130px', minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: t.t1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.title}</div>
        <div style={{ fontFamily: MONO, fontSize: 9.5, color: t.t3, marginTop: 2 }}>{c.gameFormat} · TRK {c.trackId}</div>
      </div>
      <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 700, color: t.accInk }}>⬢ {c.priceCredits}</span>
      <span style={{ fontFamily: MONO, fontSize: 9, letterSpacing: '.05em', color: active ? t.ok : t.t3 }}>{active ? 'ACTIVE' : 'DELISTED'}</span>
      <button type="button" aria-haspopup="dialog" aria-label={c.title + ' 상세'} onClick={onOpen} style={ghostBtn(t)}>상세</button>
      {active && onDelist && <button onClick={onDelist} style={dangerBtn(t)}>내리기</button>}
    </div>
  );
}

function SellModal({ t, market, onClose, onCreated }: {
  t: HubTheme; market: PlatformMarket; onClose: () => void; onCreated: () => void;
}) {
  const [races, setRaces] = useState<PlatformSellableRace[] | null>(null);
  const [sel, setSel] = useState<string>('');
  const [kind, setKind] = useState<ListingKind>('setup');
  const [title, setTitle] = useState('');
  const [price, setPrice] = useState('100');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { market.listMyRaces().then(setRaces).catch((e: unknown) => setErr(msgOf(e))); }, [market]);

  const selRace = races?.find((r) => r.sourceRaceId === sel) ?? null;
  const canSetup = !!selRace?.hasSetup;
  const canStrategy = (selRace?.lapCount ?? 0) >= MIN_STRATEGY_LAPS;
  const kindOk = kind === 'setup' ? canSetup : canStrategy;
  const priceNum = Number(price);
  const priceOk = Number.isInteger(priceNum) && priceNum >= 1 && priceNum <= 1_000_000;
  const canSubmit = !!selRace && kindOk && title.trim() !== '' && priceOk && !busy;

  const submit = () => {
    if (!selRace) return;
    setBusy(true); setErr('');
    market.createListing({ kind, sourceRaceId: selRace.sourceRaceId, title: title.trim(), priceCredits: priceNum })
      .then(() => onCreated())
      .catch((e: unknown) => { setErr(msgOf(e)); setBusy(false); });
  };

  return (
    <Overlay label="내 기록 판매" onClose={onClose}>
      <div style={modalCard(t)}>
        <div style={{ fontSize: 15, fontWeight: 800, color: t.t1, marginBottom: 4 }}>내 기록 판매</div>
        <div style={{ fontSize: 11.5, color: t.t3, marginBottom: 14 }}>본인 plausible 레이스의 셋업/전략을 불변 스냅샷으로 등록합니다.</div>

        <Label t={t}>레이스 선택</Label>
        {races == null ? (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3, padding: '8px 0' }}>불러오는 중…</div>
        ) : races.length === 0 ? (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3, padding: '8px 0' }}>판매 가능한 레이스가 없습니다 (plausible 기록 필요).</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 180, overflow: 'auto', marginBottom: 12 }}>
            {races.map((r) => {
              const on = r.sourceRaceId === sel;
              return (
                <button key={r.sourceRaceId} onClick={() => setSel(r.sourceRaceId)}
                  style={{ textAlign: 'left', background: on ? t.accSoft : t.inset, border: `1px solid ${on ? t.accBorder : t.line}`, borderRadius: 8, padding: '9px 11px', cursor: 'pointer' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: t.t1 }}>{r.trackName || `TRK ${r.trackId}`}</span>
                    <span style={{ fontFamily: MONO, fontSize: 11, color: t.t2 }}>{r.bestLapMs ? msToTimeShort(r.bestLapMs) : '—'}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, marginTop: 5 }}>
                    <EligChip t={t} on={r.hasSetup} label="셋업" />
                    <EligChip t={t} on={r.lapCount >= MIN_STRATEGY_LAPS} label={`전략 (${r.lapCount}L)`} />
                    <span style={{ fontFamily: MONO, fontSize: 9, color: t.t3 }}>{r.gameFormat}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        <Label t={t}>종류</Label>
        <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
          <KindTab t={t} on={kind === 'setup'} disabled={!canSetup} label="셋업" onClick={() => setKind('setup')} />
          <KindTab t={t} on={kind === 'strategy'} disabled={!canStrategy} label="전략" onClick={() => setKind('strategy')} />
        </div>

        <Label t={t}>제목</Label>
        <input aria-label="제목" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="예: Bahrain 퀄리 셋업" style={inputStyle(t)} />

        <Label t={t}>가격 (크레딧)</Label>
        <input aria-label="가격 (크레딧)" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" style={inputStyle(t)} />

        {err && <div style={{ fontSize: 11.5, color: '#e0392b', marginTop: 10 }}>{err}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button onClick={onClose} style={ghostBtn(t)}>취소</button>
          <button onClick={submit} disabled={!canSubmit}
            style={{ ...primaryBtn(t), opacity: canSubmit ? 1 : 0.5, cursor: canSubmit ? 'pointer' : 'not-allowed' }}>
            {busy ? '등록 중…' : '판매 등록'}
          </button>
        </div>
      </div>
    </Overlay>
  );
}

function OwnerDetailModal({ t, data, onClose }: { t: HubTheme; data: { card: PlatformListingDetail; similar: PlatformListingCard[] }; onClose: () => void }) {
  const { card, similar } = data;
  return (
    <Overlay label={card.title} onClose={onClose}>
      <div style={modalCard(t)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: t.t1 }}>{card.title}</div>
          <button onClick={onClose} style={ghostBtn(t)}>닫기</button>
        </div>
        <div style={{ fontFamily: MONO, fontSize: 10, color: t.t3, marginTop: 4, marginBottom: 12 }}>
          {card.kind === 'setup' ? '셋업' : '전략'} · {card.gameFormat} · TRK {card.trackId} · ⬢ {card.priceCredits} · {card.status}
        </div>
        <Label t={t}>{card.owned ? '공개된 값 (소유자)' : '잠김'}</Label>
        {card.owned && card.payload ? <PayloadView t={t} payload={card.payload} /> : (
          <div style={{ height: 40, borderRadius: 7, border: `1px dashed ${t.line2}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: MONO, fontSize: 10, letterSpacing: '.08em', color: t.t3, marginBottom: 12 }}>
            ••• LOCKED
          </div>
        )}
        <Label t={t}>유사 리스팅</Label>
        {similar.length === 0 ? (
          <div style={{ fontFamily: MONO, fontSize: 11, color: t.t3 }}>유사 항목 없음</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {similar.map((s) => (
              <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', background: t.inset, border: `1px solid ${t.line}`, borderRadius: 7 }}>
                <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: t.t1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.title}</span>
                <span style={{ fontFamily: MONO, fontSize: 10, color: t.t2 }}>{s.sellerPersona}</span>
                <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 700, color: t.accInk }}>⬢ {s.priceCredits}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </Overlay>
  );
}

// --- shared helpers ---

function doDelist(market: PlatformMarket, id: string, setNote: (s: string) => void, refresh: () => void) {
  market.delist(id).then(refresh).catch((e: unknown) => setNote(msgOf(e)));
}

function msgOf(e: unknown): string {
  return e instanceof ListingError ? e.message : '오류가 발생했습니다';
}

function Bar({ t, children }: { t: HubTheme; children: React.ReactNode }) {
  return <div style={{ background: t.panel, border: `1px solid ${t.line}`, borderRadius: 12, padding: '12px 16px', marginBottom: 16 }}>{children}</div>;
}

function Overlay({ children, onClose, label }: { children: React.ReactNode; onClose: () => void; label: string }) {
  return (
    <ModalDialog className="marketDialog" label={label} onDismiss={onClose}>
      {children}
    </ModalDialog>
  );
}

function Label({ t, children }: { t: HubTheme; children: React.ReactNode }) {
  return <div style={{ fontFamily: MONO, fontSize: 9.5, letterSpacing: '.1em', color: t.t3, marginBottom: 6, marginTop: 2 }}>{children}</div>;
}

function EligChip({ t, on, label }: { t: HubTheme; on: boolean; label: string }) {
  return <span style={{ fontFamily: MONO, fontSize: 8.5, letterSpacing: '.04em', color: on ? t.ok : t.t3, border: `1px solid ${on ? t.ok : t.line2}`, borderRadius: 4, padding: '1px 5px', opacity: on ? 1 : 0.6 }}>{on ? '✓ ' : ''}{label}</span>;
}

function KindTab({ t, on, disabled, label, onClick }: { t: HubTheme; on: boolean; disabled: boolean; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} disabled={disabled}
      style={{ fontFamily: MONO, fontSize: 11, fontWeight: 600, padding: '7px 14px', border: 0, borderRadius: 6, cursor: disabled ? 'not-allowed' : 'pointer', background: on ? t.acc : t.inset, color: on ? t.onAcc : t.t2, opacity: disabled ? 0.4 : 1 }}>
      {label}
    </button>
  );
}

function kindChip(t: HubTheme): React.CSSProperties {
  return { fontFamily: MONO, fontSize: 9, letterSpacing: '.05em', color: t.accInk, background: t.accSoft, border: `1px solid ${t.accBorder}`, borderRadius: 4, padding: '2px 6px' };
}
function modalCard(t: HubTheme): React.CSSProperties {
  return { background: t.panel, border: `1px solid ${t.line}`, borderRadius: 14, padding: 'clamp(14px, 4vw, 22px)', width: 'min(480px,92vw)', maxHeight: '88dvh', overflow: 'auto', overflowWrap: 'anywhere' };
}
function inputStyle(t: HubTheme): React.CSSProperties {
  return { width: '100%', boxSizing: 'border-box', background: t.inset, border: `1px solid ${t.line}`, borderRadius: 8, padding: '9px 11px', fontSize: 13, color: t.t1, marginBottom: 4, fontFamily: 'inherit' };
}
function ghostBtn(t: HubTheme): React.CSSProperties {
  return { fontFamily: MONO, fontSize: 10.5, fontWeight: 600, padding: '6px 11px', border: `1px solid ${t.line}`, borderRadius: 7, background: t.panel, color: t.t2, cursor: 'pointer' };
}
function dangerBtn(t: HubTheme): React.CSSProperties {
  return { fontFamily: MONO, fontSize: 10.5, fontWeight: 600, padding: '6px 11px', border: `1px solid ${t.line2}`, borderRadius: 7, background: t.inset, color: '#e0392b', cursor: 'pointer' };
}
function primaryBtn(t: HubTheme): React.CSSProperties {
  return { fontFamily: MONO, fontSize: 12, fontWeight: 700, padding: '9px 16px', border: 0, borderRadius: 8, background: t.acc, color: t.onAcc, cursor: 'pointer' };
}
