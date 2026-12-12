package races

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"frc.engineer/internal/dto"
)

func TestLegacyProjectionPreservesTrailingCaptureAndInvalidates(t *testing.T) {
	dir := t.TempDir()
	s, err := NewFileStorage(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "old.json")
	legacy := func(name string) []byte {
		// Embedded braces, commas, escaped quotes and backslashes cross the scan blocks.
		padding, _ := json.Marshal(strings.Repeat("} { ], \\\"replay\\\":", 80000))
		return []byte(`{"track":{"trackName":"test"},"replay":{"other":` + string(padding) + `,"frames":[{"timestamp":1}]},"incidents":[{}],"player":{"name":"` + name + `"},"privateCapture":{"runId":"end"}}`)
	}
	if err := os.WriteFile(file, legacy("A"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"A", "A", "B"} {
		if want == "B" {
			if err := commitArchive(file, legacy(want)); err != nil {
				t.Fatal(err)
			}
		}
		got, err := s.LoadSummary("old")
		if err != nil || got.ID != "old" || got.Replay != nil || got.Player.Name != want || len(got.Incidents) != 1 || got.PrivateCapture == nil || got.PrivateCapture.RunID != "end" {
			t.Fatalf("projection %#v, error %v", got, err)
		}
		got.Player.Name = "mutated"
		result, err := s.LoadResult("old")
		if err != nil || result.Player.Name != want {
			t.Fatalf("result %v, error %v", result, err)
		}
	}
	if _, err := s.LoadSummary("../escape"); !errors.Is(err, ErrUnsafeID) {
		t.Fatal(err)
	}
	if _, err := endOfObject(bytes.NewReader([]byte("{\"}\"")), 0, 4); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatal(err)
	}
}

func TestCommittedReplayExtentSurvivesInterruptedAppend(t *testing.T) {
	dir := t.TempDir()
	s, err := NewFileStorage(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	makeSummary := func(run string, n int) *RaceSummary {
		summary := &RaceSummary{ID: "race", SessionUID: 22, PrivateCapture: &dto.RacePrivateCapture{RunID: run}, Replay: &ReplayTimeline{FrameIntervalMS: 500}}
		for i := 1; i <= n; i++ {
			summary.Replay.Frames = append(summary.Replay.Frames, ReplayFrame{Timestamp: int64(i), Pitwall: &dto.PitwallState{SessionUID: run}})
		}
		return summary
	}
	if _, err := s.Save(makeSummary("one", 2)); err != nil {
		t.Fatal(err)
	}
	index, err := s.readIndex("race")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(s.filePath("race")+".tmp", 0700); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveAdopted(makeSummary("one", 4)); err == nil {
		t.Fatal("commit should have failed")
	}
	if err := os.Remove(s.filePath("race") + ".tmp"); err != nil {
		t.Fatal(err)
	}
	// A restart must ignore both uncommitted frames, even though their bytes exist.
	s, err = NewFileStorage(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	check := func(n int) {
		t.Helper()
		small, err := s.LoadSummary("race")
		if err != nil || small.Replay != nil {
			t.Fatalf("summary read: %v", err)
		}
		full, err := s.Load("race")
		if err != nil || full.Replay == nil || len(full.Replay.Frames) != n {
			t.Fatalf("read %v, error %v", full, err)
		}
		var raw bytes.Buffer
		if err := s.CopyRawJSON("race", &raw); err != nil {
			t.Fatal(err)
		}
		if !json.Valid(raw.Bytes()) || bytes.Contains(raw.Bytes(), []byte("replayIndex")) {
			t.Fatal("export leaked storage format")
		}
		var export RaceSummary
		if err := json.Unmarshal(raw.Bytes(), &export); err != nil || len(export.Replay.Frames) != n {
			t.Fatalf("export: %v", err)
		}
		list, err := s.List()
		if err != nil || len(list) != 1 || list[0].FrameCount != n || !list[0].HasReplay {
			t.Fatalf("list %v: %v", list, err)
		}
	}
	check(2)
	if _, err := s.SaveAdopted(makeSummary("one", 3)); err != nil {
		t.Fatal(err)
	}
	updated, err := s.readIndex("race")
	if err != nil || index.Generation != updated.Generation || index.Bytes >= updated.Bytes {
		t.Fatalf("expected append %v: %v", updated, err)
	}
	if err := os.Remove(s.metaPath("race")); err != nil {
		t.Fatal(err)
	}
	check(3)
	if _, err := s.SaveAdopted(makeSummary("two", 1)); err != nil {
		t.Fatal(err)
	}
	check(3)
	loaded, err := s.Load("race")
	if err != nil || loaded.Replay.Frames[0].Pitwall.SessionUID != "two" || loaded.Replay.Frames[1].Pitwall.SessionUID != "one" {
		t.Fatal("timestamp replacement failed")
	}
	if err := s.Delete("race"); err != nil {
		t.Fatal(err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("files after delete: %v, %v", entries, err)
	}
}

func TestListRefreshesOldMetadataWithoutParsingEveryFrame(t *testing.T) {
	dir := t.TempDir()
	s, err := NewFileStorage(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	// The old index has a valid count but lacks the new classification fields.
	raw := []byte(`{"id":"old","session":{"sessionType":"Race"},"track":{"trackName":"Austria"},"player":{"bestLapMs":74905,"resultStatus":3},"detail":{"finalizeTrigger":"SEND"},"replay":{"frames":[{},{}]}}`)
	if err := os.WriteFile(s.filePath("old"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	meta := []byte(fmt.Sprintf(`{"id":"old","hasReplay":true,"frameCount":2,"fileSizeBytes":%d}`, len(raw)))
	if err := os.WriteFile(s.metaPath("old"), meta, 0600); err != nil {
		t.Fatal(err)
	}
	list, err := s.List()
	if err != nil || len(list) != 1 || list[0].BestLapMS != 74905 || list[0].ResultStatus != 3 || list[0].FinalizeTrigger != "SEND" || list[0].FrameCount != 2 {
		t.Fatalf("old list %#v: %v", list, err)
	}
	info, err := os.Stat(s.filePath("old"))
	if err != nil {
		t.Fatal(err)
	}
	if _, fresh := s.readListMeta("old", info); !fresh {
		t.Fatal("missing refreshed list index")
	}
	// An interrupted cache update cannot resurrect a stale result or count.
	if err := commitArchive(s.filePath("old"), []byte(`{"id":"moved","player":{"bestLapMs":11},"replay":{"frames":[{}]}}`)); err != nil {
		t.Fatal(err)
	}
	list, err = s.List()
	if err != nil || len(list) != 1 || list[0].ID != "old" || list[0].FrameCount != 1 || list[0].BestLapMS != 11 {
		t.Fatalf("stale list %#v: %v", list, err)
	}
	if _, err := os.Stat(s.metaPath("moved")); !os.IsNotExist(err) {
		t.Fatalf("wrote metadata using a payload id: %v", err)
	}
}

func TestEmptyLegacyReplayDoesNotConsumeLaterObjects(t *testing.T) {
	// A later top-level block can end in exactly the same indented array
	// terminator as a populated replay. It is not part of the replay.
	for _, frames := range []string{"[]", "null", "[{\"timestamp\":1}]"} {
		raw := []byte(`{
  "replay": {
    "frameIntervalMs": 500,
    "frames": ` + frames + `
  },
  "incidents": [{"id": "retained"}],
  "privateCapture": {
    "runId": "keep",
    "events": [
      {
        "id": 1
      }
    ]
  }
}`)
		projected, err := projectLegacy(bytes.NewReader(raw), int64(len(raw)))
		if err != nil || !json.Valid(projected) || !bytes.Contains(projected, []byte("retained")) || !bytes.Contains(projected, []byte("keep")) {
			t.Fatalf("projection removed an unrelated field: %s %v", projected, err)
		}
	}
}

func TestIndentedReplayProjectionAndHTTPCancellation(t *testing.T) {
	for _, pad := range []int{0, 1, 9, 16, 33} {
		raw := []byte(`{
  "id": "old",
  "replay": {
    "frameIntervalMs": 500,
    "frames": [
      {
        "timestamp": 7,
        "info": "` + strings.Repeat("a", (256<<10)-75+pad) + `"
      }
    ]
  },
  "privateCapture": {
    "runId": "keep"
  }
}`)
		start := bytes.Index(raw, []byte("{\n    \"frameIntervalMs\""))
		end, scanErr := endOfObject(bytes.NewReader(raw), int64(start+1), int64(len(raw)))
		if scanErr != nil || end == 0 || !bytes.HasPrefix(raw[end:], []byte(",\n  \"privateCapture\"")) {
			t.Fatalf("end %d at pad %d", end, pad)
		}
		projected, err := projectLegacy(bytes.NewReader(raw), int64(len(raw)))
		if err != nil || !json.Valid(projected) || !bytes.Contains(projected, []byte("keep")) || bytes.Contains(projected, []byte("timestamp")) {
			t.Fatalf("projection removed a trailing field: %d %v", len(projected), err)
		}
	}
	s, err := NewFileStorage(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := s.StreamReplayNDJSONContext(ctx, "old", io.Discard); !errors.Is(err, context.Canceled) {
		t.Fatalf("HTTP cancellation: %v", err)
	}
}
