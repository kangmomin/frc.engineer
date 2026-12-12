import type { liveInputStatus } from './useLiveInput';
import styles from './InputNotice.module.css';

export function InputNotice({ status }: { status: ReturnType<typeof liveInputStatus> }) {
  if (!status) return null;
  return (
    <div className={styles.notice} role="status">
      <strong>{status.reason}</strong>
      {status.seconds !== null && <span aria-live="off">Last lap data {status.seconds}s ago</span>}
      <span>Showing last readings · Live advice on hold</span>
    </div>
  );
}
