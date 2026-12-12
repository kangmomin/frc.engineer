import { formatTimeLeft } from '../utils/formatters';
import type { LapCounter } from './broadcast/derive/fieldDerivations';
import layout from './TelemetryLayout.module.css';

export function SessionProgress({ lap }: { lap: LapCounter }) {
  const showTotal = lap.totalLaps > 0;
  const progress = lap.clock ? lap.clock.elapsedPct : showTotal ? lap.progressPct : undefined;
  return (
    <div className={layout.clock}>
      <div className={layout.counter}>
        <span>{lap.clock ? 'Time left' : 'Lap'}</span>
        <strong>{lap.clock ? formatTimeLeft(lap.clock.seconds) : lap.displayLap || '–'}</strong>
        {showTotal && (
          <>
            <b>/ {lap.totalLaps}</b>
            <span>{lap.toGo} to go</span>
          </>
        )}
      </div>
      {progress != null && (
        <div className={layout.progress} aria-hidden="true">
          <div style={{ width: `${progress}%` }} />
        </div>
      )}
    </div>
  );
}
