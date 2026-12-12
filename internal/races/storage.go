package races

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	rtconfig "frc.engineer/internal/config"
	"frc.engineer/internal/dto"
)

// Storage persists race summaries and serves list/detail reads.
type Storage interface {
	Save(summary *RaceSummary) (string, error)
	List() ([]RaceListItem, error)
	Load(id string) (*RaceSummary, error)
	Delete(id string) error
}

type ReplayStreamMeta struct {
	Type            string           `json:"type"`
	FrameIntervalMS int              `json:"frameIntervalMs"`
	TrackMap        *dto.TrackMapDTO `json:"trackMap,omitempty"`
	Session         *dto.SessionInfo `json:"session,omitempty"`
}

type ReplayStreamFrame struct {
	Type  string      `json:"type"`
	Frame ReplayFrame `json:"frame"`
}

// FileStorage stores race summaries as JSON files.
type FileStorage struct {
	baseDir      string
	logger       *slog.Logger
	mu           sync.RWMutex
	resultID     string
	resultInfo   os.FileInfo
	result       *ResultSummary
	projectionMu sync.Mutex
	projections  map[string]projectionEntry
}

var safeIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// ErrUnsafeID is returned when a summary identifier contains unsafe characters.
var ErrUnsafeID = errors.New("unsafe race summary id")

// NewFileStorage creates a file-backed race summary storage.
func NewFileStorage(baseDir string, logger *slog.Logger) (*FileStorage, error) {
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return nil, fmt.Errorf("create race storage dir: %w", err)
	}
	return &FileStorage{
		baseDir: baseDir,
		logger:  logger,
	}, nil
}

// DefaultSummaryID returns the ID Save would generate for summary at time t:
// "<stamp>_<trackSlug>_<sessionUID>". Exposed so callers that must avoid an ID
// collision (e.g. minting a fresh ID next to a sealed sibling in the same
// second) can probe candidates before saving.
func DefaultSummaryID(summary *RaceSummary, t time.Time) string {
	trackSlug := slugTrackName(summary.Track.TrackName)
	if trackSlug == "" {
		trackSlug = "unknown_track"
	}
	return fmt.Sprintf("%s_%s_%d", t.Format("20060102_150405"), trackSlug, summary.SessionUID)
}

// Save persists one race summary using an atomic temp-file rename.
func (s *FileStorage) Save(summary *RaceSummary) (string, error) {
	return s.save(summary, false)
}

func (s *FileStorage) save(summary *RaceSummary, adopt bool) (string, error) {
	if summary == nil {
		return "", fmt.Errorf("summary is nil")
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	id := summary.ID
	if id == "" {
		id = DefaultSummaryID(summary, time.Now())
	}
	if !IsSafeID(id) {
		return "", ErrUnsafeID
	}

	summary.ID = id
	if summary.SavedAtLocal == "" {
		summary.SavedAtLocal = time.Now().Format("2006-01-02 15:04:05")
	}
	summary.DataStorageMode = rtconfig.NormalizeDataStorageMode(summary.DataStorageMode)
	// Backstop: BuildSummary already stamps this, but a summary constructed by
	// another path still persists with the current document version.
	if summary.SchemaVersion == 0 {
		summary.SchemaVersion = RaceSummarySchemaVersion
	}

	path := s.filePath(id)
	old, err := s.readIndex(id)
	if err != nil && !os.IsNotExist(err) {
		return "", err
	}
	var run string
	if summary.PrivateCapture != nil {
		run = summary.PrivateCapture.RunID
	}
	var prior *replayIndex
	if adopt && err == nil {
		prior, err = s.adopt(id, old, summary, run)
		if err != nil {
			return "", fmt.Errorf("adopt previous checkpoint: %w", err)
		}
	}
	index, err := s.writeReplay(id, prior, summary.Replay, run)
	if err != nil {
		return "", fmt.Errorf("write replay: %w", err)
	}
	record := archiveDocument{Index: index, RaceSummary: *summary}
	record.Replay = nil
	data, err := json.Marshal(record)
	if err == nil {
		err = commitArchive(path, data)
	}
	if err != nil {
		if prior == nil {
			s.removeReplay(id, index)
		}
		return "", fmt.Errorf("commit summary: %w", err)
	}
	if prior == nil {
		s.removeReplay(id, old)
	}
	if s.resultID == id {
		s.result = nil
	}
	delete(s.projections, id)
	item := buildRaceListItem(summary, int64(len(data)))
	if index != nil {
		item.FrameCount = index.Count
		item.HasReplay = index.Count > 0
		item.FileSizeBytes += index.Bytes
	}
	if info, err := os.Stat(path); err == nil {
		_ = s.writeListMeta(item, info)
	}

	if s.logger != nil {
		s.logger.Info("race summary saved", "id", id, "path", path)
	}
	return id, nil
}

func commitArchive(path string, data []byte) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		_ = os.Remove(tmp)
	}
	return err
}

// List returns a lightweight summary list sorted by newest first.
func (s *FileStorage) List() ([]RaceListItem, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	entries, err := os.ReadDir(s.baseDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("read race storage dir: %w", err)
	}

	items := make([]RaceListItem, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".json" || strings.HasSuffix(entry.Name(), ".meta.json") {
			continue
		}
		id := strings.TrimSuffix(entry.Name(), ".json")
		if !IsSafeID(id) {
			continue
		}

		info, err := entry.Info()
		if err != nil {
			continue
		}

		item, fresh := s.readListMeta(id, info)
		if !fresh {
			item, err = scanRaceListItem(s.filePath(id), id, info.Size(), item.FrameCount)
			if err != nil {
				continue
			}
			_ = s.writeListMeta(item, info)
		}
		item.DataStorageMode = rtconfig.NormalizeDataStorageMode(item.DataStorageMode)
		items = append(items, item)
	}

	sort.Slice(items, func(i, j int) bool {
		return items[i].ID > items[j].ID
	})
	return items, nil
}

// Load reads a specific race summary by ID.
func (s *FileStorage) Load(id string) (*RaceSummary, error) {
	if !IsSafeID(id) {
		return nil, ErrUnsafeID
	}

	s.mu.RLock()
	defer s.mu.RUnlock()

	return s.load(id)
}

func (s *FileStorage) load(id string) (*RaceSummary, error) {
	r, err := s.openArchive(context.Background(), id, false)
	if err != nil {
		return nil, err
	}
	defer r.Close()
	var summary RaceSummary
	if err := json.NewDecoder(r).Decode(&summary); err != nil {
		return nil, fmt.Errorf("unmarshal race summary: %w", err)
	}
	if summary.ID == "" {
		summary.ID = id
	}
	summary.DataStorageMode = rtconfig.NormalizeDataStorageMode(summary.DataStorageMode)
	return &summary, nil
}

// Delete removes a specific race summary by ID.
func (s *FileStorage) Delete(id string) error {
	if !IsSafeID(id) {
		return ErrUnsafeID
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	index, err := s.readIndex(id)
	if err != nil && os.IsNotExist(err) {
		return err
	}
	if err := os.Remove(s.filePath(id)); err != nil {
		return err
	}
	s.removeReplay(id, index)
	delete(s.projections, id)
	if s.resultID == id {
		s.result = nil
	}
	if err := os.Remove(s.metaPath(id)); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// CopyRawJSON streams a race summary file without decoding/re-encoding huge replay payloads.
func (s *FileStorage) CopyRawJSON(id string, w io.Writer) error {
	if !IsSafeID(id) {
		return ErrUnsafeID
	}

	s.mu.RLock()
	f, err := s.openArchive(context.Background(), id, false)
	s.mu.RUnlock()
	if err != nil {
		return err
	}
	defer f.Close()

	_, err = io.Copy(w, f)
	return err
}

// WalkReplay incrementally parses one replay and emits metadata before frames.
func (s *FileStorage) WalkReplay(
	id string,
	onMeta func(ReplayStreamMeta) error,
	onFrame func(ReplayFrame) error,
) error {
	return s.WalkReplayContext(context.Background(), id, onMeta, onFrame)
}

// WalkReplayContext stops both decoding and callbacks when the client cancels.
func (s *FileStorage) WalkReplayContext(ctx context.Context, id string, onMeta func(ReplayStreamMeta) error, onFrame func(ReplayFrame) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if !IsSafeID(id) {
		return ErrUnsafeID
	}

	s.mu.RLock()
	// Retain the original file snapshot (a temporary copy on Windows).
	// Never keep the storage lock while callbacks wait for a replay client.
	f, err := s.openArchive(ctx, id, true)
	s.mu.RUnlock()
	if err != nil {
		return err
	}
	defer f.Close()

	dec := json.NewDecoder(contextReader{ctx: ctx, reader: f})

	rootTok, err := dec.Token()
	if err != nil {
		return err
	}
	rootDelim, ok := rootTok.(json.Delim)
	if !ok || rootDelim != '{' {
		return fmt.Errorf("invalid race summary JSON object")
	}

	meta := ReplayStreamMeta{Type: "meta"}
	metaWritten := false
	emitMeta := func() error {
		if metaWritten {
			return nil
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		metaWritten = true
		if onMeta != nil {
			return onMeta(meta)
		}
		return nil
	}

	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return err
		}
		key, ok := keyTok.(string)
		if !ok {
			return fmt.Errorf("invalid race summary key token")
		}

		if key != "replay" {
			if err := skipJSONValue(dec); err != nil {
				return err
			}
			continue
		}

		tok, err := dec.Token()
		if err != nil {
			return err
		}
		if tok == nil {
			break
		}
		replayDelim, ok := tok.(json.Delim)
		if !ok || replayDelim != '{' {
			if err := skipTokenValue(dec, tok); err != nil {
				return err
			}
			break
		}

		for dec.More() {
			replayKeyTok, err := dec.Token()
			if err != nil {
				return err
			}
			replayKey, ok := replayKeyTok.(string)
			if !ok {
				return fmt.Errorf("invalid replay key token")
			}

			switch replayKey {
			case "frameIntervalMs":
				if err := dec.Decode(&meta.FrameIntervalMS); err != nil {
					return err
				}
			case "trackMap":
				if err := dec.Decode(&meta.TrackMap); err != nil {
					return err
				}
			case "session":
				if err := dec.Decode(&meta.Session); err != nil {
					return err
				}
			case "frames":
				if err := emitMeta(); err != nil {
					return err
				}

				framesTok, err := dec.Token()
				if err != nil {
					return err
				}
				if framesTok == nil {
					continue
				}
				framesDelim, ok := framesTok.(json.Delim)
				if !ok || framesDelim != '[' {
					if err := skipTokenValue(dec, framesTok); err != nil {
						return err
					}
					continue
				}

				for dec.More() {
					if err := ctx.Err(); err != nil {
						return err
					}
					var frame ReplayFrame
					if err := dec.Decode(&frame); err != nil {
						return err
					}
					if onFrame != nil {
						if err := onFrame(frame); err != nil {
							return err
						}
					}
				}
				if _, err := dec.Token(); err != nil {
					return err
				}
			default:
				if err := skipJSONValue(dec); err != nil {
					return err
				}
			}
		}

		if _, err := dec.Token(); err != nil {
			return err
		}
	}

	if _, err := dec.Token(); err != nil {
		return err
	}

	if err := emitMeta(); err != nil {
		return err
	}

	return nil
}

// StreamReplayNDJSON streams replay metadata and frames as newline-delimited JSON.
// First line: {"type":"meta",...}
// Following lines: {"type":"frame","frame":{...}}
func (s *FileStorage) StreamReplayNDJSON(id string, w io.Writer) error {
	return s.StreamReplayNDJSONContext(context.Background(), id, w)
}

func (s *FileStorage) StreamReplayNDJSONContext(ctx context.Context, id string, w io.Writer) error {
	enc := json.NewEncoder(w)

	return s.WalkReplayContext(
		ctx, id,
		func(meta ReplayStreamMeta) error {
			if err := enc.Encode(meta); err != nil {
				return err
			}
			if flusher, ok := w.(interface{ Flush() }); ok {
				flusher.Flush()
			}
			return nil
		},
		func(frame ReplayFrame) error {
			if err := enc.Encode(ReplayStreamFrame{Type: "frame", Frame: frame}); err != nil {
				return err
			}
			if flusher, ok := w.(interface{ Flush() }); ok {
				flusher.Flush()
			}
			return nil
		},
	)
}

func (s *FileStorage) filePath(id string) string {
	return filepath.Join(s.baseDir, id+".json")
}

func (s *FileStorage) metaPath(id string) string {
	return filepath.Join(s.baseDir, id+".meta.json")
}

// currentRaceMetaVersion is bumped whenever a RaceListItem field is added so
// that sidecars written by older builds are detected as stale and rescanned.
const currentRaceMetaVersion = 2

// raceListMeta is the on-disk sidecar envelope. MetaVersion lives only here,
// never on the API-facing RaceListItem, so /api/races stays unpolluted.
type raceListMeta struct {
	RaceListItem
	MetaVersion     int   `json:"metaVersion"`
	SourceSize      int64 `json:"sourceSize"`
	SourceModTimeNS int64 `json:"sourceModTimeNs"`
}

// A metadata sidecar is a cache. A failed metadata update after a successful
// save must not permanently hide a newer result. Before v2, only reuse the
// frame count of a matching, unmodified single-file archive. Refresh all
// race fields (including best lap, result status and trigger) from the header.
func (s *FileStorage) readListMeta(id string, info os.FileInfo) (RaceListItem, bool) {
	path := s.metaPath(id)
	data, err := os.ReadFile(path)
	var meta raceListMeta
	if err != nil || json.Unmarshal(data, &meta) != nil || meta.ID != id {
		return RaceListItem{}, false
	}
	if meta.MetaVersion == currentRaceMetaVersion && meta.SourceSize == info.Size() &&
		meta.SourceModTimeNS == info.ModTime().UnixNano() {
		return meta.RaceListItem, true
	}
	if meta.MetaVersion < currentRaceMetaVersion && meta.FileSizeBytes == info.Size() && meta.HasReplay && meta.FrameCount > 0 {
		if cached, err := os.Stat(path); err == nil && !cached.ModTime().Before(info.ModTime()) {
			return RaceListItem{FrameCount: meta.FrameCount}, false
		}
	}
	return RaceListItem{}, false
}

func (s *FileStorage) writeListMeta(item RaceListItem, info os.FileInfo) error {
	if !IsSafeID(item.ID) {
		return ErrUnsafeID
	}
	data, err := json.Marshal(raceListMeta{
		RaceListItem: item, MetaVersion: currentRaceMetaVersion,
		SourceSize: info.Size(), SourceModTimeNS: info.ModTime().UnixNano(),
	})
	if err != nil {
		return err
	}
	// Multiple List readers may populate a missing cache concurrently.
	f, err := os.CreateTemp(s.baseDir, ".race-meta-*")
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err = errors.Join(err, f.Close()); err == nil {
		err = os.Rename(f.Name(), s.metaPath(item.ID))
	}
	if err != nil {
		_ = os.Remove(f.Name())
	}
	return err
}

func buildRaceListItem(summary *RaceSummary, fileSize int64) RaceListItem {
	if summary == nil {
		return RaceListItem{}
	}
	frameCount := 0
	if summary.Replay != nil {
		frameCount = len(summary.Replay.Frames)
	}
	var trigger string
	if summary.Detail != nil {
		trigger = summary.Detail.FinalizeTrigger
	}
	return RaceListItem{
		ResultStatus:    summary.Player.ResultStatus,
		FinalizeTrigger: trigger,
		ID:              summary.ID,
		SavedAtLocal:    summary.SavedAtLocal,
		TrackName:       summary.Track.TrackName,
		SessionType:     summary.Session.SessionType,
		PlayerName:      summary.Player.Name,
		FinalPosition:   summary.Player.FinalPosition,
		BestLapMS:       summary.Player.BestLapMS,
		FileSizeBytes:   fileSize,
		DataStorageMode: rtconfig.NormalizeDataStorageMode(summary.DataStorageMode),
		HasReplay:       frameCount > 0,
		FrameCount:      frameCount,
	}
}

func scanRaceListItem(path, fallbackID string, fileSize int64, knownFrames int) (RaceListItem, error) {
	f, err := os.Open(path)
	if err != nil {
		return RaceListItem{}, err
	}
	defer f.Close()

	dec := json.NewDecoder(f)
	tok, err := dec.Token()
	if err != nil {
		return RaceListItem{}, err
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return RaceListItem{}, fmt.Errorf("invalid race summary JSON object")
	}

	item := RaceListItem{
		ID:            fallbackID,
		FileSizeBytes: fileSize,
	}

	var skipped json.RawMessage
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return RaceListItem{}, err
		}
		key, ok := keyTok.(string)
		if !ok {
			return RaceListItem{}, fmt.Errorf("invalid race summary key token")
		}

		switch key {
		case "id":
			if err := dec.Decode(&item.ID); err != nil {
				return RaceListItem{}, err
			}
		case "savedAtLocal":
			if err := dec.Decode(&item.SavedAtLocal); err != nil {
				return RaceListItem{}, err
			}
		case "dataStorageMode":
			if err := dec.Decode(&item.DataStorageMode); err != nil {
				return RaceListItem{}, err
			}
		case "track":
			var track struct {
				TrackName string `json:"trackName"`
			}
			if err := dec.Decode(&track); err != nil {
				return RaceListItem{}, err
			}
			item.TrackName = track.TrackName
		case "session":
			var session struct {
				SessionType string `json:"sessionType"`
			}
			if err := dec.Decode(&session); err != nil {
				return RaceListItem{}, err
			}
			item.SessionType = session.SessionType
		case "player":
			var player struct {
				Name          string `json:"name"`
				FinalPosition int    `json:"finalPosition"`
				BestLapMS     uint32 `json:"bestLapMs"`
				ResultStatus  int    `json:"resultStatus"`
			}
			if err := dec.Decode(&player); err != nil {
				return RaceListItem{}, err
			}
			item.PlayerName = player.Name
			item.FinalPosition = player.FinalPosition
			item.BestLapMS = player.BestLapMS
			item.ResultStatus = player.ResultStatus
		case "detail":
			var detail struct {
				Trigger string `json:"finalizeTrigger"`
			}
			if err := dec.Decode(&detail); err != nil {
				return RaceListItem{}, err
			}
			item.FinalizeTrigger = detail.Trigger
		case "replayIndex":
			var index replayIndex
			if err := dec.Decode(&index); err != nil {
				return RaceListItem{}, err
			}
			item.FrameCount = index.Count
			item.HasReplay = index.Count > 0
			item.FileSizeBytes += index.Bytes
		case "replay":
			if knownFrames > 0 && item.ID == fallbackID && item.TrackName != "" && item.SessionType != "" {
				// Legacy writers place all list fields before replay. Leave
				// frame validation to the stream reader.
				if tok, err := dec.Token(); err == nil && tok == json.Delim('{') {
					item.HasReplay, item.FrameCount = true, knownFrames
					return item, nil
				}
				return RaceListItem{}, fmt.Errorf("invalid cached replay")
			}
			hasReplay, frameCount, err := scanReplayMeta(dec)
			if err != nil {
				return RaceListItem{}, err
			}
			item.HasReplay = hasReplay
			item.FrameCount = frameCount
		default:
			if err := dec.Decode(&skipped); err != nil {
				return RaceListItem{}, err
			}
		}
	}

	if tok, err := dec.Token(); err != nil || tok != json.Delim('}') {
		return RaceListItem{}, fmt.Errorf("invalid race summary end")
	}
	// The filename is the lookup key, even when a file was renamed.
	item.ID = fallbackID
	item.DataStorageMode = rtconfig.NormalizeDataStorageMode(item.DataStorageMode)
	return item, nil
}

func scanReplayMeta(dec *json.Decoder) (bool, int, error) {
	tok, err := dec.Token()
	if err != nil {
		return false, 0, err
	}
	if tok == nil {
		return false, 0, nil
	}

	delim, ok := tok.(json.Delim)
	if !ok {
		return false, 0, nil
	}
	if delim != '{' {
		if err := skipTokenValue(dec, tok); err != nil {
			return false, 0, err
		}
		return false, 0, nil
	}

	frameCount := 0
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return false, 0, err
		}
		key, ok := keyTok.(string)
		if !ok {
			return false, 0, fmt.Errorf("invalid replay key token")
		}

		if key == "frames" {
			count, err := countJSONArrayValues(dec)
			if err != nil {
				return false, 0, err
			}
			frameCount = count
			continue
		}
		if err := skipJSONValue(dec); err != nil {
			return false, 0, err
		}
	}

	if _, err := dec.Token(); err != nil {
		return false, 0, err
	}
	return frameCount > 0, frameCount, nil
}

func countJSONArrayValues(dec *json.Decoder) (int, error) {
	tok, err := dec.Token()
	if err != nil {
		return 0, err
	}
	if tok == nil {
		return 0, nil
	}

	delim, ok := tok.(json.Delim)
	if !ok {
		return 0, nil
	}
	if delim != '[' {
		if err := skipTokenValue(dec, tok); err != nil {
			return 0, err
		}
		return 0, nil
	}

	count := 0
	// Reuse one frame buffer instead of allocating an interface per token.
	var frame json.RawMessage
	for dec.More() {
		count++
		if err := dec.Decode(&frame); err != nil {
			return 0, err
		}
	}

	if _, err := dec.Token(); err != nil {
		return 0, err
	}
	return count, nil
}

func skipJSONValue(dec *json.Decoder) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	return skipTokenValue(dec, tok)
}

func skipTokenValue(dec *json.Decoder, tok json.Token) error {
	delim, ok := tok.(json.Delim)
	if !ok {
		return nil
	}

	switch delim {
	case '{':
		for dec.More() {
			if _, err := dec.Token(); err != nil {
				return err
			}
			if err := skipJSONValue(dec); err != nil {
				return err
			}
		}
		_, err := dec.Token()
		return err
	case '[':
		for dec.More() {
			if err := skipJSONValue(dec); err != nil {
				return err
			}
		}
		_, err := dec.Token()
		return err
	default:
		return nil
	}
}

// IsSafeID reports whether id can name a race summary and its companion files.
func IsSafeID(id string) bool {
	if id == "" || len(id) > 256 {
		return false
	}
	return safeIDPattern.MatchString(id)
}

func slugTrackName(name string) string {
	if name == "" {
		return ""
	}
	name = strings.ToLower(strings.TrimSpace(name))
	var b strings.Builder
	lastUnderscore := false
	for _, r := range name {
		ok := (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9')
		if ok {
			b.WriteRune(r)
			lastUnderscore = false
			continue
		}
		if !lastUnderscore {
			b.WriteByte('_')
			lastUnderscore = true
		}
	}
	out := strings.Trim(b.String(), "_")
	if out == "" {
		return "track"
	}
	return out
}

// contextReader bounds cancellation while scanning fields before the replay.
type contextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.reader.Read(p)
}
