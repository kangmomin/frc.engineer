import type { RaceListItem, RaceSummary } from '../../types/telemetry';
import { formatPosition } from '../../utils/formatters';
import { q1AdvancingCount } from '../qualifying/format';

const races = new Set(['Race', 'Race 2', 'Race 3']);
const qualifying = new Set(['Q1', 'Q2', 'Q3', 'Short Q', 'OSQ', 'SS1', 'SS2', 'SS3', 'Short SS', 'OSS']);
const outcomes: Record<number, string> = { 3: 'Finished', 4: 'DNF', 5: 'DSQ', 6: 'Not classified', 7: 'Retired' };

// Keep this gate in sync with races.RaceSummary.FinishPosition. SEND alone is
// also emitted on a mid-race exit. A legacy archive may have neither signal.
export function resultState(sessionType: string, position: number, trigger?: string, status?: number) {
  const race = races.has(sessionType);
  const quali = qualifying.has(sessionType);
  const atEnd = trigger === 'SEND';
  const place = position > 0 && position <= 24 ? formatPosition(position) : '—';
  const outcome = status ? outcomes[status] : undefined;
  const settled = race && atEnd && !!outcome && place !== '—';
  const exited = race && atEnd && status === 2;
  const tentative = trigger === 'CHQF' || trigger === 'RCWN';
  const showOutcome = atEnd && !!outcome && status !== 3 && (quali || settled);
  let label = race ? 'Last known' : quali ? 'Qualifying' : 'Session';
  if (settled && outcome) label = outcome;
  else if (exited) label = 'Exited early';
  else if (tentative) label = 'Provisional';
  else if (showOutcome && outcome) label = outcome;
  return { race, quali, settled, exited, tentative, showOutcome, label, place, showGap: settled && status === 3 };
}

export function archivePosition(row: Pick<RaceListItem, 'sessionType' | 'finalPosition' | 'finalizeTrigger' | 'resultStatus'>) {
  const state = resultState(row.sessionType, row.finalPosition, row.finalizeTrigger, row.resultStatus);
  if (state.exited) return `Exit · ${state.place}`;
  if (state.tentative || state.showOutcome) return `${state.label} · ${state.place}`;
  if (state.race && !state.settled) return `Last · ${state.place}`;
  return state.place;
}

export function qualifyingCutoff(result: RaceSummary) {
  const session = result.session;
  const advance = q1AdvancingCount(session);
  if (!advance) return null;
  const position = ['Q1', 'SS1'].includes(session.sessionType) ? advance
    : ['Q2', 'SS2'].includes(session.sessionType) ? 10 : null;
  if (position === null) return null;
  const time = result.drivers.find((driver) => driver.position === position)?.bestLapMs;
  return time && time > 0 ? { position, time } : null;
}
