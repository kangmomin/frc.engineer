import { create } from 'zustand';
import type {
  PitwallState,
  CarPosition,
  ConnectionState,
  RaceControlNotification,
  RaceSummary,
  ReplayFrame,
} from '../types/telemetry';

export type ConnectionMode = 'local' | 'remote';

export interface ReplayContext {
  sourceId: string;
  frames: ReplayFrame[];
  index: number;
}

interface TelemetryState {
  // Connection
  connectionState: ConnectionState;
  setConnectionState: (state: ConnectionState) => void;
  connectionMode: ConnectionMode;
  setConnectionMode: (mode: ConnectionMode) => void;
  playbackActive: boolean;
  replayContext: ReplayContext | null;
  setPlaybackActive: (active: boolean) => void;
  /** Explicit sender-room boundary; transient reconnects keep the same generation. */
  roomGeneration: number;
  resetRoom: () => void;

  // Relative monotonic times, unaffected by ping, positions and replay.
  liveReceivedAt: number | null;
  liveInputAt: number | null;
  sessionEnded: boolean;

  // Telemetry core
  pitwallState: PitwallState | null;
  setPitwallState: (state: PitwallState | null, receivedAt?: number) => void;
  updatePositions: (positions: CarPosition[]) => void;
  applyReplayFrame: (frame: {
    pitwall: PitwallState;
    raceControl?: RaceControlNotification[];
  }, context?: ReplayContext) => void;

  // Events & Notifications
  raceControlNotifications: RaceControlNotification[];
  addRaceControlNotification: (notification: RaceControlNotification) => void;
  setRaceControlNotifications: (notifications: RaceControlNotification[]) => void;

  // Race result
  raceResult: RaceSummary | null;
  setRaceResult: (result: RaceSummary) => void;
  clearRaceResult: () => void;

  // Actions
  clearNotifications: () => void;
}

const MAX_NOTIFICATIONS = 50;
let liveSessionUid = '';

// During playback, keep the latest live frame and final result off screen.
// Position deltas can be skipped. Losing the one-shot SEND cannot be repaired
// by waiting for the next telemetry tick.
type LiveSnapshot = Pick<TelemetryState,
  'pitwallState' | 'raceControlNotifications' | 'raceResult' | 'sessionEnded' | 'liveReceivedAt' | 'liveInputAt'>;
let liveSnapshot: LiveSnapshot | null = null;

export const useTelemetryStore = create<TelemetryState>((set) => ({
  connectionState: 'disconnected',
  setConnectionState: (state) => set({ connectionState: state }),
  connectionMode: 'local',
  setConnectionMode: (mode) => set({ connectionMode: mode }),
  playbackActive: false,
  replayContext: null,
  liveReceivedAt: null,
  liveInputAt: null,
  sessionEnded: false,
  roomGeneration: 0,
  resetRoom: () => {
    liveSnapshot = null;
    liveSessionUid = '';
    set((state) => ({
      roomGeneration: state.roomGeneration + 1,
      liveReceivedAt: null,
      liveInputAt: null,
      sessionEnded: false,
      connectionState: 'disconnected',
      playbackActive: false,
      replayContext: null,
      pitwallState: null,
      raceControlNotifications: [],
      raceResult: null,
    }));
  },
  setPlaybackActive: (active) =>
    set((state) => {
      // 프레임마다 발화하는 중복 호출 무시 — 전이 시점에만 스냅샷/복원
      if (active === state.playbackActive) return state;
      if (active) {
        liveSnapshot = {
          pitwallState: state.pitwallState,
          raceControlNotifications: state.raceControlNotifications,
          raceResult: state.raceResult,
          sessionEnded: state.sessionEnded,
          liveReceivedAt: state.liveReceivedAt,
          liveInputAt: state.liveInputAt,
        };
        return { playbackActive: true, raceResult: null };
      }
      const restored = liveSnapshot;
      liveSnapshot = null;
      return { ...restored, playbackActive: false, replayContext: null };
    }),

  pitwallState: null,
  setPitwallState: (pitwallState, receivedAt = performance.now()) => set((state) => {
    const previous = liveSnapshot ?? state;
    const previousUid = liveSessionUid || previous.pitwallState?.sessionUid || previous.pitwallState?.session?.sessionUid;
    const nextUid = pitwallState?.sessionUid ?? pitwallState?.session?.sessionUid;
    const changed = Boolean(previousUid && nextUid && previousUid !== nextUid);
    if (nextUid) liveSessionUid = nextUid;
    const age = pitwallState?.lapInputAgeMs ?? 0;
    const next = {
      pitwallState,
      liveReceivedAt: pitwallState ? receivedAt : null,
      liveInputAt: pitwallState && age >= 0 && Number.isFinite(age) ? receivedAt - age : null,
      ...(changed ? { raceControlNotifications: [], raceResult: null, sessionEnded: false } : {}),
    };
    if (!liveSnapshot) return next;
    Object.assign(liveSnapshot, next);
    return state;
  }),
  updatePositions: (positions) =>
    set((state) => {
      if (state.playbackActive || !state.pitwallState) return state;
      return { pitwallState: { ...state.pitwallState, positions } };
    }),
  applyReplayFrame: (frame, context) =>
    set({
      replayContext: context ?? null,
      pitwallState: frame.pitwall,
      raceControlNotifications: frame.raceControl ?? [],
    }),

  raceControlNotifications: [],
  addRaceControlNotification: (notification) =>
    set((state) => {
      const current = (liveSnapshot ?? state).raceControlNotifications;
      if (current.some((n) => n.id === notification.id)) return state;
      const updated = [notification, ...current].slice(0, MAX_NOTIFICATIONS);
      if (!liveSnapshot) return { raceControlNotifications: updated };
      liveSnapshot.raceControlNotifications = updated;
      return state;
    }),
  setRaceControlNotifications: (notifications) =>
    set({ raceControlNotifications: notifications.slice(0, MAX_NOTIFICATIONS) }),

  raceResult: null,
  setRaceResult: (result) => set((state) => {
    const exactUid = result.sessionKey || (Number.isSafeInteger(result.sessionUID) && result.sessionUID > 0 ? String(result.sessionUID) : '');
    if (liveSessionUid && exactUid && exactUid !== liveSessionUid) return state;
    const final = result.detail?.finalizeTrigger === 'SEND';
    if ((liveSnapshot ?? state).sessionEnded && !final) return state;
    if (!liveSessionUid && exactUid) liveSessionUid = exactUid;
    if (!liveSnapshot) return { raceResult: result, sessionEnded: final };
    liveSnapshot.raceResult = result;
    liveSnapshot.sessionEnded = final;
    return state;
  }),
  clearRaceResult: () => set({ raceResult: null }),

  clearNotifications: () =>
    set({
      raceControlNotifications: [],
    }),
}));
