import { useEffect, useState } from 'react';
import { useTelemetryStore } from '../store/telemetryStore';

export const STALE_INPUT_MS = 5000;

type InputFacts = Pick<ReturnType<typeof useTelemetryStore.getState>,
  'playbackActive' | 'liveInputAt' | 'liveReceivedAt' | 'sessionEnded' | 'pitwallState'>;

export function liveInputStatus(data: InputFacts, now: number) {
  return getStatus(data, Boolean(data.pitwallState), data.pitwallState?.session?.gamePaused, now);
}

function getStatus(data: Omit<InputFacts, 'pitwallState'>, hasState: boolean, paused: boolean | undefined, now: number) {
  if (data.playbackActive || !hasState) return null;
  if (data.sessionEnded) return { reason: 'Session ended', seconds: null };
  if (paused) return { reason: 'Game paused', seconds: null };
  if (data.liveInputAt === null || data.liveReceivedAt === null) return { reason: 'Waiting for lap data', seconds: null };
  const age = Math.max(now, data.liveReceivedAt) - data.liveInputAt;
  if (age < STALE_INPUT_MS) return null;
  return { reason: 'Waiting for telemetry', seconds: Math.floor(age / 1000) };
}

/** No React timer updates during live driving or playback. Only a missed
 * deadline and the stale age counter trigger renders between input frames. */
export function useLiveInput() {
  const playbackActive = useTelemetryStore((s) => s.playbackActive);
  const sessionEnded = useTelemetryStore((s) => s.sessionEnded);
  const liveInputAt = useTelemetryStore((s) => s.liveInputAt);
  const liveReceivedAt = useTelemetryStore((s) => s.liveReceivedAt);
  const hasState = useTelemetryStore((s) => Boolean(s.pitwallState));
  const paused = useTelemetryStore((s) => s.pitwallState?.session?.gamePaused);
  const [clock, setClock] = useState(() => performance.now());

  useEffect(() => {
    if (playbackActive || sessionEnded || paused || liveInputAt === null) return;
    const deadline = liveInputAt + STALE_INPUT_MS;
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      const now = performance.now();
      const remaining = deadline - now;
      if (remaining <= 0) setClock(now);
      timer = window.setTimeout(tick, remaining > 0 ? Math.ceil(remaining) : 1000);
    }
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [liveInputAt, playbackActive, sessionEnded, paused]);

  return getStatus({ playbackActive, sessionEnded, liveInputAt, liveReceivedAt }, hasState, paused, clock);
}
