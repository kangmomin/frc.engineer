import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { ModalDialog } from '../../ui/ModalDialog';
import { useTelemetryStore } from '../../store/telemetryStore';
import type {
  DataStorageMode,
  RaceListItem,
  RaceSummary,
  ReplayFrame,
  ReplayStreamMeta,
} from '../../types/telemetry';
import { formatLapTime, formatPosition } from '../../utils/formatters';
import { archivePosition } from '../debrief/resultState';
import { PostRaceDebrief } from '../debrief/PostRaceDebrief';
import {
  buildReplayMarkers,
  filterRaceArchive,
  formatRaceFileSize,
  formatReplayClock,
  getBehindGap,
  getPlayerDriver,
  loadRaceArchiveList,
  loadRaceSummary,
  loadReplayStream,
  mergeReplayTrackMap,
  resolveRaceArchiveOpenMode,
  type RaceArchiveDataSource,
  type RaceArchiveFilters,
  type RaceArchiveOpenMode,
  type ReplayBundle,
  type ReplayMarker,
} from './replayArchive';
import styles from './RaceArchiveDrawer.module.css';

interface RaceArchiveDrawerProps {
  onClose: () => void;
  dataSource?: RaceArchiveDataSource;
}

const DEFAULT_FILTERS: RaceArchiveFilters = {
  search: '',
  track: 'all',
  session: 'all',
  storageMode: 'all',
  replayOnly: false,
};

const PLAYBACK_RATES = [0.5, 1, 2, 4];
const REPLAY_CHROME_IDLE_MS = 2600;
const REPLAY_PROGRESS_MS = 200;

const httpRaceArchiveDataSource: RaceArchiveDataSource = {
  listRaces: loadRaceArchiveList,
  loadSummary: loadRaceSummary,
  loadReplay: loadReplayStream,
};

export function RaceArchiveDrawer({ onClose, dataSource }: RaceArchiveDrawerProps) {
  const applyReplayFrame = useTelemetryStore((state) => state.applyReplayFrame);
  const setPlaybackActive = useTelemetryStore((state) => state.setPlaybackActive);
  const source = dataSource ?? httpRaceArchiveDataSource;

  const [listVersion, setListVersion] = useState(0);
  const [races, setRaces] = useState<RaceListItem[]>([]);
  const [filters, setFilters] = useState<RaceArchiveFilters>(DEFAULT_FILTERS);
  const [selectedRaceId, setSelectedRaceId] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [browserOpen, setBrowserOpen] = useState(true);
  const [activeMode, setActiveMode] = useState<RaceArchiveOpenMode | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState('');
  // 같은 레이스 재클릭/Retry 시 요약과 리플레이 fetch 를 재실행하기 위한 nonce
  const [selectionFetchNonce, setSelectionFetchNonce] = useState(0);
  const [selectedSummary, setSelectedSummary] = useState<RaceSummary | null>(null);
  const [replayLoading, setReplayLoading] = useState(false);
  const [replayError, setReplayError] = useState('');
  const [replay, setReplay] = useState<(ReplayBundle & { id: string; count: number }) | null>(null);
  const replayCount = replay?.count ?? 0;
  const replayMeta = replay?.meta ?? null;
  const [replayMarkers, setReplayMarkers] = useState<ReplayMarker[]>([]);
  const [frameIndex, setFrameIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  const deferredSearch = useDeferredValue(filters.search);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setListLoading(true);
    setListError('');

    source.listRaces(controller.signal)
      .then((items) => {
        if (cancelled) {
          return;
        }
        setRaces(Array.isArray(items) ? items : []);
      })
      .catch((error: unknown) => {
        if (cancelled) {
          return;
        }
        setListError(error instanceof Error ? error.message : 'Failed to load race archive.');
      })
      .finally(() => {
        if (!cancelled) {
          setListLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [source, listVersion]);

  const filteredRaces = useMemo(
    () => filterRaceArchive(races, { ...filters, search: deferredSearch }),
    [deferredSearch, filters, races],
  );

  const selectedRace = useMemo(
    () => races.find((race) => race.id === selectedRaceId) ?? null,
    [races, selectedRaceId],
  );

  // Refreshing the list must not restart a download for the same selection.
  const activeRaceId = selectedRace?.id;
  const replayId = selectedRace?.hasReplay ? selectedRace.id : undefined;

  const trackOptions = useMemo(
    () => Array.from(new Set(races.map((race) => race.trackName).filter(Boolean))).sort(),
    [races],
  );
  const sessionOptions = useMemo(
    () => Array.from(new Set(races.map((race) => race.sessionType).filter(Boolean))).sort(),
    [races],
  );
  const storageModes = useMemo<DataStorageMode[]>(
    () => Array.from(new Set(races.map((race) => race.dataStorageMode ?? 'resultOnly'))).sort() as DataStorageMode[],
    [races],
  );

  useEffect(() => {
    if (races.length === 0) {
      setSelectedRaceId('');
      setActiveMode(null);
      return;
    }
    if (selectedRaceId && races.some((race) => race.id === selectedRaceId)) {
      return;
    }
    const nextRace = filteredRaces[0] ?? races[0];
    if (nextRace) {
      setSelectedRaceId(nextRace.id);
    }
  }, [filteredRaces, races, selectedRaceId]);

  useEffect(() => {
    if (selectedRaceId && !selectedRace) {
      setActiveMode(null);
      setSelectedSummary(null);
      setSummaryError('');
      setPlaybackActive(false);
    }
  }, [selectedRace, selectedRaceId, setPlaybackActive]);

  useEffect(() => {
    if (!activeRaceId || !activeMode || activeMode === 'replay') {
      setSummaryLoading(false);
      setSummaryError('');
      setSelectedSummary(null);
      return;
    }

    const controller = new AbortController();
    setSummaryLoading(true);
    setSummaryError('');
    setSelectedSummary(null);

    source.loadSummary(activeRaceId, controller.signal)
      .then((summary) => {
        if (!controller.signal.aborted) setSelectedSummary(summary);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setSummaryError(error instanceof Error ? error.message : 'Failed to load race summary.');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setSummaryLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [activeMode, activeRaceId, source, selectionFetchNonce]);

  useEffect(() => {
    setPlaying(false);
    setReplay(null);
    setReplayMarkers([]);
    setFrameIndex(0);
    setReplayError('');
    setPlaybackActive(false);
    if (activeMode !== 'replay' || !replayId) {
      setReplayLoading(false);
      return;
    }

    const controller = new AbortController();
    const id = replayId;
    setReplayLoading(true);
    let nextProgressAt = 0;
    // Publish the first frame immediately, then throttle the growing seek range.
    // Copying the entire timeline on each chunk would make long races quadratic.
    source.loadReplay(id, controller.signal, ({ meta, frames }) => {
      if (controller.signal.aborted || !frames.length || performance.now() < nextProgressAt) return;
      nextProgressAt = performance.now() + REPLAY_PROGRESS_MS;
      setReplay({ id, meta, frames, count: frames.length });
    }).then(({ meta, frames }) => {
      if (controller.signal.aborted) return;
      setReplay({ id, meta, frames, count: frames.length });
      setReplayMarkers(buildReplayMarkers(frames));
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setPlaying(false);
      setReplay(null);
      setPlaybackActive(false);
      setReplayError(error instanceof Error ? error.message : 'Failed to load replay stream.');
    }).finally(() => {
      if (!controller.signal.aborted) setReplayLoading(false);
    });

    return () => {
      controller.abort();
      setPlaybackActive(false);
    };
  }, [activeMode, replayId, selectionFetchNonce, setPlaybackActive, source]);

  const currentFrame = replay && frameIndex < replayCount ? replay.frames[frameIndex] : null;
  const replayFrames = replay?.frames;
  const replaySourceId = replay?.id;
  useEffect(() => {
    if (!currentFrame || !replayFrames || !replaySourceId || activeMode !== 'replay' || selectedRace?.id !== replaySourceId) return;
    const frame = mergeReplayTrackMap(currentFrame, replayMeta?.trackMap);
    // Capture live data before notifying any synchronous telemetry subscribers.
    setPlaybackActive(true);
    applyReplayFrame({
      pitwall: frame.pitwall,
      raceControl: frame.raceControl,
    }, { sourceId: replaySourceId, frames: replayFrames, index: frameIndex });
  }, [activeMode, applyReplayFrame, currentFrame, frameIndex, replayFrames, replayMeta?.trackMap, replaySourceId, selectedRace?.id, setPlaybackActive]);

  const hasNextFrame = frameIndex + 1 < replayCount;
  useEffect(() => {
    if (!playing || browserOpen || activeMode !== 'replay') return;
    if (!hasNextFrame) {
      if (!replayLoading) setPlaying(false);
      return;
    }

    const baseInterval = replayMeta?.frameIntervalMs ?? 500;
    const timer = window.setTimeout(() => {
      setFrameIndex(frameIndex + 1);
    }, Math.max(baseInterval / playbackRate, 16));

    return () => window.clearTimeout(timer);
  }, [activeMode, browserOpen, frameIndex, hasNextFrame, playbackRate, playing, replayLoading, replayMeta?.frameIntervalMs]);

  const player = currentFrame ? getPlayerDriver(currentFrame) : null;
  const behindGap = currentFrame ? getBehindGap(currentFrame, player) : null;
  const replayStart = replayFrames?.[0]?.timestamp ?? 0;
  const currentClock = currentFrame ? formatReplayClock(replayStart, currentFrame.timestamp) : '00:00.000';
  const totalClock = replayFrames && replayCount > 0
    ? formatReplayClock(replayStart, replayFrames[replayCount - 1].timestamp)
    : '00:00.000';
  const activeMarkerIds = new Set(
    replayMarkers
      .filter((marker) => Math.abs(marker.frameIndex - frameIndex) <= 6)
      .map((marker) => marker.id),
  );

  function updateFilter<K extends keyof RaceArchiveFilters>(key: K, value: RaceArchiveFilters[K]) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function openRace(race: RaceListItem) {
    setSelectedRaceId(race.id);
    setSummaryError('');
    setSelectedSummary(null);
    setSelectionFetchNonce((nonce) => nonce + 1);
    const nextMode = resolveRaceArchiveOpenMode(race);
    setActiveMode(nextMode);
    setBrowserOpen(nextMode !== 'replay');
    if (nextMode !== 'replay') {
      setPlaying(false);
      setPlaybackActive(false);
    }
  }

  function closeSummaryModal() {
    setActiveMode(null);
    setSummaryLoading(false);
    setSummaryError('');
    setSelectedSummary(null);
  }

  function jumpToMarker(direction: -1 | 1) {
    if (replayMarkers.length === 0) {
      return;
    }

    // buildReplayMarkers returns ascending frame indexes.
    let index = direction < 0 ? replayMarkers.length - 1 : 0;
    while (index >= 0 && index < replayMarkers.length) {
      const next = replayMarkers[index].frameIndex;
      if (direction < 0 ? next < frameIndex : next > frameIndex) {
        setFrameIndex(next);
        setPlaying(false);
        return;
      }
      index += direction;
    }
  }

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setPlaybackActive(false);
      onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose, setPlaybackActive]);

  function closeArchive() {
    setPlaying(false);
    setActiveMode(null);
    setBrowserOpen(true);
    setSummaryLoading(false);
    setSummaryError('');
    setSelectedSummary(null);
    setPlaybackActive(false);
    onClose();
  }

  return (
    <>
      <div className={styles.overlay}>
        {activeMode === 'replay' ? (
          <ReplayStage
            key={selectedRaceId}
            selectedRace={selectedRace}
            replayLoading={replayLoading}
            replayError={replayError}
            replayCount={replayCount}
            replayMeta={replayMeta}
            replayMarkers={replayMarkers}
            frameIndex={frameIndex}
            currentFrame={currentFrame}
            player={player}
            behindGap={behindGap}
            currentClock={currentClock}
            totalClock={totalClock}
            replayStart={replayStart}
            playing={playing}
            playbackRate={playbackRate}
            activeMarkerIds={activeMarkerIds}
            browserOpen={browserOpen}
            onOpenArchive={() => setBrowserOpen(true)}
            onClose={closeArchive}
            setFrameIndex={setFrameIndex}
            setPlaying={setPlaying}
            setPlaybackRate={setPlaybackRate}
            jumpToMarker={jumpToMarker}
          />
        ) : null}

        {browserOpen ? (
          <ArchiveBrowser
            onRefresh={() => setListVersion(current => current + 1)}
            filteredRaces={filteredRaces}
            listError={listError}
            listLoading={listLoading}
            trackOptions={trackOptions}
            sessionOptions={sessionOptions}
            storageModes={storageModes}
            filters={filters}
            selectedRaceId={selectedRaceId}
            updateFilter={updateFilter}
            openRace={openRace}
            replayActive={activeMode === 'replay'}
            onResumeReplay={() => setBrowserOpen(false)}
            onClose={closeArchive}
          />
        ) : null}

        {activeMode !== 'replay' && summaryLoading ? (
          <ModalMessage
            onClose={closeSummaryModal}
            title={activeMode === 'summary' ? 'Loading saved summary...' : 'Loading saved result...'}
            copy={selectedRace ? `${selectedRace.trackName} · ${selectedRace.sessionType}` : 'Loading archive details.'}
          />
        ) : null}

        {activeMode !== 'replay' && summaryError ? (
          <ModalMessage
            onClose={closeSummaryModal}
            title="Archive details unavailable"
            copy={summaryError}
            tone="error"
            actions={(
              <>
                {selectedRace ? (
                  <button type="button" className={styles.markerButton} onClick={() => openRace(selectedRace)}>
                    Retry
                  </button>
                ) : null}
                <button type="button" className={styles.closeButton} onClick={closeSummaryModal}>
                  Back To Archive
                </button>
              </>
            )}
          />
        ) : null}
      </div>

      {selectedSummary && activeMode && activeMode !== 'replay' ? (
        <PostRaceDebrief
          result={selectedSummary}
          onClose={closeSummaryModal}
          eyebrow={activeMode === 'summary' ? 'Saved Summary' : 'Saved Result'}
          closeLabel="Back To Archive"
        />
      ) : null}
    </>
  );
}

interface ArchiveBrowserProps {
  onRefresh: () => void;
  filteredRaces: RaceListItem[];
  listError: string;
  listLoading: boolean;
  trackOptions: string[];
  sessionOptions: string[];
  storageModes: DataStorageMode[];
  filters: RaceArchiveFilters;
  selectedRaceId: string;
  updateFilter: <K extends keyof RaceArchiveFilters>(key: K, value: RaceArchiveFilters[K]) => void;
  openRace: (race: RaceListItem) => void;
  replayActive: boolean;
  onResumeReplay: () => void;
  onClose: () => void;
}

function ArchiveBrowser({
  onRefresh,
  filteredRaces,
  listError,
  listLoading,
  trackOptions,
  sessionOptions,
  storageModes,
  filters,
  selectedRaceId,
  updateFilter,
  openRace,
  replayActive,
  onResumeReplay,
  onClose,
}: ArchiveBrowserProps) {
  return (
    <ModalDialog className={styles.browserPanel} labelledBy="race-archive-title" onDismiss={replayActive ? onResumeReplay : onClose}>
      <div className={styles.archive}>
        <section className={styles.hero}>
          <div>
            <span className={styles.eyebrow}>Race Archive</span>
            <h2 id="race-archive-title" className={styles.title}>Replay Browser</h2>
            <p className={styles.subtitle}>
              Choose a result, a debrief or a full replay.
            </p>
          </div>
          <div className={styles.heroActions}>
            {replayActive ? (
              <button type="button" className={styles.actionButton} onClick={onResumeReplay}>
                Resume Replay
              </button>
            ) : null}
            <button type="button" className={styles.actionButton} onClick={listLoading ? undefined : onRefresh} aria-disabled={listLoading}>
              Refresh
            </button>
            <button type="button" className={styles.closeButton} onClick={onClose}>
              Return Live
            </button>
          </div>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h3>Archive Filters</h3>
            <span role="status">{listLoading ? 'Loading...' : `${filteredRaces.length} visible`}</span>
          </div>
          <div className={styles.filters}>
            <input
              className={styles.searchInput}
              type="search"
              aria-label="Search archive"
              placeholder="Track, driver or date"
              value={filters.search}
              onChange={(event) => updateFilter('search', event.target.value)}
            />
            <select
              className={styles.select}
              aria-label="Track"
              value={filters.track}
              onChange={(event) => updateFilter('track', event.target.value)}
            >
              <option value="all">All Tracks</option>
              {trackOptions.map((track) => (
                <option key={track} value={track}>
                  {track}
                </option>
              ))}
            </select>
            <select
              className={styles.select}
              aria-label="Session type"
              value={filters.session}
              onChange={(event) => updateFilter('session', event.target.value)}
            >
              <option value="all">All Sessions</option>
              {sessionOptions.map((session) => (
                <option key={session} value={session}>
                  {session}
                </option>
              ))}
            </select>
            <select
              className={styles.select}
              aria-label="Storage mode"
              value={filters.storageMode}
              onChange={(event) => updateFilter('storageMode', event.target.value as RaceArchiveFilters['storageMode'])}
            >
              <option value="all">All Storage Modes</option>
              {storageModes.map((mode) => (
                <option key={mode} value={mode}>
                  {formatStorageMode(mode)}
                </option>
              ))}
            </select>
          </div>
          <label className={styles.toggleRow}>
            <input
              type="checkbox"
              checked={filters.replayOnly}
              onChange={(event) => updateFilter('replayOnly', event.target.checked)}
            />
            Replay-ready races only
          </label>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <h3>Saved Races</h3>
            <span>{listError ? 'Unavailable' : 'Tap to open'}</span>
          </div>
          {listError ? <div role="alert" className={styles.errorState}>{listError}</div> : null}
          {!listLoading && !listError && filteredRaces.length === 0 ? (
            <div className={styles.emptyState}>No saved races matched the current filters.</div>
          ) : null}
          <div className={styles.raceList}>
            {filteredRaces.map((race) => {
              const selected = race.id === selectedRaceId;
              const openMode = resolveRaceArchiveOpenMode(race);
              return (
                <button
                  key={race.id}
                  type="button"
                  className={`${styles.listButton} ${selected ? styles.listButtonActive : ''}`}
                  onClick={() => openRace(race)}
                >
                  <div className={styles.listTop}>
                    <div className={styles.listTitle}>
                      <strong>{race.trackName} · {race.sessionType}</strong>
                      <span className={styles.summaryMeta}>{race.savedAtLocal}</span>
                    </div>
                    <div className={styles.listChips}>
                      <span className={`${styles.chip} ${race.hasReplay ? styles.chipAccent : ''}`}>
                        {race.hasReplay ? `${race.frameCount ?? 0}f` : 'No Replay'}
                      </span>
                      <span className={`${styles.chip} ${getOpenModeClass(openMode)}`}>
                        {formatOpenMode(openMode)}
                      </span>
                    </div>
                  </div>
                  <div className={styles.listMeta}>
                    <span>{race.playerName}</span>
                    <span>{archivePosition(race)}</span>
                    <span>{formatStorageMode(race.dataStorageMode ?? 'resultOnly')}</span>
                    <span>{formatRaceFileSize(race.fileSizeBytes)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </ModalDialog>
  );
}

interface ReplayStageProps {
  selectedRace: RaceListItem | null;
  replayLoading: boolean;
  replayError: string;
  replayCount: number;
  replayMeta: ReplayStreamMeta | null;
  replayMarkers: ReplayMarker[];
  frameIndex: number;
  currentFrame: ReplayFrame | null;
  player: ReturnType<typeof getPlayerDriver>;
  behindGap: number | null;
  currentClock: string;
  totalClock: string;
  replayStart: number;
  playing: boolean;
  playbackRate: number;
  activeMarkerIds: Set<string>;
  browserOpen: boolean;
  onOpenArchive: () => void;
  onClose: () => void;
  setFrameIndex: (value: number | ((current: number) => number)) => void;
  setPlaying: (value: boolean | ((current: boolean) => boolean)) => void;
  setPlaybackRate: (value: number) => void;
  jumpToMarker: (direction: -1 | 1) => void;
}

function ReplayStage({
  selectedRace,
  replayLoading,
  replayError,
  replayCount,
  replayMeta,
  replayMarkers,
  frameIndex,
  currentFrame,
  player,
  behindGap,
  currentClock,
  totalClock,
  replayStart,
  playing,
  playbackRate,
  activeMarkerIds,
  browserOpen,
  onOpenArchive,
  onClose,
  setFrameIndex,
  setPlaying,
  setPlaybackRate,
  jumpToMarker,
}: ReplayStageProps) {
  const panel = useRef<HTMLElement>(null);
  const revealButton = useRef<HTMLButtonElement>(null);
  const hideButton = useRef<HTMLButtonElement>(null);
  const [hidden, setHidden] = useState(false);
  const [idle, setIdle] = useState(false);
  const autoHide = playing && !browserOpen && !replayLoading && !replayError && replayCount > 0;
  const visible = !(hidden || (autoHide && idle));
  useEffect(() => {
    hideButton.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!autoHide || hidden) return;
    let timer: number;
    const reveal = () => {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!panel.current?.querySelector(':focus-visible, details[open]')) setIdle(true);
      }, REPLAY_CHROME_IDLE_MS);
    };
    reveal();
    window.addEventListener('pointermove', reveal);
    window.addEventListener('pointerdown', reveal);
    window.addEventListener('keydown', reveal);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointermove', reveal);
      window.removeEventListener('pointerdown', reveal);
      window.removeEventListener('keydown', reveal);
    };
  }, [autoHide, hidden]);

  function changeVisibility(show: boolean) {
    setHidden(!show);
    setIdle(false);
    requestAnimationFrame(() => (show ? hideButton : revealButton).current?.focus({ preventScroll: true }));
  }
  return (
    <>
      <button ref={revealButton} type="button" className={styles.replayPeekButton}
        hidden={visible} onClick={() => changeVisibility(true)}>
        Show Replay HUD
      </button>
      <section className={styles.replayHud} aria-label="Replay controls" ref={panel} hidden={!visible}>
        <div className={styles.replayHero}>
          <div className={styles.replayTitle}>
            <span className={styles.eyebrow}>Replay</span>
            <h2>{selectedRace ? `${selectedRace.trackName} · ${selectedRace.sessionType}` : 'Archive'}</h2>
            <span className={styles.summaryMeta}>
              {selectedRace?.playerName ?? 'Driver'} · {selectedRace ? archivePosition(selectedRace) : '--'} · {selectedRace?.savedAtLocal}
            </span>
          </div>
          <div className={styles.heroActions}>
            <button type="button" ref={hideButton} className={styles.actionButton} onClick={() => changeVisibility(false)}>Hide HUD</button>
            <button type="button" className={styles.actionButton} onClick={onOpenArchive}>Archive</button>
            <button type="button" className={styles.closeButton} onClick={onClose}>Return Live</button>
          </div>
        </div>
        {!selectedRace ? (
          <div className={styles.emptyState}>Select an advanced archive to enter full replay mode.</div>
        ) : replayLoading && !replayCount ? (
          <div role="status" className={styles.emptyState}>Streaming replay timeline...</div>
        ) : replayError ? (
          <div className={styles.errorState} role="alert">
            {replayError}
            <button type="button" className={styles.actionButton} onClick={onOpenArchive}>Choose replay</button>
          </div>
        ) : replayCount === 0 ? (
          <div className={styles.emptyState}>Replay stream contained no frames.</div>
        ) : (
          <>
            <div className={styles.timelineHeader}>
              <span>{currentClock} / {totalClock}</span>
              <span>
                Frame {frameIndex + 1} / {replayCount}{replayLoading ? ' · Streaming' : ''}
                {replayMeta?.session?.trackName ? ` · ${replayMeta.session.trackName}` : ''}
              </span>
            </div>

            <div className={styles.timelineRailWrap}>
              <div className={styles.markerRail}>
                {replayMarkers.map((marker) => (
                  <button
                    key={marker.id}
                    type="button"
                    tabIndex={-1}
                    className={`${styles.markerDot} ${getMarkerClass(marker.type)}`}
                    style={{ left: `${(marker.frameIndex / Math.max(replayCount - 1, 1)) * 100}%` }}
                    onClick={() => {
                      setFrameIndex(marker.frameIndex);
                      setPlaying(false);
                    }}
                    title={`${marker.label}${marker.detail ? ` · ${marker.detail}` : ''}`}
                  />
                ))}
              </div>
              <input
                className={styles.timelineInput}
                type="range"
                aria-label="Replay frame"
                aria-valuetext={`Frame ${frameIndex + 1} of ${replayCount}, ${currentClock}`}
                min={0}
                max={Math.max(replayCount - 1, 0)}
                value={frameIndex}
                onChange={(event) => {
                  setFrameIndex(Number(event.target.value));
                  setPlaying(false);
                }}
              />
            </div>

            <div className={styles.controls} role="group" aria-label="Playback">
              <button type="button" className={styles.markerButton} aria-label="Prev Marker" disabled={!replayMarkers.length || replayMarkers[0].frameIndex >= frameIndex} onClick={() => jumpToMarker(-1)}>
                Prev<span className={styles.markerText}> Marker</span>
              </button>
              <button
                type="button"
                className={styles.markerButton}
                onClick={() => {
                  if (!playing && !replayLoading && frameIndex >= replayCount - 1) {
                    setFrameIndex(0);
                  }
                  setPlaying((current) => !current);
                }}
              >
                {playing ? 'Pause' : 'Play'}
              </button>
              <button type="button" className={styles.markerButton} aria-label="Next Marker" disabled={!replayMarkers.length || replayMarkers[replayMarkers.length - 1].frameIndex <= frameIndex} onClick={() => jumpToMarker(1)}>
                Next<span className={styles.markerText}> Marker</span>
              </button>
              <select className={styles.speedSelect} aria-label="Playback speed" value={playbackRate}
                onChange={event => setPlaybackRate(Number(event.target.value))}>
                {PLAYBACK_RATES.map(rate => <option key={rate} value={rate}>{rate}x</option>)}
              </select>
              {PLAYBACK_RATES.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  aria-pressed={playbackRate === rate}
                  className={`${styles.speedButton} ${playbackRate === rate ? styles.speedButtonActive : ''}`}
                  onClick={() => setPlaybackRate(rate)}
                >
                  {rate}x
                </button>
              ))}
            </div>

            <details className={styles.details}>
              <summary>Frame details &amp; markers ({replayMarkers.length})</summary>
              <div className={styles.frameStats}>
                <article className={styles.statCard}>
                  <span className={styles.label}>Position</span>
                  <strong className={styles.statValue}>{formatPosition(player?.position ?? 0)}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Lap</span>
                  <strong className={styles.statValue}>{player?.currentLapNum ?? '--'}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Speed</span>
                  <strong className={styles.statValue}>{player ? `${Math.round(player.speed ?? 0)} km/h` : '--'}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Safety Car</span>
                  <strong className={styles.statValue}>{formatSafetyCar(currentFrame?.pitwall.session?.safetyCar)}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Gap Ahead</span>
                  <strong className={styles.statValue}>{formatGap(player?.deltaToCarInFront)}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Gap Behind</span>
                  <strong className={styles.statValue}>{formatGap(behindGap)}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Best Lap</span>
                  <strong className={styles.statValue}>{player ? formatLapTime(player.bestLapTime) : '--:--.---'}</strong>
                </article>
                <article className={styles.statCard}>
                  <span className={styles.label}>Weather</span>
                  <strong className={styles.statValue}>{currentFrame?.pitwall.session?.weather ?? '--'}</strong>
                </article>
              </div>

              <div className={styles.sectionHeader}>
                <h3>Markers</h3>
                <span>{replayMarkers.length} captured</span>
              </div>
              <div className={styles.markers}>
                {replayMarkers.length === 0 ? (
                  <div className={styles.emptyState}>No SC, penalty, or battle markers were detected.</div>
                ) : (
                  replayMarkers.map((marker) => (
                    <button
                      key={marker.id}
                      type="button"
                      className={styles.markerButton}
                      onClick={() => {
                        setFrameIndex(marker.frameIndex);
                        setPlaying(false);
                      }}
                    >
                      <span className={styles.markerCopy}>
                        <strong>{marker.label}</strong>
                        <span className={styles.summaryMeta}>{marker.detail ?? 'Marker jump'}</span>
                      </span>
                      <span className={styles.markerMeta}>
                        {formatReplayClock(replayStart, marker.timestamp)}
                        {activeMarkerIds.has(marker.id) ? ' · Now' : ''}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </details>
          </>
        )}
      </section>
    </>
  );
}

interface ModalMessageProps {
  onClose: () => void;
  title: string;
  copy: string;
  tone?: 'default' | 'error';
  actions?: ReactNode;
}

function ModalMessage({ onClose, title, copy, tone = 'default', actions }: ModalMessageProps) {
  return (
    <ModalDialog className={styles.modalShell} label={title} onDismiss={onClose}>
      <section className={`${styles.modalCard} ${tone === 'error' ? styles.modalCardError : ''}`}>
        <span className={styles.eyebrow}>Archive Detail</span>
        <h3 className={styles.modalTitle}>{title}</h3>
        <p className={styles.subtitle}>{copy}</p>
        <div className={styles.modalActions}>
          {actions ?? <button type="button" className={styles.closeButton} onClick={onClose}>Cancel</button>}
        </div>
      </section>
    </ModalDialog>
  );
}

function formatStorageMode(mode: DataStorageMode): string {
  if (mode === 'advanced') {
    return 'Advanced';
  }
  if (mode === 'summary') {
    return 'Summary';
  }
  return 'Result Only';
}

function formatOpenMode(mode: RaceArchiveOpenMode): string {
  if (mode === 'replay') {
    return 'Replay';
  }
  if (mode === 'summary') {
    return 'Summary';
  }
  return 'Result';
}

function getOpenModeClass(mode: RaceArchiveOpenMode): string {
  if (mode === 'replay') {
    return styles.chipReplay;
  }
  if (mode === 'summary') {
    return styles.chipSummary;
  }
  return styles.chipResult;
}

function formatSafetyCar(value?: string): string {
  if (!value || value === 'none') {
    return 'Green';
  }
  if (value === 'full') {
    return 'SC';
  }
  if (value === 'virtual') {
    return 'VSC';
  }
  if (value === 'virtual_ending' || value === 'virtual_standing') {
    return 'VSC End';
  }
  return value;
}

function formatGap(value?: number | null): string {
  if (!value || value <= 0) {
    return '--';
  }
  return `+${(value / 1000).toFixed(3)}s`;
}

function getMarkerClass(type: ReplayMarker['type']): string {
  if (type === 'penalty') {
    return styles.markerDotPenalty;
  }
  if (type === 'battle') {
    return styles.markerDotBattle;
  }
  return styles.markerDotSafety;
}
