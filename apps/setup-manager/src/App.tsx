import { Component, memo, useState, useEffect, type ReactNode } from 'react';
import { DriverPack } from './DriverPack';
import { Button, Hint, Modal, Notice, Panel } from './ui';

interface SenderStorageInfo {
  selected: string | null;
  effective: string;
  usingCustom: boolean;
}

interface OverlayHotkeySyncResult {
  hotkeys: {
    radar?: string;
    weather?: string;
    strategy?: string;
    radio?: string;
  };
  errors: string[];
  registered: {
    radar: boolean;
    weather: boolean;
    strategy: boolean;
    radio?: boolean;
  };
}

declare global {
  interface Window {
    electronAPI?: {
      platform: string;
      onUpdateStatus?: (cb: (data: UpdateStatus) => void) => (() => void) | void;
      getUpdateStatus?: () => Promise<UpdateStatus | null>;
      installUpdate?: () => void;
      getSetting?: <T = unknown>(key: string) => Promise<T | null>;
      setSetting?: (key: string, value: unknown) => Promise<void>;
      getAllSettings?: () => Promise<Record<string, unknown>>;
      getOverlayHotkeys?: () => Promise<Record<string, string> | null>;
      setOverlayHotkeys?: (hotkeys: OverlayHotkeySyncResult['hotkeys']) => Promise<OverlayHotkeySyncResult>;
      getSenderStorageInfo?: () => Promise<SenderStorageInfo>;
      selectDirectory?: (defaultPath?: string) => Promise<string | null>;
      restartSender?: () => Promise<void>;
      onOpenSenderUdpSettings?: (cb: () => void) => () => void;
      getIntercomBridgeToken?: () => Promise<string>;
    };
  }
}

interface UpdateStatus {
  status: 'available' | 'downloading' | 'ready' | 'error' | 'mandatory' | 'unavailable';
  phase?: 'downloading' | 'installing';
  version?: string;
  percent?: number;
  releasesUrl?: string;
}

const RELEASES_URL = 'https://github.com/kangmomin/frc.engineer-deploy/releases';

function useUpdateStatus() {
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let current = true;
    const unsubscribe = window.electronAPI?.onUpdateStatus?.(setUpdate);
    // Keep a more recent event if it arrived before the initial read.
    void window.electronAPI?.getUpdateStatus?.()
      .then((data) => {
        if (current && data) setUpdate((prev) => prev ?? data);
      })
      .catch(() => {});
    return () => {
      current = false;
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, []);
  return update;
}

function UpdateBanner({ update }: { update: UpdateStatus | null }) {
  const [dismissed, setDismissed] = useState<UpdateStatus | null>(null);
  if (!update) return null;

  // Only one blocking dialog is mounted. The mandatory update takes priority.
  if (update.status === 'mandatory') {
    const installing = update.phase === 'installing';
    const percent = installing ? 100 : update.percent || 0;
    return (
      <Modal label="필수 업데이트">
        <Panel title="필수 업데이트" detail="Mandatory Update">
          <Hint>
            {installing
              ? '설치를 시작합니다. 앱이 곧 자동으로 재시작됩니다.'
              : `새 버전 v${update.version} 을 내려받는 중입니다. 완료되면 자동으로 설치·재시작됩니다.`}
          </Hint>
          <div>
            <div style={{ height: 5, borderRadius: 999, background: 'var(--barbase)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${percent}%`, background: 'var(--acc)', transition: 'width 0.3s' }} />
            </div>
            <div style={{ marginTop: 8, fontSize: 12, color: 'var(--t2)', fontFamily: 'var(--font-mono)', fontWeight: 700 }}>
              {installing ? '설치 준비 중...' : `${percent}%`}
            </div>
          </div>
          <Hint>
            진행되지 않으면{' '}
            <a href={update.releasesUrl || RELEASES_URL} target="_blank" rel="noopener noreferrer">
              릴리스 페이지
            </a>
            에서 직접 내려받아 설치할 수 있습니다.
          </Hint>
        </Panel>
      </Modal>
    );
  }

  if (update.status === 'downloading') {
    return (
      <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, height: 3, background: 'var(--barbase)', zIndex: 10000 }}>
        <div style={{ height: '100%', width: `${update.percent || 0}%`, background: 'var(--acc)', transition: 'width 0.3s' }} />
      </div>
    );
  }

  if (update.status === 'ready') {
    return (
      <BottomBar>
        <Notice
          tone="info"
          title={`v${update.version} 업데이트 준비 완료`}
          action={<Button size="sm" onClick={() => window.electronAPI?.installUpdate?.()}>재시작</Button>}
        />
      </BottomBar>
    );
  }

  // 강제 업데이트 실패 — 게이트는 해제되고(fail-open) 수동 설치 안내만 남는다
  if (update.status === 'error' && dismissed !== update) {
    return (
      <BottomBar>
        <Notice
          tone="error"
          title={`업데이트 설치 실패${update.version ? ` (v${update.version})` : ''}`}
          action={
            <span style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              <a href={update.releasesUrl || RELEASES_URL} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, fontWeight: 600 }}>
                다운로드
              </a>
              <Button size="sm" variant="ghost" onClick={() => setDismissed(update)}>
                닫기
              </Button>
            </span>
          }
        >
          수동으로 내려받아 주세요
        </Notice>
      </BottomBar>
    );
  }

  return null;
}

function BottomBar({ children }: { children: ReactNode }) {
  return (
    <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 10000, padding: '8px 16px', background: 'var(--rail)', borderTop: '1px solid var(--line)', boxShadow: '0 -6px 18px rgba(0, 0, 0, 0.06)' }}>
      {children}
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, fontSize: 13, background: 'var(--bg)', height: '100%', overflow: 'auto' }}>
          <h2 style={{ color: 'var(--negRed)', fontSize: 20, fontWeight: 800, margin: '0 0 16px' }}>Runtime Error</h2>
          <pre style={{ whiteSpace: 'pre-wrap', color: 'var(--t1)', fontFamily: 'var(--font-mono)' }}>{this.state.error.message}</pre>
          <pre style={{ whiteSpace: 'pre-wrap', color: 'var(--t3)', marginTop: 8, fontSize: 11, fontFamily: 'var(--font-mono)' }}>{this.state.error.stack}</pre>
        </div>
      );
    }
    return this.props.children;
  }
}

const Driver = memo(DriverPack);

export default function App() {
  const update = useUpdateStatus();
  return (
    <>
      <ErrorBoundary>
        <Driver updating={update?.status === 'mandatory'} />
      </ErrorBoundary>
      {/* 본체가 죽어도 강제 업데이트 게이트는 살아 있어야 한다 — 경계 밖에 둔다 */}
      <UpdateBanner update={update} />
    </>
  );
}
