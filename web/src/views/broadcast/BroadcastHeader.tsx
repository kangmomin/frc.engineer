import { SessionProgress } from '../SessionProgress';
import type { LapCounter } from '../broadcast/derive/fieldDerivations';
import layout from '../TelemetryLayout.module.css';
import { NavTabs } from '../../shell/NavTabs';
import type { ShellControls } from '../../shell/types';
import type { StatusTone } from '../../utils/raceDisplay';
import styles from './BroadcastView.module.css';

const STATUS_COLOR: Record<StatusTone, string> = {
  green: 'var(--accent-lime)',
  formation: 'var(--accent)',
  safety: '#eab308',
  vsc: '#eab308',
  red: 'var(--accent-red)',
  info: 'var(--text-muted)',
};

export interface BroadcastHeaderProps {
  controls: ShellControls;
  gpTitle: string;
  gpSubtitle: string;
  lap: LapCounter;
  fastest: { code: string; time: string } | null;
  activeVersion: 25 | 26;
  status: { label: string; tone: StatusTone };
}

export function BroadcastHeader({ controls, gpTitle, gpSubtitle, lap, fastest, activeVersion, status }: BroadcastHeaderProps) {
  const statusColor = STATUS_COLOR[status.tone];
  return (
    <header className={layout.header}>
      {/* LEFT: nav + GP title */}
      <div className={layout.heading}>
        <NavTabs controls={controls} />
        <div className={layout.title}>
          <div style={{ fontFamily: 'var(--font-racing)', fontWeight: 800, fontSize: 16, letterSpacing: '0.02em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {gpTitle}
          </div>
          <div style={{ fontSize: 10.5, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>
            {gpSubtitle}
          </div>
        </div>
      </div>

      <SessionProgress lap={lap} />

      {/* RIGHT: fastest lap + version + status */}
      <div className={layout.info}>
        <div style={{ textAlign: 'right', lineHeight: 1.2 }}>
          <div style={{ fontSize: 9.5, letterSpacing: '0.14em', color: 'var(--sector-purple)', textTransform: 'uppercase' }}>Fastest Lap</div>
          <div style={{ fontFamily: 'var(--font-racing)', fontWeight: 800, fontSize: 14, color: 'var(--sector-purple)' }}>
            {fastest ? `${fastest.code} · ${fastest.time}` : '—'}
          </div>
        </div>
        <div className={layout.divider} style={{ width: 1, height: 30, background: 'var(--bg-panel-border)' }} />
        <div style={{ display: 'flex', gap: 3, background: 'rgba(14,14,15,.6)', border: '1px solid var(--bg-panel-border)', borderRadius: 'var(--radius-md)', padding: 3 }}>
          {([25, 26] as const).map((v) => (
            <span
              key={v}
              style={{
                fontFamily: 'var(--font-racing)',
                fontWeight: 700,
                fontSize: 10.5,
                letterSpacing: '0.05em',
                padding: '5px 9px',
                borderRadius: 'var(--radius-sm)',
                background: activeVersion === v ? 'var(--accent)' : 'transparent',
                color: activeVersion === v ? '#0c0c0d' : 'var(--text-muted)',
              }}
            >
              F1 {v}
            </span>
          ))}
        </div>
        {/* pill 배경은 tone 무관 중립 다크로 고정 — tone 색을 배경 틴트로 쓰면 red/info 텍스트
            대비가 WCAG AA(4.5:1) 미달. tone 은 dot·텍스트·보더로 전달한다. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', borderRadius: 'var(--radius-md)', background: 'rgba(14,14,15,.55)', border: `1px solid color-mix(in srgb, ${statusColor} 38%, transparent)` }}>
          <span className={styles.pulse} style={{ width: 9, height: 9, borderRadius: '50%', background: statusColor, boxShadow: `0 0 12px ${statusColor}` }} />
          <span style={{ fontFamily: 'var(--font-racing)', fontWeight: 700, fontSize: 12.5, letterSpacing: '0.1em', color: statusColor }}>{status.label}</span>
        </div>
      </div>
    </header>
  );
}
