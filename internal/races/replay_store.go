package races

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// The small JSON document is the commit point. The replay file contains
// comma-separated compact JSON frames, with no surrounding brackets. A reader
// pins a file descriptor and exactly Bytes, so a later append is invisible.
// If a crash occurs before the JSON rename, the previous extent is still valid.
type replayIndex struct {
	Generation string         `json:"generation"`
	Bytes      int64          `json:"bytes"`
	Count      int            `json:"count"`
	LastMS     int64          `json:"lastMs"`
	RunID      string         `json:"runId,omitempty"`
	Meta       ReplayTimeline `json:"meta"`
}

type archiveDocument struct {
	Index *replayIndex `json:"replayIndex,omitempty"`
	RaceSummary
}

func (s *FileStorage) replayPath(id string, index *replayIndex) string {
	return filepath.Join(s.baseDir, id+"."+index.Generation+".replay")
}

// The summary writer always places replayIndex first. Avoid decoding a legacy
// file just to discover it has no external replay. Never trust a path from JSON.
func (s *FileStorage) readIndex(id string) (*replayIndex, error) {
	f, err := os.Open(s.filePath(id))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	dec := json.NewDecoder(f)
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return nil, fmt.Errorf("invalid race summary object")
	}
	if !dec.More() {
		return nil, nil
	}
	key, err := dec.Token()
	if err != nil || key != "replayIndex" {
		return nil, err
	}
	var index replayIndex
	if err := dec.Decode(&index); err != nil {
		return nil, err
	}
	if !IsSafeID(index.Generation) || index.Bytes < 0 || index.Count < 0 || (index.Count == 0) != (index.Bytes == 0) || len(index.Meta.Frames) != 0 {
		return nil, fmt.Errorf("invalid replay index")
	}
	return &index, nil
}

type archiveReader struct {
	io.Reader
	io.Closer
}

// The caller holds s.mu. New sidecars have a unique name and are never
// replaced in place. Sending a replay does not need a temporary Windows copy.
func (s *FileStorage) openArchive(ctx context.Context, id string, replayOnly bool) (io.ReadCloser, error) {
	index, err := s.readIndex(id)
	if err != nil {
		return nil, err
	}
	if index == nil {
		return openReplayFileContext(ctx, s.filePath(id))
	}
	var pre bytes.Buffer
	if replayOnly {
		pre.WriteByte('{')
	} else {
		summary, err := s.readSummary(id)
		if err != nil {
			return nil, err
		}
		header, err := json.Marshal(summary)
		if err != nil {
			return nil, err
		}
		pre.Write(header[:len(header)-1])
		pre.WriteByte(',')
	}
	pre.WriteString(`"replay":`)
	index.Meta.Frames = []ReplayFrame{}
	meta, err := json.Marshal(index.Meta)
	if err != nil {
		return nil, err
	}
	// ReplayTimeline ends in "frames":[]}. Keep its opening array delimiter.
	prefix, ok := bytes.CutSuffix(meta, []byte("]}"))
	if !ok {
		return nil, fmt.Errorf("invalid replay header")
	}
	pre.Write(prefix)
	file, err := openReplayExtent(s.replayPath(id, index))
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err != nil || info.Size() < index.Bytes {
		_ = file.Close()
		if err != nil {
			return nil, err
		}
		return nil, io.ErrUnexpectedEOF
	}
	return archiveReader{io.MultiReader(&pre, io.LimitReader(file, index.Bytes), strings.NewReader("]}}")), file}, nil
}

// SaveAdopted merges metadata from the latest unsealed checkpoint. In a
// processor run frames are immutable and strictly increasing. Repeat saves
// append just the new suffix. Cross-run overlapping timestamps use the
// original deduplicating merge, where the new observation wins.
func (s *FileStorage) SaveAdopted(summary *RaceSummary) (string, error) {
	return s.save(summary, true)
}

func (s *FileStorage) adopt(id string, index *replayIndex, summary *RaceSummary, run string) (*replayIndex, error) {
	var prev *RaceSummary
	var err error
	frames := summary.Replay
	overlap := index != nil && index.Count > 0 && frames != nil && len(frames.Frames) > 0 && frames.Frames[0].Timestamp <= index.LastMS
	if index == nil || (overlap && (run == "" || index.RunID != run)) {
		// One-time conversion of an existing single-file capture, or a
		// non-monotonic recording after a restart.
		prev, err = s.load(id)
		index = nil
	} else {
		prev, err = s.readSummary(id)
	}
	if err != nil {
		return nil, err
	}
	if prev.SessionUID != summary.SessionUID {
		return nil, fmt.Errorf("cannot merge different race sessions")
	}
	MergeAdoptedSummary(prev, summary)
	return index, nil
}

func (s *FileStorage) writeReplay(id string, prior *replayIndex, replay *ReplayTimeline, run string) (*replayIndex, error) {
	if replay == nil && prior == nil {
		return nil, nil
	}
	index := replayIndex{Generation: rand.Text()}
	flags := os.O_WRONLY | os.O_CREATE | os.O_EXCL
	if prior != nil {
		index = *prior
		flags = os.O_WRONLY
	}
	var frames []ReplayFrame
	if replay != nil {
		if replay.FrameIntervalMS > 0 {
			index.Meta.FrameIntervalMS = replay.FrameIntervalMS
		}
		if replay.TrackMap != nil {
			index.Meta.TrackMap = replay.TrackMap
		}
		if replay.Session != nil {
			index.Meta.Session = replay.Session
		}
		frames = replay.Frames
		if index.Count > 0 {
			first := sort.Search(len(frames), func(i int) bool { return frames[i].Timestamp > index.LastMS })
			frames = frames[first:]
		}
	}
	filePath := s.replayPath(id, &index)
	f, err := os.OpenFile(filePath, flags, 0o600)
	if err != nil {
		return nil, err
	}
	err = appendFrames(f, &index, frames, run)
	if err = errors.Join(err, f.Close()); err != nil {
		if prior == nil {
			_ = os.Remove(filePath)
		}
		return nil, err
	}
	return &index, nil
}

func appendFrames(f *os.File, index *replayIndex, frames []ReplayFrame, run string) error {
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if info.Size() < index.Bytes {
		return io.ErrUnexpectedEOF
	}
	if info.Size() > index.Bytes {
		// Discard only an uncommitted tail left by an interrupted append.
		if err := f.Truncate(index.Bytes); err != nil {
			return err
		}
	}
	if len(frames) == 0 {
		return nil
	}
	if _, err := f.Seek(index.Bytes, io.SeekStart); err != nil {
		return err
	}
	out := bufio.NewWriterSize(f, 256<<10)
	enc := json.NewEncoder(out)
	for i := range frames {
		if index.Count > 0 {
			if err := out.WriteByte(','); err != nil {
				return err
			}
		}
		if err := enc.Encode(&frames[i]); err != nil {
			return err
		}
		index.Count++
		index.LastMS = frames[i].Timestamp
	}
	if err := out.Flush(); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	index.RunID = run
	index.Bytes, err = f.Seek(0, io.SeekCurrent)
	return err
}

func (s *FileStorage) removeReplay(id string, index *replayIndex) {
	if index == nil {
		return
	}
	if err := os.Remove(s.replayPath(id, index)); err != nil && !os.IsNotExist(err) && s.logger != nil {
		s.logger.Warn("failed to remove old replay", "id", id, "error", err)
	}
}
