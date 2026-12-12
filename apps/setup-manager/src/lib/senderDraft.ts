import type { SenderConfigDraft, SenderConfigResponse } from "./senderTypes";

function validPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 65535;
}

export function parseSenderPort(text: string): number | null {
  const value = text.trim();
  return /^\d+$/.test(value) && validPort(Number(value)) ? Number(value) : null;
}

// PUT replaces these fields together. A partial GET must never become a writable form.
export function readSenderDraft(data: SenderConfigResponse | null): SenderConfigDraft {
  if (
    !data || !validPort(data.udpPort) ||
    typeof data.saveFiles !== "boolean" || typeof data.trackRecording !== "boolean" ||
    (data.dataStorageMode !== "advanced" && data.dataStorageMode !== "summary" && data.dataStorageMode !== "resultOnly") ||
    typeof data.roomName !== "string" || typeof data.roomPassword !== "string" ||
    !Array.isArray(data.forwardTargets) ||
    data.forwardTargets.some((target) =>
      !target || typeof target.host !== "string" || !validPort(target.port) || typeof target.enabled !== "boolean")
  ) {
    throw new Error("Sender returned incomplete settings.");
  }
  return {
    udpPort: String(data.udpPort),
    saveFiles: data.saveFiles,
    dataStorageMode: data.dataStorageMode,
    trackRecording: data.trackRecording,
    roomName: data.roomName,
    roomPassword: data.roomPassword,
    forwardTargets: data.forwardTargets.map(({ host, port, enabled }) => ({ host, port: String(port), enabled })),
  };
}

export interface SenderSettingsSnapshot {
  scope: string;
  baseline: SenderConfigDraft;
  draft: SenderConfigDraft;
}

// Keep local edits across a restart, but take untouched fields from the new GET.
// A different sender or storage folder owns its own room credentials and targets.
export function refreshSenderDraft(
  scope: string,
  baseline: SenderConfigDraft,
  previous?: SenderSettingsSnapshot | null,
): SenderSettingsSnapshot {
  const draft = { ...baseline };
  if (previous?.scope === scope) {
    for (const key of Object.keys(baseline) as Array<keyof SenderConfigDraft>) {
      if (JSON.stringify(previous.baseline[key]) !== JSON.stringify(previous.draft[key])) {
        Object.assign(draft, { [key]: previous.draft[key] });
      }
    }
  }
  return { scope, baseline, draft };
}
