import { useEffect, useRef, useState } from "react";

import { errorMessage, normalizeSenderUrl, writeStoredValue } from "../lib/senderApi";
import { parseSenderPort, readSenderDraft, refreshSenderDraft, type SenderSettingsSnapshot } from "../lib/senderDraft";
import type {
  SenderConfigConflictResponse,
  SenderConfigDraft,
  SenderConfigResponse,
  SenderForwardTargetDraft,
  SenderStorageInfo,
} from "../lib/senderTypes";

const SENDER_STORAGE_ROOT_KEY = "frc_sender_storage_root";

const EMPTY_SENDER_STORAGE_INFO: SenderStorageInfo = {
  selected: null,
  effective: "",
  usingCustom: false,
};

function normalizeSenderStorageInfo(source?: Partial<SenderStorageInfo> | null): SenderStorageInfo {
  const selected = typeof source?.selected === "string" && source.selected.trim() ? source.selected.trim() : null;
  const effective = typeof source?.effective === "string" && source.effective.trim() ? source.effective.trim() : selected ?? "";
  return {
    selected,
    effective,
    usingCustom: Boolean(selected),
  };
}

/** Sender 설정(/api/config)과 데스크톱 전용 저장 위치·재시작 제어. */
export function useSenderSettings(senderUrl: string, senderConnected: boolean) {
  const endpoint = normalizeSenderUrl(senderUrl);
  const [snapshot, setSnapshot] = useState<SenderSettingsSnapshot | null>(null);
  const [storageInfo, setStorageInfo] = useState<SenderStorageInfo>(EMPTY_SENDER_STORAGE_INFO);
  const [loadedEndpoint, setLoadedEndpoint] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [changingStorage, setChangingStorage] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [overwriteFilename, setOverwriteFilename] = useState("");
  const connection = useRef<AbortController | null>(null);
  const pendingSave = useRef(false);
  const ready = senderConnected && !changingStorage && loadedEndpoint === endpoint;
  const config = ready ? snapshot?.draft : undefined;
  const canEdit = Boolean(config) && !saving;
  const retry = () => setReload((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    connection.current = controller;
    setLoadedEndpoint(null);
    setLoadError(null);
    setOverwriteFilename("");
    let timer: number | undefined;
    let delay = 1000;

    const load = async () => {
      try {
        const storage = normalizeSenderStorageInfo(await window.electronAPI?.getSenderStorageInfo?.());
        if (signal.aborted) return;
        setStorageInfo(storage);
        if (!senderConnected || changingStorage) return;

        const response = await fetch(endpoint + "/api/config", {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) throw new Error("Failed to load sender settings.");
        const current = readSenderDraft(await response.json());
        if (signal.aborted) return;
        const scope = JSON.stringify([endpoint, storage.effective]);
        setSnapshot((previous) => refreshSenderDraft(scope, current, previous));
        setLoadedEndpoint(endpoint);
        setLoadError(null);
      } catch (cause) {
        if (signal.aborted) return;
        setLoadError(errorMessage(cause, "Failed to load sender settings."));
        timer = window.setTimeout(load, delay);
        delay = Math.min(delay * 2, 10000);
      }
    };
    if (!changingStorage) void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [endpoint, senderConnected, changingStorage, reload]);

  const update = (patch: Partial<SenderConfigDraft>) => {
    if (!canEdit || pendingSave.current) return;
    setNotice(null);
    setError(null);
    setOverwriteFilename("");
    setSnapshot((current) => current && { ...current, draft: { ...current.draft, ...patch } });
  };

  const setTrackRecording = (checked: boolean) => {
    update({ trackRecording: checked });
    if (!checked) setOverwriteFilename("");
  };

  const updateForwardTarget = (index: number, patch: Partial<SenderForwardTargetDraft>) => {
    if (config) update({ forwardTargets: config.forwardTargets.map((target, i) => i === index ? { ...target, ...patch } : target) });
  };

  const addForwardTarget = () => {
    if (config) update({ forwardTargets: [...config.forwardTargets, { host: "", port: "", enabled: true }] });
  };

  const removeForwardTarget = (index: number) => {
    if (config) update({ forwardTargets: config.forwardTargets.filter((_, i) => i !== index) });
  };

  const save = async () => {
    const signal = connection.current?.signal;
    if (!canEdit || !snapshot || !config || pendingSave.current || !signal || signal.aborted) return;
    pendingSave.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const udpPort = parseSenderPort(config.udpPort);
      if (udpPort === null) {
        throw new Error("UDP port must be between 1 and 65535.");
      }

      const nextForwardTargets = [];
      for (const target of config.forwardTargets) {
        const host = target.host.trim();
        const portText = target.port.trim();
        if (!host && !portText) {
          continue;
        }
        const port = parseSenderPort(portText);
        if (!host) {
          throw new Error("Forward target host is required.");
        }
        if (port === null) {
          throw new Error(`Forward target port for ${host} must be between 1 and 65535.`);
        }
        nextForwardTargets.push({ host, port, enabled: target.enabled });
      }

      // 오버레이 핫키는 Overlay 화면(/api/local-ops)이 관리한다 — 여기서는 보내지 않아 Sender가 기존 값을 유지한다.
      const response = await fetch(endpoint + "/api/config", {
        method: "PUT",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          udpPort,
          saveFiles: config.saveFiles,
          dataStorageMode: config.dataStorageMode,
          trackRecording: config.trackRecording,
          trackRecordingOverwriteApprovedFor: overwriteFilename,
          roomName: config.roomName,
          roomPassword: config.roomPassword,
          forwardTargets: nextForwardTargets,
        }),
      });
      const data = (await response.json().catch(() => null)) as SenderConfigResponse | SenderConfigConflictResponse | null;

      if (signal.aborted) return;
      if (!response.ok) {
        const conflict = data as SenderConfigConflictResponse | null;
        if (response.status === 409 && conflict?.requiresOverwriteConfirm) {
          setOverwriteFilename(conflict.currentTrack?.filename?.trim() ?? "");
          throw new Error(
            conflict.error || `Track data already exists for ${conflict.currentTrack?.name || "the current track"}. Save again to confirm overwrite.`,
          );
        }
        throw new Error((data as SenderConfigConflictResponse | null)?.error || "Failed to save sender settings.");
      }

      setSnapshot(refreshSenderDraft(snapshot.scope, readSenderDraft(data as SenderConfigResponse | null)));
      setOverwriteFilename("");
      setNotice("Sender settings saved.");
    } catch (saveError) {
      if (!signal.aborted) setError(errorMessage(saveError, "Failed to save sender settings."));
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  };

  const applyStorageRoot = async (nextRoot: string | null) => {
    if (pendingSave.current || changingStorage) return;
    if (!window.electronAPI?.setSetting) {
      setError("Storage location control is only available in the desktop app.");
      return;
    }

    const normalized = nextRoot?.trim() || "";
    const currentSelected = storageInfo.selected ?? "";
    if (normalized === currentSelected) {
      setNotice(normalized ? "Storage location is already using the selected folder." : "Sender is already using the default app folder.");
      setError(null);
      return;
    }

    setChangingStorage(true);
    setNotice(null);
    setError(null);
    try {
      await writeStoredValue(SENDER_STORAGE_ROOT_KEY, normalized);

      if (window.electronAPI?.restartSender) {
        await window.electronAPI.restartSender();
        setNotice(
          normalized
            ? "Storage location saved. Sender restart requested. Check the connection before recording."
            : "Default storage restored. Sender restart requested. Check the connection before recording.",
        );
      } else {
        setNotice(
          normalized
            ? "Storage location saved. Restart Minmo Driver Pack to start writing new logs/data to the selected folder."
            : "Storage location reset. Restart Minmo Driver Pack to apply the default app folder again.",
        );
      }
    } catch (storageError) {
      setError(errorMessage(storageError, "Failed to update sender storage location."));
    } finally {
      retry();
      setChangingStorage(false);
    }
  };

  const chooseStorageRoot = async () => {
    if (!window.electronAPI?.selectDirectory) {
      setError("Folder selection is only available in the desktop app.");
      return;
    }

    try {
      const selectedPath = await window.electronAPI.selectDirectory((storageInfo.selected ?? storageInfo.effective) || undefined);
      if (!selectedPath) {
        return;
      }
      await applyStorageRoot(selectedPath);
    } catch (selectError) {
      setError(errorMessage(selectError, "Failed to select a storage folder."));
    }
  };

  const restartSender = async () => {
    if (pendingSave.current || changingStorage) return;
    if (!window.electronAPI?.restartSender) {
      setError("Sender restart control is only available in the desktop app.");
      return;
    }

    setChangingStorage(true);
    setNotice(null);
    setError(null);
    try {
      await window.electronAPI.restartSender();
      setNotice("Sender restart requested. Check the connection before recording.");
    } catch (restartError) {
      setError(errorMessage(restartError, "Failed to restart sender."));
    } finally {
      retry();
      setChangingStorage(false);
    }
  };

  return {
    endpoint,
    config,
    storageInfo,
    loading: senderConnected && !ready,
    loadError,
    retry,
    canEdit,
    saving,
    changingStorage,
    notice,
    error,
    overwriteFilename,
    canRestart: Boolean(window.electronAPI?.restartSender),
    update,
    setTrackRecording,
    updateForwardTarget,
    addForwardTarget,
    removeForwardTarget,
    save,
    chooseStorageRoot,
    resetStorageRoot: () => applyStorageRoot(null),
    restartSender,
  };
}

export type SenderSettings = ReturnType<typeof useSenderSettings>;
