import { useEffect, useRef, useState } from 'react';
import type { PitwallState } from '../types/telemetry';
import type { MockScenario } from '../runtimeFlags';
import { useTelemetryStore } from '../store/telemetryStore';
import { routeMessage } from './useMessageRouter';

/**
 * scenario='quali'는 Phase 3 검증용 additive 분기 — buildQualiMockMessages로 갈아탄다.
 * 기존 scenario='race'(기본값) 경로는 그대로 buildMockMessages를 사용해 `?mock=1` 회귀가 없다.
 */
export function useMockTelemetry(enabled: boolean, scenario: MockScenario = 'race') {
  const setConnectionState = useTelemetryStore((state) => state.setConnectionState);
  const setPitwallState = useTelemetryStore((state) => state.setPitwallState);
  const addRaceControlNotification = useTelemetryStore((state) => state.addRaceControlNotification);
  const setRaceResult = useTelemetryStore((state) => state.setRaceResult);

  const [loadError, setLoadError] = useState<Error | null>(null);
  const pendingPitwallRef = useRef<PitwallState | null>(null);
  const pitwallRafRef = useRef(0);
  const pendingPositionsRef = useRef<import('../types/telemetry').CarPosition[] | null>(null);
  const positionsRafRef = useRef(0);
  const raceControlSeqRef = useRef(0);

  useEffect(() => {
    if (!enabled) return undefined;

    let disposed = false;
    let intervalId: number | undefined;
    let tick = 0;

    const applyFrame = (build: typeof import('../mock/mockData').buildMockMessages) => {
      setConnectionState('connected');

      const messages = build(tick++);
      for (const message of messages) {
        routeMessage(
          message,
          { setPitwallState, updatePositions: () => {}, addRaceControlNotification, setRaceResult },
          {
            pendingPitwall: pendingPitwallRef,
            pitwallRaf: pitwallRafRef,
            pendingPositions: pendingPositionsRef,
            positionsRaf: positionsRafRef,
            rcSeq: raceControlSeqRef,
          },
        );
      }
    };

    // Keep the sample sessions out of the live viewer's initial bundle.
    void import('../mock/mockData').then(({ buildMockMessages, buildQualiMockMessages }) => {
      if (disposed) return;
      const build = scenario === 'quali' ? buildQualiMockMessages : buildMockMessages;
      applyFrame(build);
      intervalId = window.setInterval(() => applyFrame(build), 250);
    }).catch((cause) => {
      if (!disposed) setLoadError(cause instanceof Error ? cause : new Error('Mock telemetry unavailable'));
    });

    return () => {
      disposed = true;
      window.clearInterval(intervalId);
      pendingPitwallRef.current = null;
      if (pitwallRafRef.current) {
        cancelAnimationFrame(pitwallRafRef.current);
        pitwallRafRef.current = 0;
      }
    };
  }, [addRaceControlNotification, enabled, scenario, setConnectionState, setPitwallState, setRaceResult]);

  if (enabled && loadError) throw loadError;
}
