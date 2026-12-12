package rtc

import (
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"frc.engineer/internal/dto"
	"frc.engineer/internal/races"
	"github.com/pion/webrtc/v4"
)

func TestRaceResultBusyPeerIsIsolatedAndReceivesFinal(t *testing.T) {
	slow, _, slowIn := openTestDataChannelPair(t)
	fast, _, fastIn := openTestDataChannelPair(t)
	meta := &peerMeta{}
	pm := &PeerManager{
		channels: map[string]*webrtc.DataChannel{"slow": slow, "fast": fast},
		peerMeta: map[string]*peerMeta{"slow": meta, "fast": {}},
		logger:   slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	b := NewDataChannelBroadcaster(pm)
	const uid = uint64(18446744073709551613)
	b.ObserveSession(uid)
	result := func(id uint64, trigger string) {
		summary := races.BuildSummary(id, &dto.PitwallState{Drivers: []dto.DriverInfo{{ResultStatus: 3, Position: 1}}}, races.NotificationCounts{}, nil, &dto.RaceDetailInput{FinalizeTrigger: trigger}, time.Now())
		b.BroadcastRaceResult(summary)
	}
	expect := func(in <-chan string, want string) {
		t.Helper()
		select {
		case payload := <-in:
			var msg struct {
				Type string            `json:"type"`
				Data races.RaceSummary `json:"data"`
			}
			if err := dto.MsgpackUnmarshal([]byte(payload), &msg); err != nil {
				t.Fatal(err)
			}
			if msg.Type != dto.MessageTypeRaceResult || msg.Data.SessionKey != "18446744073709551613" || msg.Data.Detail == nil || msg.Data.Detail.FinalizeTrigger != want {
				t.Fatalf("wrong delivery %+v", msg)
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("result %s missing", want)
		}
	}
	meta.reliableSendMu.Lock()
	var unlock sync.Once
	defer unlock.Do(meta.reliableSendMu.Unlock)
	result(uid, "CHQF")
	expect(fastIn, "CHQF")
	result(uid, "SEND")
	expect(fastIn, "SEND")
	result(uid, "RCWN") // late provisional
	select {
	case <-slowIn:
		t.Fatal("send ignored channel lock")
	case <-time.After(20 * time.Millisecond):
	}
	unlock.Do(meta.reliableSendMu.Unlock)
	expect(slowIn, "SEND")
	select {
	case <-fastIn:
		t.Fatal("stale result sent")
	case <-slowIn:
		t.Fatal("duplicate result sent")
	case <-time.After(50 * time.Millisecond):
	}
}

func TestResultSessionSwitchCancelsBlockedWrite(t *testing.T) {
	ch, _, in := openTestDataChannelPair(t)
	meta := &peerMeta{}
	pm := &PeerManager{channels: map[string]*webrtc.DataChannel{"viewer": ch}, peerMeta: map[string]*peerMeta{"viewer": meta}, logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	b := NewDataChannelBroadcaster(pm)
	meta.reliableSendMu.Lock()
	b.ObserveSession(101)
	pm.queueRaceResult(101, true, []byte("previous"))
	b.ObserveSession(102)
	pm.queueRaceResult(101, true, []byte("late previous"))
	pm.queueRaceResult(102, true, []byte("next"))
	meta.reliableSendMu.Unlock()
	select {
	case got := <-in:
		if got != "next" {
			t.Fatalf("stale result %q", got)
		}
	case <-time.After(time.Second):
		t.Fatal("no result")
	}
}
