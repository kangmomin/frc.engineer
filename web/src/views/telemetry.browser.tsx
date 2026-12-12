import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { IntercomDock } from '../components/intercom/IntercomDock';
import { INTERCOM_VERSION, type IntercomSignalingAdapter } from '../intercom/core';
import { buildMockFrame, buildQualiMockFrame } from '../mock/mockData';
import { Stage } from '../shell/Stage';
import type { ShellControls } from '../shell/types';
import { useTelemetryStore } from '../store/telemetryStore';
import { BroadcastView } from './broadcast/BroadcastView';
import { PitWallView } from './pitwall/PitWallView';
import { QualifyingView } from './qualifying/QualifyingView';
import '../styles/theme.css';

export const viewports = [[320, 700], [390, 844], [768, 900], [1024, 768], [1280, 720], [1366, 768], [1440, 900], [1920, 1080]];
const controls: ShellControls = {
  view: 'broadcast', onNavigate() {}, onOpenRooms() {}, onOpenArchive() {},
  onOpenSetup() {}, onGoHome() {}, onReconnect() {},
};
const transport: IntercomSignalingAdapter = {
  joined: true, generation: 1, intercomVersion: INTERCOM_VERSION,
  sendIntercom: () => false, subscribeIntercom: () => () => {},
};
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 45));
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(innerWidth + '×' + innerHeight + ' ' + message);
}

export async function run() {
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const root = createRoot(mount);
  const { setPitwallState } = useTelemetryStore.getState();
  const previousWidths = localStorage.getItem('pw_colw');
  localStorage.removeItem('pw_colw');
  const previous = localStorage.getItem('frc_intercom_expanded');
  localStorage.removeItem('frc_intercom_expanded');
  const dimensions = () => {
    const view = mount.querySelector('main')?.parentElement;
    check(view && view.scrollWidth <= view.clientWidth + 1, 'live view scrolls horizontally');
    for (const button of mount.querySelectorAll('header button')) {
      const rect = button.getBoundingClientRect();
      check(rect.right <= innerWidth && rect.left >= 0, 'inaccessible header button');
    }
  };

  try {
    for (const count of [0, 1, 4]) {
      const state = buildMockFrame(0).pitwallState;
      state.gameFormat = 2026;
      const drivers = state.drivers;
      state.drivers = Array.from({ length: 24 }, (_, index) => ({
        ...drivers[index % drivers.length], index, position: index + 1, currentLapNum: 44,
        pitStatus: 0, deltaToCarInFront: index <= count ? 800 : 4000,
      }));
      flushSync(() => {
        setPitwallState(state);
        root.render(<>
          <Stage intercom><BroadcastView controls={controls} /></Stage>
          <IntercomDock transport={transport} />
        </>);
      });
      await document.fonts.ready;
      await settle();
      dimensions();
      let battles = mount.querySelector<HTMLElement>('[aria-label="Live battles"]');
      check(battles && battles.textContent?.includes(count + ' on track'), 'expected ' + count + ' battles, got ' + battles?.textContent?.slice(0, 40));
      const dock = mount.querySelector<HTMLElement>('[aria-label="Pitwall intercom"]');
      const toggle = dock?.querySelector('button');
      check(dock && toggle?.getAttribute('aria-expanded') === 'false', 'intercom must start collapsed');
      if (count === 4) {
        flushSync(() => setPitwallState({ ...state, lapInputAgeMs: 6000 }));
        await settle();
        check(mount.textContent?.includes('Waiting for fresh lap data'), 'stale overtaking prediction');
        check(!mount.querySelector('[aria-label="Strategy and pit window"]'), 'stale pit prediction');
        flushSync(() => setPitwallState({ ...state, lapInputAgeMs: 0 }));
        await settle();
        battles = mount.querySelector<HTMLElement>('[aria-label="Live battles"]');
        check(battles && battles.textContent?.includes('4 on track'), 'battles did not recover');
      }
      if (innerWidth < 1024) continue;
      for (const open of [false, true]) {
        if (open) flushSync(() => toggle.click());
        const strategy = mount.querySelector<HTMLElement>('[aria-label="Strategy and pit window"]');
        check(strategy && strategy.textContent?.includes('Pit Exit') && strategy.textContent.includes('Window'), 'missing strategy values');
        const r = strategy.getBoundingClientRect();
        const d = dock.getBoundingClientRect();
        check(r.bottom <= innerHeight && strategy.scrollHeight <= strategy.clientHeight + 1, 'clipped strategy');
        check(r.right <= d.left || r.bottom <= d.top, 'intercom covers strategy');
        const cards = battles.lastElementChild;
        check(!cards || cards.scrollHeight <= cards.clientHeight + 1, 'clipped battle card ' + cards?.scrollHeight + '/' + cards?.clientHeight);
        if (open) flushSync(() => toggle.click());
      }
    }

    for (const quali of [false, true]) {
      flushSync(() => {
        setPitwallState((quali ? buildQualiMockFrame(0) : buildMockFrame(0)).pitwallState);
        root.render(<Stage>{quali
          ? <QualifyingView controls={{ ...controls, view: 'qualifying' }} />
          : <PitWallView controls={{ ...controls, view: 'pitwall' }} request={async () => { throw new Error('offline'); }} />}</Stage>);
      });
      await settle();
      dimensions();
      const table = mount.querySelector<HTMLElement>('[role="table"]');
      check(table && table.clientWidth >= Math.min(300, innerWidth - 50), 'unreadable timing table ' + (quali ? 'quali' : 'race') + ' ' + table?.clientWidth + ' main ' + mount.querySelector('main')?.clientWidth);
      if (!quali) {
        const prediction = mount.querySelector<HTMLInputElement>('#tyre-predictor-at-lap');
        check(prediction?.value === '53', 'tyre target must default to the final race lap');
        if (innerWidth >= 1280) {
          check(table.scrollWidth <= table.clientWidth + 1, 'default columns exceed width ' + table.scrollWidth + '/' + table.clientWidth);
          const rowgroup = table.querySelector<HTMLElement>('[role="rowgroup"]');
          check(rowgroup, 'missing timing rows');
          const visible = Array.from(rowgroup.children).filter(row =>
            row.getBoundingClientRect().bottom <= rowgroup.getBoundingClientRect().bottom + 1);
          check(visible.length >= (innerHeight >= 900 ? 20 : 15), 'not enough readable rows ' + visible.length);
          const driver = visible[0].querySelector('button');
          check(driver && driver.getBoundingClientRect().height >= 24 && driver.title, 'driver details are hard to reach');
          const resize = table.querySelector<HTMLElement>('[aria-label="Resize ERS column"]');
          check(resize, 'missing width handle');
          const width = Number(resize.getAttribute('aria-valuenow'));
          flushSync(() => resize.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
          check(Number(resize.getAttribute('aria-valuenow')) === width + 10, 'keyboard resize jumped from the wrong default');
          await settle();
          check(JSON.parse(localStorage.getItem('pw_colw') ?? '{}').ers === width + 10, 'custom width not saved');
        }
      }
      if (!quali && innerWidth === 390) {
        const headers = Array.from(table.querySelectorAll('[role="columnheader"]'), (el) => el.textContent);
        check(headers[2] === 'To You' && headers[3]?.startsWith('Tyre'), 'priority columns moved off screen');
        const settings = mount.querySelector<HTMLButtonElement>('header [aria-label="Settings"]');
        check(settings, 'missing settings');
        flushSync(() => settings.click());
        check(mount.querySelector('[role="dialog"]'), 'settings did not open');
      }
    }
    return 'Telemetry layout ' + innerWidth + '×' + innerHeight + ' passed';
  } finally {
    root.unmount();
    mount.remove();
    setPitwallState(null);
    if (previousWidths === null) localStorage.removeItem('pw_colw');
    else localStorage.setItem('pw_colw', previousWidths);
    if (previous === null) localStorage.removeItem('frc_intercom_expanded');
    else localStorage.setItem('frc_intercom_expanded', previous);
  }
}
