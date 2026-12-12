import { getTeamName } from '../../constants/teamColors';
import { trackName } from './tracks';
import type { StrategyContext } from './strategy';

export const weather = ['맑음', '옅은 구름', '흐림', '약한 비', '강한 비', '폭우'];
// EA's game-mode/ruleset appendix and the packed session settings:
// https://forums.ea.com/blog/f1-games-game-info-hub-en/ea-sports%E2%84%A2-f1%C2%AE25-2026-season-pack-udp-specification/12187347
const gameModes: Record<number, string> = { 4: '그랑프리', 5: '타임 트라이얼', 6: '분할 화면', 7: '온라인 커스텀', 15: '온라인 주간 이벤트', 17: '브레이킹 포인트', 27: '마이팀 커리어', 28: '드라이버 커리어', 29: '온라인 커리어', 30: '챌린지 커리어', 75: 'APXGP 스토리', 127: '벤치마크' };
const ruleSets: Record<number, string> = { 0: '연습·예선', 1: '레이스', 2: '타임 트라이얼', 12: '엘리미네이션' };
export const pitExperiences = ['자동', '중계', '몰입형'];
export const modeLabel = (id: number) => gameModes[id] ?? `모드 ${id}`;
export const rulesLabel = (id: number) => ruleSets[id] ?? `규칙 ${id}`;

export function strategyContextLabel(c: StrategyContext): string {
  const r = c.conditions.rules;
  return `${trackName(c.trackId)} · ${c.conditions.totalLaps}랩 · ${r.equalPerformance ? '이퀄' : `논이퀄 ${getTeamName(c.conditions.teamId ?? -1)}`} · ${weather[c.weather]} · ${c.trackTempBucket}–${c.trackTempBucket + 4}°C · v${c.conditions.gameMajor}.${c.conditions.gameMinor} · ${modeLabel(r.gameMode)} / ${rulesLabel(r.ruleSet)} · 저연료 ${r.lowFuelMode ? '어려움' : '쉬움'} · 피트 ${pitExperiences[r.pitStopExperience]}`;
}
