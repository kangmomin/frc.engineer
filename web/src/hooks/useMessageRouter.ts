import { decode } from '@msgpack/msgpack';
import type {
  PitwallState,
  CarPosition,
  RaceControlNotification,
  RaceSummary,
} from '../types/telemetry';
import { useTelemetryStore } from '../store/telemetryStore';

// A hidden tab can defer requestAnimationFrame for minutes. Retain the
// receipt time, not the time the user returned to the tab.
const receivedAt = new WeakMap<PitwallState, number>();

interface WebSocketMessage {
  type: string;
  data?: unknown;
}

/**
 * Shared message routing actions extracted from usePitwallWebSocket.
 * Both WebSocket (local) and WebRTC DataChannel (remote) modes use this.
 */
export interface MessageRouterActions {
  setPitwallState: (state: PitwallState | null, receivedAt?: number) => void;
  updatePositions: (positions: CarPosition[]) => void;
  addRaceControlNotification: (n: RaceControlNotification) => void;
  setRaceResult: (r: RaceSummary) => void;
}

export interface MessageRouterRefs {
  pendingPitwall: { current: PitwallState | null };
  pitwallRaf: { current: number };
  pendingPositions: { current: CarPosition[] | null };
  positionsRaf: { current: number };
  rcSeq: { current: number };
}

function flushPitwall(actions: MessageRouterActions, refs: MessageRouterRefs) {
  const frame = refs.pendingPitwall.current;
  if (!frame) return;
  refs.pendingPitwall.current = null;
  actions.setPitwallState(frame, receivedAt.get(frame));
}

/**
 * Routes a raw or decoded message to the appropriate store action.
 * Returns true if the message was handled.
 */
export function routeMessage(
  raw: string | ArrayBuffer | WebSocketMessage,
  actions: MessageRouterActions,
  refs: MessageRouterRefs,
): boolean {
  try {
    let message: WebSocketMessage;
    if (raw instanceof ArrayBuffer) {
      message = decode(new Uint8Array(raw)) as WebSocketMessage;
    } else if (typeof raw === 'string') {
      // Fallback for text messages (e.g. signaling)
      if (raw.startsWith('{"type":"telemetry"')) return false;
      message = JSON.parse(raw) as WebSocketMessage;
    } else {
      message = raw;
    }

    switch (message.type) {
      case 'positionUpdate':
        if (useTelemetryStore.getState().playbackActive) return false;
        // Batch 60Hz position updates with rAF — only latest frame rendered
        refs.pendingPositions.current = message.data as CarPosition[];
        if (!refs.positionsRaf.current) {
          refs.positionsRaf.current = requestAnimationFrame(() => {
            refs.positionsRaf.current = 0;
            // rAF 대기 중 재생이 시작됐으면 pending 프레임 폐기 (리플레이 오염 방지)
            if (useTelemetryStore.getState().playbackActive) {
              refs.pendingPositions.current = null;
              return;
            }
            if (refs.pendingPositions.current) {
              actions.updatePositions(refs.pendingPositions.current);
              refs.pendingPositions.current = null;
            }
          });
        }
        return true;

      case 'pitwallState':
        // Batch with rAF so React renders at most once per frame
        if (!message.data || typeof message.data !== 'object') return false;
        refs.pendingPitwall.current = message.data as PitwallState;
        receivedAt.set(refs.pendingPitwall.current, performance.now());
        if (!refs.pitwallRaf.current) {
          refs.pitwallRaf.current = requestAnimationFrame(() => {
            refs.pitwallRaf.current = 0;
            flushPitwall(actions, refs);
          });
        }
        return true;

      case 'raceControl':
        flushPitwall(actions, refs);
        actions.addRaceControlNotification(normalizeRaceControl(
          message.data as Partial<RaceControlNotification> | undefined,
          refs.rcSeq.current++,
        ));
        return true;

      case 'raceResult':
        // Apply a new session boundary queued for this frame before comparing
        // the result identity. An old packet cannot overwrite a new session.
        flushPitwall(actions, refs);
        actions.setRaceResult(message.data as RaceSummary);
        return true;
    }
  } catch {
    // Ignore parse errors
  }
  return false;
}

export function normalizeRaceControl(
  raw: Partial<RaceControlNotification> | undefined,
  seq: number,
): RaceControlNotification {
  const timestamp = typeof raw?.timestamp === 'number' ? raw.timestamp : Date.now();
  const id = raw?.id || `rc-${timestamp}-${seq}`;
  return {
    id,
    timestamp,
    category: raw?.category ?? 'info',
    message: raw?.message ?? '',
    severity: raw?.severity ?? 'info',
    driverName: raw?.driverName,
  };
}
