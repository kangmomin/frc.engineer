package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"frc.engineer/internal/dto"
	"frc.engineer/internal/races"
	"frc.engineer/internal/strategy"
	"frc.engineer/internal/telemetry"
	"frc.engineer/internal/udp"
	"frc.engineer/internal/websocket"
)

type capturePart struct {
	Bytes  int64
	SHA256 string
	Order  int
}

// Both layouts can contain same-size tails. Directory names and file ordering
// cannot identify which session a recording belongs to.
func findCaptureParts(dir string, parts []capturePart) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var files []string
	for i, part := range parts {
		if part.Order != i+1 {
			return nil, fmt.Errorf("unexpected capture order %d", part.Order)
		}
		for _, entry := range entries {
			if !entry.IsDir() || entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			file := filepath.Join(dir, entry.Name(), "raw.bin")
			info, err := os.Lstat(file)
			if os.IsNotExist(err) {
				continue
			}
			if err != nil {
				return nil, err
			}
			if !info.Mode().IsRegular() || info.Size() != part.Bytes {
				continue
			}
			f, err := os.Open(file)
			if err != nil {
				return nil, err
			}
			hash := sha256.New()
			_, err = io.Copy(hash, f)
			f.Close()
			if err != nil {
				return nil, err
			}
			if hex.EncodeToString(hash.Sum(nil)) == part.SHA256 {
				files = append(files, file)
				break
			}
		}
		if len(files) != part.Order {
			return nil, fmt.Errorf("part %d missing or digest mismatch", part.Order)
		}
	}
	return files, nil
}

func strategyCaptureFiles(t *testing.T, name string) []string {
	t.Helper()
	data, err := os.ReadFile("testdata/strategy-captures.json")
	if err != nil {
		t.Fatal(err)
	}
	var manifest []struct {
		Name  string
		Parts []capturePart
	}
	if err := json.Unmarshal(data, &manifest); err != nil {
		t.Fatal(err)
	}
	var parts []capturePart
	for _, fixture := range manifest {
		if fixture.Name == name {
			parts = append(parts, fixture.Parts...)
		}
	}
	if len(parts) != 2 {
		t.Fatalf("%s must have a main recording and exactly one tail", name)
	}
	root := os.Getenv("FRC_REVIEW_ROOT")
	dir := filepath.Join(root, "test-sets", "packets")
	if root == "" {
		dir = filepath.Join("../../test-sets", name)
		if _, err := os.Stat(dir); os.IsNotExist(err) {
			t.Skip("raw recordings not installed; set FRC_REVIEW_ROOT or see test-sets/README.md")
		}
	}
	files, err := findCaptureParts(dir, parts)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return files
}

func TestCapturePartsIgnoreDirectoryOrderAndRejectChangedTail(t *testing.T) {
	dir := t.TempDir()
	write := func(folder, data string) string {
		t.Helper()
		path := filepath.Join(dir, folder)
		if err := os.MkdirAll(path, 0700); err != nil {
			t.Fatal(err)
		}
		file := filepath.Join(path, "raw.bin")
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
		return file
	}
	main := write("z", "main")
	tail := write("b", "tail")
	write("a", "xxxx")
	parts := []capturePart{
		{4, fmt.Sprintf("%x", sha256.Sum256([]byte("main"))), 1},
		{4, fmt.Sprintf("%x", sha256.Sum256([]byte("tail"))), 2},
	}
	got, err := findCaptureParts(dir, parts)
	if err != nil || !slices.Equal(got, []string{main, tail}) {
		t.Fatalf("incorrect capture order: %v, %v", got, err)
	}
	write("b", "edit")
	if _, err := findCaptureParts(dir, parts); err == nil {
		t.Fatal("accepted a different tail of equal size")
	}
}

// These optional, local fixtures are real 2026 UDP captures. Feed both the main
// recording and its SEND/final-classification tail through the production
// processor and uploader, so isolated model fixtures cannot hide missing data.
func TestStrategyRawCapturesReachUpload(t *testing.T) {
	if strategy.EvidenceVersion != 1 {
		t.Fatal("re-evaluate the clean-lap expectations for the new evidence version")
	}
	for _, scenario := range []struct {
		name                          string
		laps, clean, status, position int
	}{
		{"race-clean-start", 11, 3, 2, 0},
		{"race-edge-cases", 3, 0, 7, 3},
		{"quali-full-session", 4, -1, 3, 0},
		{"quali-final-classification", 2, -1, 7, 0},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			files := strategyCaptureFiles(t, scenario.name)
			logger := testUploadLogger()
			p := telemetry.NewProcessor(udp.NewParser(logger), websocket.NewHub(8, logger), 0, logger, nil)
			p.SetDashboardEnabled(false)
			p.SetCheckpointSaves(true)
			p.SetRaceSummaryRecording(true)
			var summary *races.RaceSummary
			p.SetRaceSummarySaveCallback(func(uid uint64, _ telemetry.RaceSummaryCounts, timeline []dto.RaceControlNotification, state *dto.PitwallState, detail *dto.RaceDetailInput) error {
				summary = races.BuildSummary(uid, state, races.NotificationCounts{}, timeline, detail, time.Now())
				return nil
			})
			ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute)
			defer cancel()
			input := make(chan []byte, 64)
			go p.Start(ctx, input)
			t.Cleanup(func() { cancel(); <-p.Done() })
			feedStrategyCapture(t, ctx, input, files...)
			close(input)
			<-p.Done()
			if ctx.Err() != nil {
				t.Fatal("raw replay timed out")
			}
			if summary == nil || summary.Detail == nil || summary.Detail.FinalizeTrigger != "SEND" {
				t.Fatal("missing session-end tail")
			}
			if summary.Player.CompletedLaps != scenario.laps || len(summary.Detail.Laps) != scenario.laps || summary.Player.ResultStatus != scenario.status {
				t.Fatalf("lap/result mismatch: laps=%d, status=%d, timings=%d", summary.Player.CompletedLaps, summary.Player.ResultStatus, len(summary.Detail.Laps))
			}
			for _, car := range summary.Drivers {
				if car.DriverIndex == summary.Player.DriverIndex && car.CompletedLaps != scenario.laps {
					t.Fatalf("player row contains %d laps", car.CompletedLaps)
				}
			}
			if pos, settled := summaryFinishPosition(summary); pos != scenario.position || settled != (scenario.position != 0) {
				t.Fatalf("finish %d, settled %v", pos, settled)
			}
			if scenario.clean < 0 {
				return
			} // qualifying has no race strategy evidence
			if summary.PrivateCapture == nil || summary.PrivateCapture.Strategy == nil {
				t.Fatal("real race did not produce private strategy evidence")
			}
			req, ok := buildUploadRequest(summary, logger)
			if !ok || req.Strategy == nil || len(req.Strategy.Laps) != scenario.laps {
				t.Fatal("completed timings or evidence were lost before upload")
			}
			if err := strategy.ValidateEvidence(req.Strategy); err != nil {
				t.Fatal(err)
			}
			d := strategy.Diagnose([]strategy.Record{{TrackID: req.TrackID, AccountID: "capture", RaceID: "capture", Evidence: *req.Strategy}})
			if d.CleanLaps != scenario.clean || d.CollectedLaps != scenario.laps {
				t.Fatalf("unexpected usable lap counts: %+v", d)
			}
			if scenario.name == "race-edge-cases" {
				// L1 contains a setup change and race start. L2 and L3 each
				// have a collision involving the player (car 3 with car 2).
				for i, flag := range []string{"setup-change", "incident", "incident"} {
					if !slices.Contains(req.Strategy.Laps[i].Flags, flag) {
						t.Fatalf("lap %d lost %s", i+1, flag)
					}
				}
			}
			raw, err := json.Marshal(req)
			if err != nil || len(raw) > uploadRequestSafetyBytes {
				t.Fatal("upload exceeded HTTP budget", err)
			}
			t.Logf("real capture: uploaded laps=%d usable=%d request bytes=%d", d.CollectedLaps, d.CleanLaps, len(raw))
		})
	}
}

func feedStrategyCapture(t *testing.T, ctx context.Context, input chan<- []byte, parts ...string) {
	t.Helper()
	var uid uint64
	for _, path := range parts {
		uid = feedStrategyPart(t, ctx, input, path, uid)
	}
	if uid == 0 {
		t.Fatal("capture contains no session UID")
	}
}

func feedStrategyPart(t *testing.T, ctx context.Context, input chan<- []byte, path string, uid uint64) uint64 {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 256*1024)
	for {
		var size uint32
		if err := binary.Read(r, binary.LittleEndian, &size); err == io.EOF {
			return uid
		} else if err != nil {
			t.Fatal(err)
		}
		if size < 29 || size > 65536 {
			t.Fatal("invalid capture packet length", size)
		}
		packet := make([]byte, size)
		if _, err := io.ReadFull(r, packet); err != nil {
			t.Fatal(err)
		}
		// F1 25/26 store sessionUID at byte 7. Main and tail can have
		// identical lengths across races even in the local fixture layout.
		if id := binary.LittleEndian.Uint64(packet[7:15]); id != 0 {
			if uid != 0 && uid != id {
				t.Fatal("capture contains packets from different sessions")
			}
			uid = id
		}
		select {
		case input <- packet:
		case <-ctx.Done():
			t.Fatal("capture replay interrupted", ctx.Err())
		}
	}
}
