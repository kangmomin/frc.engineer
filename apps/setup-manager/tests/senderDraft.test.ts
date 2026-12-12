import { describe, expect, it } from "vitest";

import { parseSenderPort, readSenderDraft, refreshSenderDraft } from "../src/lib/senderDraft";
import type { SenderConfigResponse } from "../src/lib/senderTypes";

const current: SenderConfigResponse = {
  udpPort: 58126, saveFiles: true, dataStorageMode: "advanced", trackRecording: true,
  roomName: "Race day", roomPassword: "test password",
  forwardTargets: [{ host: "127.0.0.1", port: 50123, enabled: false }],
};

describe("Sender settings", () => {
  it("never substitutes defaults for missing or malformed fields", () => {
    for (const key of Object.keys(current)) {
      expect(() => readSenderDraft({ ...current, [key]: undefined })).toThrow();
    }
    for (const data of [null, { forwardTargets: [{}] }, { dataStorageMode: "unknown" }, { udpPort: 0 }]) {
      expect(() => readSenderDraft(data ? { ...current, ...data } as SenderConfigResponse : null)).toThrow();
    }
    expect(readSenderDraft(current)).toEqual({
      ...current, udpPort: "58126", forwardTargets: [{ host: "127.0.0.1", port: "50123", enabled: false }],
    });
  });

  it("retains edits on reconnect, but reloads all unedited and reverted fields", () => {
    const before = refreshSenderDraft("storage-a", readSenderDraft(current));
    before.draft.roomName = "edited";
    const next = readSenderDraft({ ...current, udpPort: 50124, roomPassword: "changed", forwardTargets: [] });
    const reconnected = refreshSenderDraft("storage-a", next, before);
    expect(reconnected.draft).toEqual({ ...next, roomName: "edited" });
    reconnected.draft.roomName = next.roomName;
    expect(refreshSenderDraft("storage-a", { ...next, roomName: "new" }, reconnected).draft.roomName).toBe("new");
  });

  it("does not carry credentials or forward targets to a different storage folder", () => {
    const before = refreshSenderDraft("storage-a", readSenderDraft(current));
    before.draft.roomPassword = "edited";
    before.draft.forwardTargets = [{ host: "localhost", port: "50000", enabled: true }];
    const after = readSenderDraft({ ...current, roomPassword: "", forwardTargets: [] });
    expect(refreshSenderDraft("storage-b", after, before).draft).toEqual(after);
  });

  it("rejects truncated, fractional and out-of-range UDP ports", () => {
    for (const value of ["0", "65536", "123garbage", "2e3", "2.5", "-1", ""]) {
      expect(parseSenderPort(value)).toBeNull();
    }
    expect(parseSenderPort(" 65535 ")).toBe(65535);
  });
});
