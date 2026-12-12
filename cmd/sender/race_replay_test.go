package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"testing"

	"frc.engineer/internal/dto"
	"frc.engineer/internal/races"
)

func TestReplayCancellationStopsProductionReaderAndBatch(t *testing.T) {
	storage, err := races.NewFileStorage(t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	summary := &races.RaceSummary{ID: "cancel", Replay: &races.ReplayTimeline{Frames: make([]races.ReplayFrame, 200)}}
	for i := range summary.Replay.Frames {
		summary.Replay.Frames[i] = races.ReplayFrame{Timestamp: int64(i), Pitwall: &dto.PitwallState{Drivers: make([]dto.DriverInfo, 24)}}
	}
	if _, err := storage.Save(summary); err != nil {
		t.Fatal(err)
	}
	for _, cancelAt := range []string{dto.MessageTypeRaceReplayMeta, dto.MessageTypeRaceReplayChunk} {
		t.Run(cancelAt, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			callsAfterCancel, chunks := 0, 0
			err := streamRaceReplay(ctx, storage, "request", "cancel", func(message dto.WSResponse) error {
				if ctx.Err() != nil {
					callsAfterCancel++
				}
				if message.Type == dto.MessageTypeRaceReplayChunk {
					chunks++
				}
				if message.Type == cancelAt {
					cancel()
				}
				return nil
			})
			if !errors.Is(err, context.Canceled) || callsAfterCancel != 0 || chunks > 1 {
				t.Fatalf("cancel: err=%v late=%d chunks=%d", err, callsAfterCancel, chunks)
			}
			// Reader/Windows snapshot cleanup must let the actual same-ID file be replaced.
			if _, err := storage.Save(summary); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestLargeReplayMapPreservesEndpointsAndBounds(t *testing.T) {
	storage, err := races.NewFileStorage(t.TempDir(), testUploadLogger())
	if err != nil {
		t.Fatal(err)
	}
	track := &dto.TrackMapDTO{Points: make([]dto.TrackPointDTO, 50707), MaxX: 99999}
	for i := range track.Points {
		track.Points[i].X = float32(i)
	}
	r := &races.RaceSummary{ID: "legacy", Replay: &races.ReplayTimeline{TrackMap: track, Frames: make([]races.ReplayFrame, 51)}}
	r.Replay.Frames[0].Pitwall = &dto.PitwallState{Drivers: make([]dto.DriverInfo, 24), TrackMap: track}
	if _, err := storage.Save(r); err != nil {
		t.Fatal(err)
	}
	count := 0
	err = streamRaceReplay(t.Context(), storage, "id-longer-than-six", "legacy", func(m dto.WSResponse) error {
		b, err := dto.MsgpackMarshal(m)
		if err != nil {
			return err
		}
		if len(b) > replayChunkBytes {
			t.Fatalf("%s: %d bytes", m.Type, len(b))
		}
		switch m.Type {
		case dto.MessageTypeRaceReplayMeta:
			got := m.Data.(races.ReplayStreamMeta).TrackMap
			if got == nil || len(got.Points) < 2 || got.Points[0].X != 0 || got.Points[len(got.Points)-1].X != 50706 || got.MaxX != track.MaxX {
				t.Fatal("corrupted map")
			}
		case dto.MessageTypeRaceReplayChunk:
			count += len(m.Data.(map[string]any)["frames"].([]races.ReplayFrame))
		}
		return nil
	})
	if err != nil || count != 51 || len(track.Points) != 50707 {
		t.Fatalf("count=%d err=%v", count, err)
	}
}

func TestReplaySingleFrameBudget(t *testing.T) {
	for _, delta := range []int{-1, 0, 1} {
		t.Run(fmt.Sprint(delta), func(t *testing.T) {
			storage, err := races.NewFileStorage(t.TempDir(), testUploadLogger())
			if err != nil {
				t.Fatal(err)
			}
			frame := races.ReplayFrame{Pitwall: &dto.PitwallState{SessionUID: strings.Repeat("a", 512)}}
			b, err := dto.MsgpackMarshal(dto.WSResponse{Type: dto.MessageTypeRaceReplayChunk, RequestID: "budget", Data: map[string]any{"frames": []races.ReplayFrame{frame}}})
			if err != nil {
				t.Fatal(err)
			}
			frame.Pitwall.SessionUID += strings.Repeat("b", replayChunkBytes-len(b)+delta)
			if _, err := storage.Save(&races.RaceSummary{ID: "budget", Replay: &races.ReplayTimeline{Frames: []races.ReplayFrame{frame}}}); err != nil {
				t.Fatal(err)
			}
			n := 0
			err = streamRaceReplay(t.Context(), storage, "budget", "budget", func(msg dto.WSResponse) error {
				if msg.Type == dto.MessageTypeRaceReplayChunk {
					payload, e := dto.MsgpackMarshal(msg)
					n = len(payload)
					return e
				}
				return nil
			})
			if delta > 0 {
				if err == nil || n != 0 {
					t.Fatalf("oversize frame sent: %d, %v", n, err)
				}
			} else if err != nil || n != replayChunkBytes+delta {
				t.Fatalf("size %d: %v", n, err)
			}
		})
	}
}
