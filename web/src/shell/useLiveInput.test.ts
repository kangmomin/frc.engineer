import { beforeEach, expect, it } from 'vitest';
import type { PitwallState, RaceSummary } from '../types/telemetry';
import { useTelemetryStore } from '../store/telemetryStore';
import { routeMessage } from '../hooks/useMessageRouter';
import { liveInputStatus } from './useLiveInput';

const get = useTelemetryStore.getState;
const frame = (uid: string, age = 0, paused = false) =>
  ({ sessionUid: uid, lapInputAgeMs: age, session: { gamePaused: paused }, drivers: [] }) as unknown as PitwallState;
const result = (uid: string, trigger: string) =>
  ({ sessionKey: uid, sessionUID: Number(uid), detail: { finalizeTrigger: trigger } }) as RaceSummary;

beforeEach(() => get().resetRoom());

it('expires lap input despite connection and position messages and recovers without reconnect', () => {
  get().setPitwallState(frame('1'), 100);
  expect(liveInputStatus(get(), 5099)).toBeNull();
  get().setConnectionState('connected');
  get().updatePositions([]);
  expect(liveInputStatus(get(), 5100)?.seconds).toBe(5);
  get().setPitwallState(frame('1', 33000), 33100);
  expect(liveInputStatus(get(), 33100)?.seconds).toBe(33);
  get().setPitwallState(frame('1'), 33200);
  expect(liveInputStatus(get(), 33200)).toBeNull();
  get().setPitwallState(frame('1', -1), 34000);
  expect(liveInputStatus(get(), 34000)?.reason).toContain('lap data');
});

it('distinguishes pauses, replay, finished sessions and a new connection', () => {
  get().setPitwallState(frame('1', 0, true), 100);
  expect(liveInputStatus(get(), 33000)?.reason).toBe('Game paused');
  get().setPlaybackActive(true);
  get().applyReplayFrame({ pitwall: frame('2') });
  expect(liveInputStatus(get(), 35000)).toBeNull();
  get().setPlaybackActive(false);
  expect(get().liveReceivedAt).toBe(100);
  get().setRaceResult(result('1', 'SEND'));
  get().clearRaceResult();
  expect(liveInputStatus(get(), 35000)?.reason).toBe('Session ended');
  get().setPitwallState(frame('2'), 35000);
  expect(liveInputStatus(get(), 35000)).toBeNull();
  get().resetRoom();
  expect(get().liveReceivedAt).toBeNull();
});

it('rejects a late result even when JavaScript rounds both UIDs to the same number', () => {
  const old = '18446744073709551614';
  const current = '18446744073709551615';
  get().setPitwallState(frame(current));
  get().setRaceResult(result(old, 'SEND'));
  expect(get().raceResult).toBeNull();
  const final = result(current, 'SEND');
  get().setRaceResult(final);
  get().setRaceResult(result(current, 'RCWN'));
  expect(get().raceResult).toBe(final);
});

it('keeps a final result and latest live session offscreen during replay', () => {
  get().setPitwallState(frame('1'), 100);
  get().setPlaybackActive(true);
  get().applyReplayFrame({ pitwall: frame('archived') });
  const refs = {
    pendingPitwall: { current: frame('2') }, pitwallRaf: { current: 1 },
    pendingPositions: { current: null }, positionsRaf: { current: 0 }, rcSeq: { current: 0 },
  };
  const final = result('2', 'SEND');
  routeMessage({ type: 'raceResult', data: final }, get(), refs);
  routeMessage({ type: 'raceControl', data: { message: 'Live flag' } }, get(), refs);
  routeMessage({ type: 'raceResult', data: result('1', 'SEND') }, get(), refs);
  get().setRaceResult(result('2', 'RCWN'));
  expect(get().raceResult).toBeNull();
  expect(get().pitwallState?.sessionUid).toBe('archived');
  expect(get().raceControlNotifications).toHaveLength(0);
  get().setPlaybackActive(false);
  expect(get().pitwallState?.sessionUid).toBe('2');
  expect(get().raceControlNotifications[0].message).toBe('Live flag');
  expect(get().raceResult).toBe(final);
  expect(get().sessionEnded).toBe(true);
});

it('clears pending live results on room change during replay', () => {
  get().setPlaybackActive(true);
  get().setRaceResult(result('1', 'SEND'));
  get().resetRoom();
  get().setPlaybackActive(false);
  expect(get().raceResult).toBeNull();
  expect(get().sessionEnded).toBe(false);
});
