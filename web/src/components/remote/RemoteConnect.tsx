import { useState, useRef, useCallback, useEffect } from 'react';
import type { ConnectionState } from '../../types/telemetry';
import { isConnectionFailure, isConnectionPending } from '../../utils/connectionStatus';
import styles from './RemoteConnect.module.css';

interface RemoteConnectOptions {
  signalingUrl: string;
  roomId: string;
  password: string;
}

interface RemoteConnectProps {
  onConnect: (options: RemoteConnectOptions) => void;
  connectionState: ConnectionState;
  onCancel?: () => void;
  cancelLabel?: string;
  title?: string;
  subtitle?: string;
  initialSignalingUrl?: string;
  initialRoomId?: string;
  initialRoomCode?: string;
  initialPassword?: string;
}

interface RoomListItem {
  roomId: string;
  roomCode: string;
  roomName: string;
  requiresPassword: boolean;
  engineerCount: number;
}

function getDefaultSignalingUrl(): string {
  return import.meta.env.VITE_SIGNALING_URL || '';
}

function getRoomsEndpoint(signalingUrl: string): string {
  const url = new URL(signalingUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/api/rooms';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function RemoteConnect(props: RemoteConnectProps) {
  // A replacement invitation is a different credential scope.
  const identity = JSON.stringify([props.initialSignalingUrl, props.initialRoomId, props.initialRoomCode]);
  return <RoomPicker key={identity} {...props} />;
}

function RoomPicker({
  onConnect,
  connectionState,
  onCancel,
  cancelLabel = 'Back',
  title = 'Remote Connect',
  subtitle = 'Choose a sender room and enter its password to join the live telemetry stream.',
  initialSignalingUrl = '',
  initialRoomId = '',
  initialRoomCode = '',
  initialPassword = '',
}: RemoteConnectProps) {
  const [signalingUrl, setSignalingUrl] = useState(initialSignalingUrl || getDefaultSignalingUrl);
  const [rooms, setRooms] = useState<RoomListItem[]>([]);
  const [selection, setSelection] = useState({
    roomId: initialRoomId,
    code: initialRoomCode,
    password: initialRoomId || initialRoomCode ? initialPassword : '',
    missing: false,
    autoSelect: !initialRoomId && !initialRoomCode,
  });
  const { roomId: selectedRoomId, password } = selection;
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [roomsError, setRoomsError] = useState('');
  const roomsRequestRef = useRef<AbortController | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  function changeServer(value: string) {
    roomsRequestRef.current?.abort();
    setSignalingUrl(value);
    setRooms([]);
    setSelection({ roomId: '', code: '', password: '', missing: false, autoSelect: false });
  }

  const fetchRooms = useCallback(async () => {
    roomsRequestRef.current?.abort();
    const controller = new AbortController();
    roomsRequestRef.current = controller;
    setRooms([]);
    setLoadingRooms(false);
    if (!signalingUrl) {
      setRoomsError('');
      return;
    }

    let endpoint = '';
    try {
      endpoint = getRoomsEndpoint(signalingUrl);
    } catch {
      setRoomsError('Invalid signaling URL.');
      return;
    }

    setLoadingRooms(true);
    setRoomsError('');
    try {
      const res = await fetch(endpoint, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const raw = await res.json();
      if (controller.signal.aborted) return;
      const data = Array.isArray(raw) ? (raw as RoomListItem[]) : [];
      setRooms(data);
      setSelection((current) => {
        const room = current.roomId
          ? data.find((item) => item.roomId === current.roomId)
          : current.code
            ? data.find((item) => item.roomCode === current.code)
            : current.autoSelect ? data[0] : undefined;
        if (!room) {
          if (!current.roomId && !current.code) return current;
          return { roomId: '', code: '', password: '', missing: true, autoSelect: false };
        }
        return {
          roomId: room.roomId,
          code: '',
          password: room.requiresPassword ? current.password : '',
          missing: false,
          autoSelect: false,
        };
      });
    } catch {
      if (controller.signal.aborted) return;
      setRooms([]);
      setRoomsError('Failed to load room list from signaling server.');
    } finally {
      if (!controller.signal.aborted) setLoadingRooms(false);
    }
  }, [signalingUrl]);

  useEffect(() => {
    void fetchRooms();
    return () => roomsRequestRef.current?.abort();
  }, [fetchRooms]);

  useEffect(() => {
    if (selectedRoomId && rooms.some((room) => room.roomId === selectedRoomId && room.requiresPassword)) {
      passwordRef.current?.focus();
    }
  }, [rooms, selectedRoomId]);

  const selectedRoom = rooms.find((room) => room.roomId === selectedRoomId) ?? null;
  const isConnecting = isConnectionPending(connectionState);
  const isReady = !loadingRooms && !!selectedRoom && (!selectedRoom.requiresPassword || password.length > 0) && signalingUrl.length > 0;

  const handleSubmit = useCallback(() => {
    if (!isReady || isConnecting || !selectedRoom) return;
    onConnect({
      signalingUrl,
      roomId: selectedRoom.roomId,
      password: selectedRoom.requiresPassword ? password : '',
    });
  }, [isReady, isConnecting, onConnect, password, selectedRoom, signalingUrl]);

  return (
    <div className={styles.container}>
      <div className={styles.card}>
        <h1 className={styles.title}>{title}</h1>
        <p className={styles.subtitle}>{subtitle}</p>

        <div className={styles.urlField}>
          <label className={styles.urlLabel} htmlFor="signaling-server">Signaling Server</label>
          <div className={styles.urlRow}>
            <input
              type="text"
              id="signaling-server"
              value={signalingUrl}
              onChange={(e) => changeServer(e.target.value)}
              placeholder="wss://your-signaling-server.example/ws"
              className={styles.urlInput}
              disabled={isConnecting}
            />
            <button
              type="button"
              className={styles.refreshButton}
              onClick={() => void fetchRooms()}
              disabled={isConnecting || loadingRooms}
            >
              {loadingRooms ? '...' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className={styles.roomSection}>
          <div className={styles.roomHeader}>
            <span className={styles.urlLabel}>Available Rooms</span>
            <span className={styles.roomCount}>{rooms.length}</span>
          </div>
          <div className={styles.roomList}>
            {loadingRooms && rooms.length === 0 ? (
              <div className={styles.roomEmpty}>Loading active rooms...</div>
            ) : rooms.length === 0 ? (
              <div className={styles.roomEmpty}>No active sender rooms found.</div>
            ) : (
              rooms.map((room) => {
                const selected = room.roomId === selectedRoomId;
                return (
                  <button
                    key={room.roomId}
                    type="button"
                    className={`${styles.roomItem} ${selected ? styles.roomItemActive : ''}`}
                    aria-pressed={selected}
                    onClick={() => {
                      if (selected) return;
                      setSelection({ roomId: room.roomId, code: '', password: '', missing: false, autoSelect: false });
                    }}
                    disabled={isConnecting}
                  >
                    <div>
                      <strong>{room.roomName}</strong>
                      <span>{room.roomCode}</span>
                    </div>
                    <div className={styles.roomMeta}>
                      <span>{room.engineerCount} ENG</span>
                      <span>{room.requiresPassword ? 'LOCKED' : 'OPEN'}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {selection.missing && (
          <p role="status" className={styles.error}>The selected room is no longer available. Choose another room to continue.</p>
        )}

        {selectedRoom && (
          <form className={styles.fieldStack} onSubmit={(e) => { e.preventDefault(); handleSubmit(); }} autoComplete="off">
            <label className={styles.urlLabel} htmlFor={selectedRoom.requiresPassword ? "room-password" : undefined}>
              {selectedRoom.requiresPassword ? 'Room Password' : 'Access'}
            </label>
            {selectedRoom.requiresPassword ? (
              <input
                ref={passwordRef}
                id="room-password"
                type="password"
                value={password}
                onChange={(e) => setSelection({ ...selection, password: e.target.value })}
                placeholder={`Password for ${selectedRoom.roomName}`}
                className={styles.urlInput}
                disabled={isConnecting}
              />
            ) : (
              <div className={styles.roomOpenHint}>This room is open. No password required.</div>
            )}
          </form>
        )}

        <div className={styles.actions}>
          {onCancel && (
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={onCancel}
              disabled={isConnecting}
            >
              {cancelLabel}
            </button>
          )}
          <button
            className={styles.connectButton}
            onClick={handleSubmit}
            disabled={!isReady || isConnecting}
          >
            {isConnecting ? 'Connecting...' : 'Join Room'}
          </button>
        </div>

        {(roomsError || isConnectionFailure(connectionState)) && (
          <p role="alert" className={styles.error}>{roomsError || 'Connection failed. Check the room password and signaling server.'}</p>
        )}
      </div>
    </div>
  );
}
