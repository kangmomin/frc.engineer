// The local archive is independent of the signed-in platform account.
import type { HubDataSource, HubOverview } from './types';
import { EMPTY_OVERVIEW } from './types';

// The hub runs this in two contexts: the Vite dev server (which proxies /api →
// backend) and the embedded Go server (same origin). A relative path is correct
// for both and, unlike a hardcoded base, survives the embedded server
// auto-incrementing its port on conflict. (Matches replayArchive.ts.)
const OVERVIEW_URL = '/api/hub/overview';

interface OwnSession {
  track: string;
  type: string;
  pos: number;
  lapMs: number;
  atMs: number;
}

/** The own-data slice returned by GET /api/hub/overview (internal to this file). */
interface OwnOverview {
  recentSessions: OwnSession[];
  seasonBestMs: number;
  seasonBestTrack: string;
  sessionCount: number;
  sessionsThisWeek: number;
}

export class OwnHubDataSource implements HubDataSource {
  async getOverview(signal?: AbortSignal): Promise<HubOverview> {
    const offline: HubOverview = { ...EMPTY_OVERVIEW, localStatus: 'offline' };
    const error: HubOverview = { ...EMPTY_OVERVIEW, localStatus: 'error' };
    if (import.meta.env.MODE === 'remote') return offline;

    let res: Response;
    try {
      res = await fetch(OVERVIEW_URL, {
        headers: { Accept: 'application/json' },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000),
      });
    } catch (cause) {
      if (!signal?.aborted) console.warn('hub overview: local service unavailable', cause);
      return offline;
    }
    // Static hosting can serve index.html with a 200 for every missing route.
    if (res.status === 404 || res.status === 405 || res.headers?.get('content-type')?.includes('text/html')) return offline;
    if (!res.ok) {
      console.warn('hub overview: local service error', res.status);
      return error;
    }
    try {
      const own = (await res.json()) as OwnOverview;
      if (!Array.isArray(own?.recentSessions) || !Number.isInteger(own.sessionCount) ||
          !Number.isInteger(own.sessionsThisWeek) || !Number.isFinite(own.seasonBestMs) ||
          typeof own.seasonBestTrack !== 'string' || own.recentSessions.some((s) =>
            typeof s?.track !== 'string' || typeof s.type !== 'string' || !Number.isFinite(s.atMs) ||
            !Number.isFinite(s.pos) || !Number.isFinite(s.lapMs))) return error;
      if (!own.recentSessions.length) return EMPTY_OVERVIEW;
      return {
        verifiedSessions: own.sessionCount,
        verifiedSessionsDelta: own.sessionsThisWeek,
        seasonBestMs: own.seasonBestMs,
        seasonBestTrack: own.seasonBestTrack,
        recentSessions: own.recentSessions.map((s) => ({ ...s, state: 'valid' as const, crDelta: 0 })),
      };
    } catch {
      return error;
    }
  }
}
