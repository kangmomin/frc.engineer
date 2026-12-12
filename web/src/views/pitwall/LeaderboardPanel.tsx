import { useState } from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { formatPenaltyEntry, summarizePenalties } from '../../constants/penalties';
import { PanelTitle, TeamLogo } from '../../ui';
import type { CornerMark } from '../../ui/TrackStrip.derive';
import { COL_ALIGN, COL_ORDER, MAX_COL_WIDTH, MIN_COL_WIDTH, columnHeadLabel, type ColumnKey, type WidthKey } from './columns';
import type { LeaderRow } from './derive/leaderboardRows';
import { TrackPositionStrip } from './TrackPositionStrip';
import styles from './PitWallView.module.css';
import type { PenaltyLogEntry } from '../../types/telemetry';

const RESIZE_STEP_PX = 10;

const headLabel: React.CSSProperties = {
  fontSize: 10,
  letterSpacing: '.1em',
  color: 'var(--text-muted)',
  textTransform: 'uppercase',
};

const raceFont: React.CSSProperties = { fontFamily: 'var(--font-racing)', fontWeight: 700 };

interface PenaltyPopover {
  index: number;
  name: string;
  entries: PenaltyLogEntry[];
  x: number;
  y: number;
  above: boolean;
}

export interface LeaderboardPanelProps {
  rows: LeaderRow[];
  cols: Record<ColumnKey, boolean>;
  colW: Record<WidthKey, number>;
  is2026: boolean;
  detail: string;
  /** 상단 현 위치 스트립. null이면 미표시(트랙 길이/거리 결측 degrade). */
  trackPos: { code: string; pct: number; sector: number | null; nextCornerText: string | null } | null;
  /** 실측 코너 마커 (trackId/trackLength 기준 메모이즈). null = 데이터 없는 트랙. */
  cornerMarks: CornerMark[] | null;
  /** 상세 모달이 열린 드라이버 index (rowBg 강조용). null=닫힘. */
  openDriverIndex: number | null;
  onOpenDriver: (index: number, triggerEl: HTMLElement) => void;
  onResizeStart: (key: WidthKey, e: React.PointerEvent<HTMLDivElement>) => void;
  onNudgeWidth: (key: WidthKey, delta: number) => void;
}

/** 목업 리더보드 섹션의 가변 컬럼 레이아웃을 실데이터(LeaderRow)로 렌더하는 순수 컴포넌트. */
export function LeaderboardPanel({ rows, cols, colW, is2026, detail, trackPos, cornerMarks, openDriverIndex, onOpenDriver, onResizeStart, onNudgeWidth }: LeaderboardPanelProps) {
  const compact = useMediaQuery('(max-width: 679px)');
  const active = (compact ? compactColumns : COL_ORDER).filter((k) => cols[k]);
  // All-fixed tracks so a resize handle follows the cursor (was minmax(…,1.1fr)),
  // + a trailing flex spacer so row backgrounds/borders span the panel and there's
  // no dead gap when the columns are narrower than the panel.
  const driverWidth = compact ? 86 : colW.driver;
  const abbreviated = driverWidth < 165;
  const showTeam = abbreviated ? driverWidth >= 110 : driverWidth >= 230;
  const widths = [compact ? 25 : 38, driverWidth, ...active.map((k) => colW[k])];
  const gridTemplate = widths.map((n) => n + 'px').join(' ') + ' minmax(0,1fr)';
  // Include the row padding, team stripe and a scrollbar. One horizontal scroll
  // container keeps the header aligned with every vertically scrolling row.
  const minWidth = widths.reduce((sum, n) => sum + n + 9, 41);

  // Penalty hover/focus detail. Anchored via fixed positioning read from the cell
  // rect on enter; a row reorder (≈once per lap) leaves it briefly stale until the
  // next hover — acceptable for a tooltip. Cleared on leave/blur.
  const [penaltyPopover, setPenaltyPopover] = useState<PenaltyPopover | null>(null);

  function openPenaltyPopover(row: LeaderRow, el: HTMLElement) {
    if (row.penaltyLog.length === 0) return;
    const rect = el.getBoundingClientRect();
    const above = rect.top > window.innerHeight / 2;
    setPenaltyPopover({
      index: row.index,
      name: row.name,
      entries: row.penaltyLog,
      x: rect.left + rect.width / 2,
      y: above ? rect.top : rect.bottom,
      above,
    });
  }

  return (
    <section
      style={{
        flex: 1,
        minHeight: 0,
        background: 'var(--bg-panel)',
        border: '1px solid var(--bg-panel-border)',
        borderRadius: 'var(--radius-lg)',
        padding: compact ? 9 : 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        overflow: 'hidden',
      }}
    >
      <PanelTitle title="Cockpit Leaderboard" tone="primary" detail={detail} />
      {trackPos && (
        <TrackPositionStrip code={trackPos.code} pct={trackPos.pct} sector={trackPos.sector} cornerMarks={compact ? null : cornerMarks} nextCornerText={trackPos.nextCornerText} />
      )}
      {/* ARIA table 구조(FIX-6): 실 <table>이 아닌 CSS grid div이므로 role로 시맨틱을 부여한다.
          outer(role=table) → header row(role=row, table의 직계 자식) / body(role=rowgroup) →
          각 데이터 row(role=row). 순수 레이아웃용 중간 wrapper는 role="presentation"으로 밝혀
          required-owned-elements 체인이 깨지지 않게 한다. 행에는 aria-live를 절대 달지 않는다
          (리더보드는 랩마다 갱신되므로 매 변경을 읽어주면 스크린리더가 감당 못 한다). */}
      <div role="table" tabIndex={0} aria-label="Cockpit Leaderboard" style={{ flex: 1, minHeight: 0, overflowX: 'auto', overflowY: 'hidden' }}>
        <div role="presentation" style={{ minWidth, width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
          <div
            role="row"
            style={{
              flex: 'none',
              display: 'grid',
              gridTemplateColumns: gridTemplate,
              alignItems: 'center',
              gap: 9,
              padding: '0 10px 8px',
              borderLeft: '3px solid transparent',
              background: 'var(--bg-panel)',
              borderBottom: '1px solid var(--bg-panel-border)',
            }}
          >
            <span role="columnheader" style={headLabel}>Pos</span>
            <div role="columnheader" style={{ position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0 }}>
              <span style={{ ...headLabel, letterSpacing: '.08em' }}>Driver</span>
              {!compact && <ResizeHandle label="Driver" width={colW.driver} onResizeStart={(e) => onResizeStart('driver', e)} onNudge={(d) => onNudgeWidth('driver', d)} />}
            </div>
            {active.map((k) => (
              <div key={k} role="columnheader" style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: COL_ALIGN[k], minWidth: 0 }}>
                <span style={{ ...headLabel, letterSpacing: '.08em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {columnHeadLabel(k, is2026)}
                </span>
                <ResizeHandle label={columnHeadLabel(k, is2026)} width={colW[k]} onResizeStart={(e) => onResizeStart(k, e)} onNudge={(d) => onNudgeWidth(k, d)} />
              </div>
            ))}
            <span role="presentation" aria-hidden="true" />
          </div>
          <div role="rowgroup" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
            {rows.map((row) => (
              <div
                key={row.index}
                role="row"
                className={styles.timingRow}
                style={{
                  flex: 'none',
                  display: 'grid',
                  gridTemplateColumns: gridTemplate,
                  alignItems: 'center',
                  gap: 9,
                  // 모달이 열린 행은 뷰 상태로 강조(목업 953) — derive 순수성 유지를 위해 여기서 오버라이드.
                  background: row.index === openDriverIndex ? 'rgba(0,229,255,.22)' : row.rowBg,
                  borderLeft: `3px solid ${row.teamColor}`,
                }}
              >
                <span role="cell" style={{ ...raceFont, fontWeight: 800, fontSize: 15, color: row.posColor }}>{row.pos}</span>
                <div role="cell" style={{ minWidth: 0 }}>
                  <button
                    type="button" title={row.name}
                    aria-label={`Open ${row.name} detail`}
                    className={styles.driverButton} style={{ color: row.nameColor }}
                    onClick={(e) => onOpenDriver(row.index, e.currentTarget)}
                  >
                    {driverWidth >= 76 && <TeamLogo teamId={row.teamId} />}
                    <span className={styles.driverName}>{abbreviated ? row.code : row.name}</span>
                    {showTeam && <span className={styles.driverTeam}>{row.teamShort}</span>}
                    {row.aiShow && driverWidth >= 110 && <span className={styles.aiLabel}>AI</span>}
                    {driverWidth >= 68 && <span className={styles.driverArrow} aria-hidden="true">›</span>}
                  </button>
                </div>
                {compact && cols.gap && <GapCell row={row} />}
                {compact && cols.tyre && <TyreCell row={row} />}
                {cols.drs && (
                  <div role="cell" style={{ display: 'flex', justifyContent: 'center' }}>
                    <span title={row.drsTitle} aria-label={row.drsTitle} style={{ ...raceFont, fontWeight: 800, fontSize: 11, letterSpacing: '.04em', padding: '2px 8px', borderRadius: 4, background: row.drsBg, color: row.drsColor }}>
                      {row.drsLabel}
                    </span>
                  </div>
                )}
                {cols.ers && (
                  <div role="cell" style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                    <div style={{ flex: 1, height: 6, background: 'rgba(132,147,150,.2)', borderRadius: 3, overflow: 'hidden' }}>
                      <div style={{ height: '100%', width: row.ersW, background: row.ersColor }} />
                    </div>
                    <span style={{ ...raceFont, fontSize: 12, color: 'var(--text-secondary)', width: 30, textAlign: 'right' }}>{row.ersPct}</span>
                  </div>
                )}
                {!compact && cols.gap && <GapCell row={row} />}
                {cols.interval && <span role="cell" style={{ ...raceFont, fontSize: 13, color: 'var(--text-secondary)', textAlign: 'right' }}>{row.interval}</span>}
                {cols.lastLap && <span role="cell" style={{ ...raceFont, fontSize: 13, color: row.lastColor, textAlign: 'right' }}>{row.lastLap}</span>}
                {cols.bestLap && <span role="cell" style={{ ...raceFont, fontSize: 13, color: row.bestLapColor, textAlign: 'right' }}>{row.bestLap}</span>}
                {cols.fuel && <span role="cell" style={{ ...raceFont, fontSize: 13, color: row.fuelColor, textAlign: 'right' }}>{row.fuel}</span>}
                {cols.penalty && (
                  <div role="cell" style={{ display: 'flex', justifyContent: 'center' }}>
                    {row.penaltyLog.length > 0 ? (
                      <button
                        type="button"
                        aria-label={`${row.name} penalties: ${row.penaltyLog.length}. Show detail`}
                        onMouseEnter={(e) => openPenaltyPopover(row, e.currentTarget)}
                        onMouseLeave={() => setPenaltyPopover(null)}
                        onFocus={(e) => openPenaltyPopover(row, e.currentTarget)}
                        onBlur={() => setPenaltyPopover(null)}
                        style={{ ...raceFont, fontSize: 11, padding: '2px 7px', borderRadius: 4, background: row.penBg, color: row.penColor, border: 'none', cursor: 'pointer' }}
                      >
                        {row.penLabel}
                      </button>
                    ) : (
                      <span style={{ ...raceFont, fontSize: 11, padding: '2px 7px', borderRadius: 4, background: row.penBg, color: row.penColor }}>{row.penLabel}</span>
                    )}
                  </div>
                )}
                {!compact && cols.tyre && <TyreCell row={row} />}
                {cols.tyreWear && (
                  // 타이어 마모 4사분면 — 물리적 배치(앞=위 FL/FR, 뒤=아래 RL/RR). tireWear 순서 [FL,FR,RL,RR].
                  <div role="cell" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr', gap: 3 }}>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.wearFLc }}>FL {row.wearFL}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.wearFRc }}>FR {row.wearFR}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.wearRLc }}>RL {row.wearRL}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.wearRRc }}>RR {row.wearRR}</span>
                  </div>
                )}
                {cols.pit && (
                  <div role="cell" style={{ display: 'flex', justifyContent: 'center' }}>
                    <span style={{ ...raceFont, fontSize: 11, padding: '2px 7px', borderRadius: 4, background: row.pitBg, color: row.pitColor }}>{row.pitLabel}</span>
                  </div>
                )}
                {cols.vmax && <span role="cell" style={{ ...raceFont, fontSize: 13, color: 'var(--text-secondary)', textAlign: 'right' }}>{row.vmax}</span>}
                {cols.sector && (
                  <div role="cell" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 4 }}>
                    <span style={{ ...raceFont, fontSize: 11.5, color: row.s1c, textAlign: 'center' }}>{row.s1}</span>
                    <span style={{ ...raceFont, fontSize: 11.5, color: row.s2c, textAlign: 'center' }}>{row.s2}</span>
                    <span style={{ ...raceFont, fontSize: 11.5, color: row.s3c, textAlign: 'center' }}>{row.s3}</span>
                  </div>
                )}
                {cols.damage && (
                  <div role="cell" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gridTemplateRows: '1fr 1fr', gap: 3 }}>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.dmgFLc }}>FL {row.dmgFL}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.dmgFRc }}>FR {row.dmgFR}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.dmgRWc }}>RW {row.dmgRW}</span>
                    <span style={{ fontSize: 9.5, fontWeight: 600, textAlign: 'center', padding: '1px 0', borderRadius: 3, background: 'rgba(14,14,15,.5)', color: row.dmgOTHc }}>OT {row.dmgOTH}</span>
                  </div>
                )}
                <span role="presentation" aria-hidden="true" />
              </div>
            ))}
          </div>
        </div>
      </div>
      {penaltyPopover && <PenaltyDetailCard popover={penaltyPopover} />}
    </section>
  );
}

const compactColumns: ColumnKey[] = ['gap', 'tyre', ...COL_ORDER.filter((k) => k !== 'gap' && k !== 'tyre')];

function GapCell({ row }: { row: LeaderRow }) {
  return <span role="cell" style={{ ...raceFont, fontSize: 13, color: row.toYouColor, textAlign: 'right' }}>{row.toYou}</span>;
}

function TyreCell({ row }: { row: LeaderRow }) {
  return (
    // 순서: 현재 컴파운드 서클 → age → life → 스틴트 히스토리 dots(오래된→최근).
    <div role="cell" style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
      <span
        style={{
          flex: 'none',
          width: 22,
          height: 22,
          borderRadius: '50%',
          border: `2px solid ${row.compoundColor}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          // 틴트된 row(playerRow/leaderRow/teamRow) 배경 위에서도 균일한 대비를
          // 갖도록 damage 셀과 동일한 다크 칩 배경을 깐다(FIX-6, TYRE_COLORS 불변).
          background: 'rgba(14,14,15,.5)',
          ...raceFont,
          fontWeight: 800,
          fontSize: 11,
          color: row.compoundColor,
        }}
      >
        {row.compound}
      </span>
      <span style={{ ...raceFont, fontSize: 13, color: 'var(--text-primary)' }}>{row.age}</span>
      <span style={{ fontSize: 10.5, color: 'var(--text-muted)', letterSpacing: '.02em' }}>{row.tyreLife}</span>
      <div style={{ display: 'flex', gap: 2 }}>
        {row.stintDots.map((dot, i) => (
          <span
            key={i}
            title={`Stint ${i + 1}: ${dot.name}`}
            aria-label={`Stint ${i + 1}: ${dot.name}`}
            style={{ width: 7, height: 7, borderRadius: '50%', background: dot.color }}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * 페널티 셀 호버/포커스 시 뜨는 상세 카드. 상단에 전체 요약(건수·총 타임페널티·받은 랩),
 * 하단에 랩 오름차순 항목별 상세를 보여준다. 툴팁 성격이라 pointerEvents는 비활성.
 */
function PenaltyDetailCard({ popover }: { popover: PenaltyPopover }) {
  const summary = summarizePenalties(popover.entries);
  const sorted = [...popover.entries].sort((a, b) => a.lap - b.lap);
  return (
    <div
      role="tooltip"
      style={{
        position: 'fixed',
        left: popover.x,
        top: popover.y,
        transform: `translate(-50%, ${popover.above ? 'calc(-100% - 8px)' : '8px'})`,
        zIndex: 50,
        minWidth: 240,
        maxWidth: 360,
        background: 'var(--bg-panel)',
        border: '1px solid var(--bg-panel-border)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--shadow-panel)',
        padding: '10px 12px',
        pointerEvents: 'none',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
      }}
    >
      <div style={headLabel}>Penalties · {popover.name}</div>
      {/* 전체 요약: 건수 · 총 타임페널티 · 받은 랩 */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div style={{ ...raceFont, fontSize: 13, color: 'var(--text-primary)' }}>
          {summary.count} {summary.count === 1 ? 'penalty' : 'penalties'}
          {summary.totalSeconds > 0 ? ` · ${summary.totalSeconds}s total` : ''}
        </div>
        {summary.laps.length > 0 && (
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>Laps {summary.laps.join(', ')}</div>
        )}
      </div>
      <div style={{ height: 1, background: 'var(--bg-panel-border)' }} />
      {/* 항목별 상세 (랩 오름차순) */}
      {sorted.map((entry, i) => (
        <div key={i} style={{ fontSize: 11.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
          {formatPenaltyEntry(entry)}
        </div>
      ))}
    </div>
  );
}

interface ResizeHandleProps {
  label: string;
  width: number;
  onResizeStart: (e: React.PointerEvent<HTMLDivElement>) => void;
  onNudge: (delta: number) => void;
}

/** Vertical column-resize grip (pointer drag + ←/→ keyboard nudge). */
function ResizeHandle({ label, width, onResizeStart, onNudge }: ResizeHandleProps) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${label} column`}
      aria-valuenow={width}
      aria-valuemin={MIN_COL_WIDTH}
      aria-valuemax={MAX_COL_WIDTH}
      tabIndex={0}
      onPointerDown={onResizeStart}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onNudge(-RESIZE_STEP_PX);
        } else if (e.key === 'ArrowRight') {
          e.preventDefault();
          onNudge(RESIZE_STEP_PX);
        }
      }}
      title="Drag to resize column"
      style={{ position: 'absolute', right: -6, top: -4, bottom: -4, width: 11, cursor: 'col-resize', zIndex: 5, display: 'flex', justifyContent: 'center' }}
    >
      <span style={{ width: 2, background: 'rgba(132,147,150,.35)', borderRadius: 1 }} />
    </div>
  );
}
