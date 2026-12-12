import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { PostRaceDebrief } from '../components/debrief/PostRaceDebrief';
import { buildMockFrame } from '../mock/mockData';
import { useTelemetryStore } from '../store/telemetryStore';
import type { RaceSummary } from '../types/telemetry';
import { PitWallView } from '../views/pitwall/PitWallView';
import { Stage } from './Stage';
import '../styles/theme.css';

export const viewports = [[1280, 720], [390, 844]];

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

async function until(test: () => unknown, message: string) {
  const deadline = performance.now() + 8_000;
  while (!test()) {
    check(performance.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

// A fresh document also exercises entry URLs, the lazy screen boundaries,
// the actual menus and the connection-independent setup catalog.
async function openFromMenu(view: string) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
  frame.src = '/?mock=' + (view === 'qualifying' ? 'quali' : '1') + '&view=' + view;
  document.body.append(frame);
  const doc = () => frame.contentDocument!;
  const menu = () => doc().getElementById('pitwall-menu');
  const button = (label: string) => [...doc().querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  async function open(label: string) {
    await until(menu, view + ' menu did not mount');
    menu()!.click();
    await until(() => button(label), label + ' missing from ' + view);
    button(label)!.click();
  }
  try {
    await open('Archive');
    await until(() => doc().querySelector('dialog[open] #race-archive-title'), 'Archive missing');
    button('Return Live')!.click();
    await until(() => doc().activeElement === menu() && !!menu(), 'Archive did not return focus to menu');
    await open('Setup Manager');
    await until(() => doc().querySelector('table[aria-label="Setup values"]'), 'Catalog failed to load');
    const root = doc().querySelector('main')!;
    check(root.scrollWidth <= root.clientWidth, 'Catalog overflows');
    check(root.querySelectorAll('tbody tr').length === 16, 'Incomplete setup');
    const selects = root.querySelectorAll('select');
    check(selects[0].options.length === 24, 'Missing tracks');
    const compare = selects[selects.length - 1];
    compare.selectedIndex = 1;
    compare.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => root.querySelectorAll('tbody td').length === 32, 'Comparison did not render both setups');
    button('Wet')!.click();
    await until(() => root.querySelectorAll('tbody td').length === 16, 'Wet conditions retained dry reference');
    root.scrollTop = root.scrollHeight;
    check(root.querySelector('tbody tr:last-child')!.getBoundingClientRect().bottom <= innerHeight, 'Last setting unreachable');
    button('← Back')!.click();
    await until(() => doc().activeElement === menu() && !!menu(), 'Setup did not return focus to menu');
  } finally {
    frame.remove();
  }
}

function liveAndDebrief() {
  const opener = document.createElement('button');
  const container = document.createElement('div');
  document.body.append(opener, container);
  const root = createRoot(container);
  const store = useTelemetryStore.getState();
  const controls = {
    view: 'pitwall' as const, onNavigate() {}, onOpenRooms() {}, onOpenArchive() {},
    onOpenSetup() {}, onGoHome() {}, onReconnect() {},
  };
  try {
    store.resetRoom();
    const { pitwallState } = buildMockFrame(5);
    store.setPitwallState({ ...pitwallState, lapInputAgeMs: 33_000 });
    flushSync(() => root.render(<Stage>
      <PitWallView controls={controls} request={async () => { throw new Error('offline'); }} />
    </Stage>));
    check(container.textContent?.includes('Live advice on hold'), 'Stale input did not suspend advice');
    flushSync(() => store.setPitwallState({ ...pitwallState, lapInputAgeMs: 0 }));
    check(!container.textContent?.includes('Live advice on hold'), 'Live data did not restore the dashboard');
    const result: RaceSummary = {
      id: 'exit', savedAtLocal: '2026-06-23', sessionUID: 1, track: { trackId: 5, trackName: 'Monaco' },
      session: { ...pitwallState.session!, sessionType: 'Race', totalLaps: 35 },
      player: { driverIndex: 0, name: 'Driver', teamId: 1, finalPosition: 1, resultStatus: 2,
        completedLaps: 11, bestLapMs: 86000, lastLapMs: 88500, pitStops: 0 },
      drivers: [], highlights: { notifications: { penalty: 0, warning: 0, info: 0 } },
      schemaVersion: 1, detail: { finalizeTrigger: 'SEND' },
    };
    opener.focus();
    flushSync(() => root.render(<PostRaceDebrief result={result} onClose={() => root.render(null)} />));
    const dialog = container.querySelector('dialog[open]');
    check(dialog && dialog.contains(document.activeElement), 'Result focus escaped');
    check(dialog.textContent?.includes('P1 at exit') && !dialog.textContent.includes('Winner'), 'Exit presented as a win');
    const panel = dialog.querySelector('section')!;
    const close = dialog.querySelector('button')!;
    close.focus();
    close.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    check(document.activeElement === panel, 'Last control failed to wrap');
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    check(document.activeElement === close, 'First control failed to wrap');
    flushSync(() => dialog.dispatchEvent(new Event('cancel', { cancelable: true })));
    check(!container.querySelector('dialog[open]') && document.activeElement === opener, 'Escape did not restore focus');
  } finally {
    root.unmount();
    store.resetRoom();
    opener.remove();
    container.remove();
  }
}

export async function run() {
  for (const view of ['pitwall', 'qualifying', 'broadcast']) await openFromMenu(view);
  liveAndDebrief();
  return 'Pitwall menu, setup comparison, input recovery and debrief focus passed at ' + innerWidth;
}
