package tracks

import (
	"os"
	"path/filepath"
	"testing"
)

func TestNormalizeRecordedTrackName(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{in: "losail", want: "losail"},
		{in: "losail_record", want: "losail"},
		{in: "losail_recorded", want: "losail"},
		{in: "losail_record_recorded", want: "losail"},
		{in: "__losail_record__", want: "losail"},
		{in: "Italy (Monza)", want: "italy_monza"},
		{in: "United Arab Emirates", want: "united_arab_emirates"},
		{in: "_record", want: "unknown"},
		{in: "", want: "unknown"},
	}

	for _, tc := range tests {
		got := NormalizeRecordedTrackName(tc.in)
		if got != tc.want {
			t.Fatalf("NormalizeRecordedTrackName(%q)=%q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestListRecordedFilesSupportsLegacySuffix(t *testing.T) {
	dir := t.TempDir()
	writeTrackFile(t, filepath.Join(dir, "losail_recorded.txt"))
	writeTrackFile(t, filepath.Join(dir, "monza_record.txt"))
	writeTrackFile(t, filepath.Join(dir, "ignore.txt"))

	store := &TrackStore{dataDir: dir}
	files := store.ListRecordedFiles()

	if len(files) != 2 {
		t.Fatalf("expected 2 recorded files, got %d", len(files))
	}

	found := map[string]string{}
	for _, f := range files {
		found[f.Filename] = f.Name
	}

	if got := found["losail_recorded.txt"]; got != "Qatar" {
		t.Fatalf("losail name mismatch: got %q", got)
	}
	if got := found["monza_record.txt"]; got != "Italy (Monza)" {
		t.Fatalf("monza name mismatch: got %q", got)
	}
}

func TestFindRecordedFileAndLoadPreview(t *testing.T) {
	dir := t.TempDir()
	writeTrackFile(t, filepath.Join(dir, "monza_recorded.txt"))

	store := &TrackStore{dataDir: dir}

	info, path, ok := store.FindRecordedFile("Italy (Monza)")
	if !ok {
		t.Fatal("expected recorded file to be found")
	}
	if info.Filename != "monza_recorded.txt" {
		t.Fatalf("unexpected filename: %s", info.Filename)
	}
	if info.Name != "Italy (Monza)" {
		t.Fatalf("unexpected display name: %s", info.Name)
	}
	if path != filepath.Join(dir, "monza_recorded.txt") {
		t.Fatalf("unexpected path: %s", path)
	}

	preview, err := store.LoadRecordedPreview("Italy (Monza)")
	if err != nil {
		t.Fatalf("LoadRecordedPreview failed: %v", err)
	}
	if preview.Name != "Italy (Monza)" {
		t.Fatalf("unexpected preview name: %s", preview.Name)
	}
	if preview.TrackMap == nil || len(preview.TrackMap.Points) != 1 {
		t.Fatalf("unexpected preview track map: %#v", preview.TrackMap)
	}
}

func TestNewTrackStoreLoadsRecordedFallback(t *testing.T) {
	dir := t.TempDir()
	writeTrackFile(t, filepath.Join(dir, "monza_recorded.txt"))

	store := NewTrackStore(dir)
	if track := store.Get(10); track == nil || len(track.Points) != 1 {
		t.Fatalf("expected monza recorded fallback to load, got %#v", track)
	}
}

func writeTrackFile(t *testing.T, path string) {
	t.Helper()
	content := "track metadata\ndist,pos_z,pos_x,pos_y,drs,sector\n0.0,0.0,0.0,0.0,0,0\n"
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("failed to write %s: %v", path, err)
	}
}

func TestNewTrackStoreEmptyThenRecorded(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "tracks")
	store := NewTrackStore(dir)
	if store.Get(5) != nil {
		t.Fatal("unexpected track on first run")
	}
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "monaco_recorded.txt")
	body := `Monaco
dist,pos_z,pos_x,pos_y,drs,sector
0,NaN,0,0,0,1
1,4,+Inf,0,0,1
2,2,3,0,0,1
`
	if err := os.WriteFile(file, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	store.LoadSingle(5, file)
	for _, s := range []*TrackStore{store, NewTrackStore(dir)} {
		track := s.Get(5)
		if track == nil || len(track.Points) != 1 || track.MinX != 3 || track.MaxZ != 2 {
			t.Fatalf("invalid track after recording: %+v", track)
		}
	}
}
