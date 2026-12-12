import { useEffect, useId, useRef, useState } from 'react';
import type { ShellControls } from './types';
import type { ViewId } from './viewNav';
import styles from './NavTabs.module.css';

/** 공통 헤더 nav — 각 뷰의 헤더 좌측에 임베드된다 (목업 구조). */

const TABS: ReadonlyArray<{ id: ViewId; label: string }> = [
  { id: 'pitwall', label: 'RACE' },
  { id: 'qualifying', label: 'QUALI' },
  { id: 'broadcast', label: 'WORLD FEED' },
];

export function NavTabs({ controls }: { controls: ShellControls }) {
  const { view: active, onNavigate, navDisabled: disabled } = controls;
  const [localOpen, setLocalOpen] = useState(false);
  const { open, setOpen } = controls.menu ?? { open: localOpen, setOpen: setLocalOpen };
  const group = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    // The first telemetry frame can replace the waiting screen under a user.
    if (document.activeElement === document.body) toggle.current?.focus({ preventScroll: true });
    const dismiss = (event: Event) => {
      if (!group.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open, setOpen]);

  return (
    <nav className={styles.tabs} aria-label="Telemetry views">
      <div className={styles.menu} ref={group} onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
          toggle.current?.focus();
        }
      }}>
        <button
          type="button"
          ref={toggle}
          id="pitwall-menu"
          className={styles.toggle}
          aria-label="Pitwall menu"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round">
            <path d="M2 4h16M2 10h16M2 16h16" />
          </svg>
        </button>
        {open && (
          <div id={id} role="group" aria-label="Pitwall actions" className={styles.dropdown}>
            {([
              ['Archive', controls.onOpenArchive],
              ['Setup Manager', controls.onOpenSetup],
              ['Change room', controls.onOpenRooms],
              ['Main Screen', controls.onGoHome],
            ] as const).map(([label, action]) => (
              <button key={label} type="button" onClick={() => {
                setOpen(false);
                toggle.current?.focus();
                action();
              }}>{label}</button>
            ))}
          </div>
        )}
      </div>
      {TABS.map((tab) => {
        const isActive = tab.id === active;
        const isDisabled = !isActive && Boolean(disabled?.[tab.id]);
        return (
          <button
            key={tab.id}
            type="button"
            className={`${styles.tab} ${isActive ? styles.active : ''}`.trim()}
            aria-current={isActive ? 'page' : undefined}
            onClick={() => {
              if (!isActive && !isDisabled) onNavigate(tab.id);
            }}
            disabled={isDisabled}
          >
            {tab.label}
          </button>
        );
      })}
    </nav>
  );
}
