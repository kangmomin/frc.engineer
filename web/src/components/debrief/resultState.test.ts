import { describe, expect, it } from 'vitest';
import type { RaceSummary } from '../../types/telemetry';
import { archivePosition, qualifyingCutoff, resultState } from './resultState';

describe('session results', () => {
  it('keeps an exit separate from a settled race and an early finish signal', () => {
    expect(resultState('Race', 17, 'SEND', 2)).toMatchObject({ exited: true, settled: false, showGap: false, place: 'P17' });
    for (const trigger of ['RCWN', 'CHQF']) {
      expect(resultState('Race', 1, trigger, 3)).toMatchObject({ settled: false, label: 'Provisional' });
    }
    expect(resultState('Race 2', 1, 'SEND', 3).showGap).toBe(true);
    expect(resultState('Race', 3, 'SEND', 7)).toMatchObject({ settled: true, label: 'Retired', showGap: false });
    expect(resultState('Race 3', 4, 'SEND', 4)).toMatchObject({ settled: true, label: 'DNF' });
    expect(resultState('Race', 1).settled).toBe(false);
    expect(resultState('Short Q', 1, 'SEND', 3)).toMatchObject({ quali: true, showGap: false });
    expect(resultState('Race', 25, 'SEND', 3).settled).toBe(false);
  });
  it('retains provisional results and retirements in the archive list and player', () => {
    const row = { sessionType: 'Short Q', finalPosition: 1, finalizeTrigger: 'SEND', resultStatus: 7 };
    expect(archivePosition(row)).toBe('Retired · P1');
    expect(archivePosition({ ...row, resultStatus: 3 })).toBe('P1');
    expect(archivePosition({ ...row, sessionType: 'Race', finalizeTrigger: 'CHQF' })).toBe('Provisional · P1');
    expect(archivePosition({ ...row, sessionType: 'Race', resultStatus: 2 })).toBe('Exit · P1');
  });
  it('derives a cutoff only from a known knockout format with a timed driver', () => {
    const summary = {
      session: { sessionType: 'Q1', formula: 0, qualifyingGridSize: 24 },
      drivers: [{ position: 17, bestLapMs: 81323 }],
    } as RaceSummary;
    expect(qualifyingCutoff(summary)).toEqual({ position: 17, time: 81323 });
    summary.session.qualifyingGridSize = 22;
    expect(qualifyingCutoff(summary)).toBeNull();
    summary.session.qualifyingGridSize = 24;
    summary.session.sessionType = 'Short Q';
    expect(qualifyingCutoff(summary)).toBeNull();
  });
});
