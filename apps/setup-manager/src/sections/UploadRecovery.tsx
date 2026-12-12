import { useEffect, useRef, useState } from "react";

import { Button, Check, Field, Hint, Notice, Panel, Select } from "../ui";

interface PendingRace {
  id: string;
  savedAtLocal: string;
  trackName: string;
  sessionType: string;
  playerName: string;
  unassigned: boolean;
  confirmation: string;
}

interface Review {
  accountName: string;
  items: PendingRace[];
}

const groups = [
  { unassigned: true, label: "소유 정보가 없는 기록" },
  { unassigned: false, label: "내 계정의 미전송 기록" },
];

export function UploadRecovery({ endpoint }: { endpoint: string }) {
  const [review, setReview] = useState<Review | null>(null);
  const [id, select] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);
  const race = review?.items.find(item => item.id === id);
  useEffect(() => () => request.current?.abort(), []);

  async function run(item?: PendingRace) {
    if (request.current || (item && !confirmed)) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setNotice("");
    setConfirmed(false);
    const timeout = setTimeout(() => controller.abort(), 45_000);
    try {
      const url = item ? `/api/races/${encodeURIComponent(item.id)}/upload` : "/api/upload/pending";
      const response = await fetch(endpoint + url, {
        signal: controller.signal,
        cache: "no-store",
        ...(item && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ confirmation: item.confirmation }),
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data) {
        setError(data?.error || "기록을 확인할 수 없습니다. 연결 후 다시 조회해 주세요.");
        setReview(null);
      } else if (item && data.raceId) {
        setNotice(data.duplicate ? "이미 저장된 경기입니다. 기존 기록을 확인했습니다." : "선택한 경기를 업로드했습니다.");
        setReview(current => current && { ...current, items: current.items.filter(entry => entry.id !== item.id) });
      } else if (!item && data.accountName && Array.isArray(data.items)) {
        setReview(data);
      } else {
        setReview(null);
        setError("응답을 확인할 수 없습니다. 목록을 다시 조회해 주세요.");
      }
    } catch {
      setReview(null);
      setError("연결이 끊어졌습니다. 다시 조회해 전송 상태를 확인해 주세요.");
    } finally {
      clearTimeout(timeout);
      request.current = null;
      select("");
      setBusy(false);
    }
  }

  return (
    <Panel title="미전송 경기" detail="소유 정보가 없는 예전 기록은 직접 선택한 경우에만 업로드합니다.">
      <div>
        <Button variant="ghost" busy={busy} disabled={busy} onClick={() => void run()}>
          {review ? "목록 새로고침" : "미전송 기록 확인"}
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {review && (review.items.length ? (
        <>
          <Field label={`${review.accountName} 계정으로 전송할 경기`}>
            <Select disabled={busy} value={id} onChange={event => { select(event.target.value); setConfirmed(false); setNotice(""); }}>
              <option value="">기록 선택</option>
              {groups.map(group => {
                const matches = review.items.filter(entry => entry.unassigned === group.unassigned);
                return matches.length > 0 && (
                  <optgroup key={group.label} label={group.label}>
                    {matches.map(entry => (
                      <option value={entry.id} key={entry.id}>
                        {entry.savedAtLocal} · {entry.trackName} · {entry.sessionType} · {entry.playerName}
                      </option>
                    ))}
                  </optgroup>
                );
              })}
            </Select>
          </Field>
          {race && (
            <>
              <div role="status" style={{ overflowWrap: "anywhere", lineHeight: 1.5 }}>
                {race.savedAtLocal} · {race.trackName} · {race.sessionType} · {race.playerName}
              </div>
              <Hint>랩·셋업·사고 클립 등 이 경기의 수집 데이터가 포함됩니다.</Hint>
              <Check checked={confirmed} onChange={setConfirmed} disabled={busy}>
                본인 기록임을 확인했으며 {review.accountName} 계정으로 업로드합니다.
              </Check>
              <div>
                <Button disabled={!confirmed || busy} busy={busy} onClick={() => void run(race)}>
                  {race.unassigned ? "선택한 경기 가져오기" : "전송 다시 시도"}
                </Button>
              </div>
            </>
          )}
        </>
      ) : <Hint>{review.accountName} 계정에서 가져올 수 있는 기록이 없습니다.</Hint>)}
    </Panel>
  );
}
