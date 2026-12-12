import { createRoot } from 'react-dom/client';
import { HubApp } from '../HubApp';
import { PARENT_TOKEN_KEY, clearViewAsSession } from '../data/session';
import { SETUP_FIELDS } from '../data/setupFields';
import '../../styles/theme.css';

export const viewports = [[1280, 800], [390, 844]];

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 25));
function check(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
async function until(test: () => boolean, message: string) {
  const end = performance.now() + 5000;
  while (!test()) { check(performance.now() < end, message); await pause(); }
}

export async function run() {
  check(import.meta.env.VITE_PLATFORM_URL, 'Set VITE_PLATFORM_URL for the Hub browser suite');
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const original = window.fetch;
  const oldToken = localStorage.getItem(PARENT_TOKEN_KEY);
  const requests: URL[] = [];
  const calls = (path: string) => requests.filter((r) => r.pathname === path);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const account = { id: 'buyer', persona: 'Buyer', steamId64: '7', permissions: ['pithub.race', 'pithub.market', 'pithub.wallet'] };
  const card = { id: 'paid', title: 'Monaco setup', kind: 'setup', sellerPersona: 'Seller', trackId: 5, gameFormat: 'F1 26', priceCredits: 200, status: 'active', reviewCount: 0 };
  const payload = Object.fromEntries(SETUP_FIELDS.map(({ key }) => [key, 17]));
  const setup = { id: 's1', name: 'Monaco dry', memo: 'dry', rating: 4, params: payload, lastTrackName: 'Monaco', lastGameFormat: 'F1 26', usageCount: 1, races: [] };
  let settle!: () => void;
  const pending = new Promise<void>((resolve) => { settle = resolve; });
  let failLedger = true, failWallet = false, owned = false;
  const text = (label: string) => host.textContent?.includes(label) === true;
  const find = (label: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes(label));
  const button = async (label: string) => {
    await until(() => !!find(label), 'missing ' + label);
    return find(label)!;
  };
  const navigate = async (label: string) => {
    host.querySelector<HTMLButtonElement>('[aria-label="메뉴 열기"]')?.click();
    const selector = '.hubNavButton[aria-label="' + label + '"]';
    await until(() => !!host.querySelector(selector), 'missing nav ' + label);
    host.querySelector<HTMLButtonElement>(selector)!.click();
    await until(() => !host.querySelector('.hubMenuDialog'), 'menu stayed open');
  };
  const noOverflow = () => {
    const main = host.querySelector('main');
    check(main && main.scrollWidth <= main.clientWidth + 1, 'page overflow at ' + innerWidth);
  };
  try {
    clearViewAsSession();
    localStorage.setItem(PARENT_TOKEN_KEY, 'browser-test');
    window.fetch = async (input, init) => {
      const url = new URL(String(input), location.href);
      requests.push(url);
      switch (url.pathname) {
        case '/me': return json(account);
        case '/wallet': await pending; return json({ initialized: true, balance: owned ? 800 : 1000 }, failWallet ? 503 : 200);
        case '/ledger': return json([{ kind: 'grant', amount: 1000, ref: 'bonus', createdAt: '2026-01-01' }], failLedger ? 503 : 200);
        case '/update-logs': return json({ items: [], hasUnseen: false, latestRevision: '' });
        case '/api/hub/overview': return new Response('<html>', { headers: { 'Content-Type': 'text/html' } });
        case '/me/races': await pause(); return json([{ trackId: 5, gameFormat: 'F1 26' }]);
        case '/leaderboards/records': return json({ board: 'pb', rows: [], total: 0, viewer: { rank: 3 }, viewerGapToTop10Ms: null });
        case '/market/setups': return json(card.status === 'active' ? [card] : []);
        case '/me/purchases': return json(owned ? [card] : []);
        case '/listings/paid/purchase': owned = true; return json({ payload });
        case '/me/purchases/paid': return json({ payload });
        case '/me/setups': return json([setup]);
        case '/me/setups/s1':
          if (init?.method === 'POST') Object.assign(setup, JSON.parse(String(init.body)));
          return json(setup);
        default: return json([]);
      }
    };
    root.render(<HubApp onLaunchLive={() => {}} />);
    await until(() => calls('/wallet').length === 1, 'wallet missing');
    for (const path of ['/leaderboards/records', '/me/races', '/api/hub/overview', '/ledger']) {
      check(!calls(path).length, 'eager Guide request ' + path);
    }
    await navigate('OVERVIEW');
    await until(() => text('로컬 저장 서비스에 연결되지') && text('P3'), 'unknown local service or PB');
    check(!calls('/ledger').length, 'ledger read before first grant');
    settle();
    const retry = await button('거래 내역 다시 시도');
    check(host.querySelector('main')?.textContent?.includes('1,000'), 'ledger failure hid wallet');
    failLedger = false;
    retry.click();
    await until(() => text('가입 보너스'), 'ledger retry failed');
    check(calls('/wallet').length === 1, 'ledger retry repeated wallet initialization');
    await navigate('RANKINGS');
    await pause();
    const ranks = calls('/leaderboards/records');
    check(ranks.length === 1 && ranks[0].searchParams.get('track') === '5' && ranks[0].searchParams.get('limit') === '50', 'redundant ranking');
    await navigate('MARKET');
    const opener = await button(card.title);
    opener.focus();
    opener.click();
    const buy = await button('구매 · 언락');
    const modal = host.querySelector<HTMLDialogElement>('dialog[aria-label="Monaco setup"]');
    check(modal?.open && modal.contains(document.activeElement), 'buyer modal has no focus');
    failWallet = true;
    buy.click();
    await until(() => text('Front Wing') && !!find('잔액 다시 시도'), 'purchase not revealed');
    check(!host.querySelector('.hubTopBar')?.textContent?.includes('1,000'), 'obsolete balance after purchase');
    modal.dispatchEvent(new Event('cancel', { cancelable: true }));
    await until(() => document.activeElement === opener, 'buyer focus was not restored');
    failWallet = false;
    (await button('잔액 다시 시도')).click();
    await until(() => text('800'), 'wallet did not recover');

    for (const status of ['active', 'delisted']) {
      const reviewsBefore = calls('/listings/paid/reviews').length;
      card.status = status;
      await navigate('GUIDE');
      await until(() => !!host.querySelector('#guide-title'), 'cannot leave market');
      await navigate('MARKET');
      (await button(status === 'active' ? '보유 중' : '판매 종료')).click();
      await until(() => text('Front Wing'), 'purchase did not survive ' + status);
      check(!find('구매 · 언락'), 'asked to pay again');
      check(calls('/listings/paid/reviews').length === reviewsBefore + Number(status === 'active'),
        'public reviews requested outside an active listing');
      (await button('닫기')).click();
    }
    check(calls('/listings/paid/purchase').length === 1, 'reopening made an extra payment request');

    await navigate('MY SETUPS');
    (await button(setup.name)).click();
    (await button('평가 편집')).click();
    await until(() => !!host.querySelector('[aria-label="셋업 이름"]'), 'editor inaccessible');
    noOverflow();
    host.querySelector<HTMLInputElement>('input[name="setup-rating"][value="2"]')!.click();
    await pause();
    (await button('저장')).click();
    await until(() => setup.rating === 2 && !!find('평가 편집'), 'setup save failed');
    if (innerWidth === 390) {
      (await button('셋업 목록')).click();
      await until(() => document.activeElement === find(setup.name), 'list focus not restored');
    }
    noOverflow();
    return 'Hub wallet, market, PB, setups passed at ' + innerWidth;
  } finally {
    settle();
    root.unmount();
    host.remove();
    window.fetch = original;
    if (oldToken === null) localStorage.removeItem(PARENT_TOKEN_KEY);
    else localStorage.setItem(PARENT_TOKEN_KEY, oldToken);
  }
}
