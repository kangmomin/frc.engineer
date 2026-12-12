package races

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"

	rtconfig "frc.engineer/internal/config"
)

// Legacy archives embed the entire replay between the detail and the incident
// ledger. Cache only the projected JSON, never a mutable graph returned to a
// caller. No migration or write permission is needed to read an old archive.
const (
	largeArchive         = 1 << 20
	projectionCacheBytes = 8 << 20
)

type projectionEntry struct {
	info os.FileInfo
	data []byte
}

func sameGeneration(a, b os.FileInfo) bool {
	return a != nil && b != nil && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime()) && os.SameFile(a, b)
}

// LoadSummary reads all persisted fields except the replay. Private capture and
// incidents are needed for local adoption and must still be stripped by callers
// that serve a public view.
func (s *FileStorage) LoadSummary(id string) (*RaceSummary, error) {
	if !IsSafeID(id) {
		return nil, ErrUnsafeID
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.readSummary(id)
}

func (s *FileStorage) readSummary(id string) (*RaceSummary, error) {
	f, err := os.Open(s.filePath(id))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	data, err := s.projectedJSON(id, f, info)
	if err != nil {
		return nil, err
	}
	// Shadow the embedded replay even in small single-file archives.
	var record struct {
		RaceSummary
		Ignored json.RawMessage `json:"replay"`
	}
	if err := json.Unmarshal(data, &record); err != nil {
		return nil, fmt.Errorf("decode summary: %w", err)
	}
	if record.ID == "" {
		record.ID = id
	}
	record.DataStorageMode = rtconfig.NormalizeDataStorageMode(record.DataStorageMode)
	return &record.RaceSummary, nil
}

// The caller holds at least s.mu.RLock, pinning the committed generation.
func (s *FileStorage) projectedJSON(id string, f *os.File, info os.FileInfo) ([]byte, error) {
	if info.Size() < largeArchive {
		return io.ReadAll(f)
	}
	s.projectionMu.Lock()
	defer s.projectionMu.Unlock()
	if entry, ok := s.projections[id]; ok && sameGeneration(entry.info, info) {
		return entry.data, nil
	}
	data, err := projectLegacy(f, info.Size())
	if err != nil {
		return nil, fmt.Errorf("read race projection: %w", err)
	}
	if len(data) <= projectionCacheBytes {
		// A small bounded cache is sufficient even for many long recordings.
		used := len(data)
		for key, entry := range s.projections {
			if key != id {
				used += len(entry.data)
			}
		}
		if s.projections == nil || used > projectionCacheBytes || len(s.projections) >= 64 {
			s.projections = make(map[string]projectionEntry)
		}
		s.projections[id] = projectionEntry{info, data}
	}
	return data, nil
}

// Locate only a top-level replay value. Decode all other fields normally,
// including unknown future fields and fields following the replay. A decoder
// pointed at RawMessage for the replay itself would buffer the whole file.
func projectLegacy(f io.ReaderAt, size int64) ([]byte, error) {
	dec := json.NewDecoder(io.NewSectionReader(f, 0, size))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return nil, fmt.Errorf("invalid race object")
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return nil, err
		}
		if key != "replay" && key != "replayIndex" {
			var field json.RawMessage
			if err := dec.Decode(&field); err != nil {
				return nil, err
			}
			continue
		}
		// Token consumes just the opening delimiter (or the complete null).
		tok, err := dec.Token()
		if err != nil {
			return nil, err
		}
		if tok == nil {
			continue
		}
		if tok != json.Delim('{') {
			return nil, fmt.Errorf("invalid replay object")
		}
		start := dec.InputOffset() - 1
		end, err := endOfObject(f, start+1, size)
		if err != nil {
			return nil, err
		}
		var data bytes.Buffer
		if _, err := io.Copy(&data, io.NewSectionReader(f, 0, start)); err != nil {
			return nil, err
		}
		data.WriteString("null")
		if _, err := io.Copy(&data, io.NewSectionReader(f, end, size-end)); err != nil {
			return nil, err
		}
		return data.Bytes(), nil
	}
	return io.ReadAll(io.NewSectionReader(f, 0, size))
}

// Scan the skipped object in fixed-size blocks. Strings, escaped quotes and
// escaped backslashes may cross block boundaries. Arrays do not affect the
// nesting depth of objects. Full frame validation belongs to the replay reader.
func endOfObject(f io.ReaderAt, offset, size int64) (int64, error) {
	// Use one byte classification per input byte. A textual terminator can
	// match a later top-level object when the frames array is empty or compact.
	const quote, escape = 2, 3
	kind := [256]int8{'{': 1, '}': -1, '"': quote, '\\': escape}
	buf := make([]byte, 256<<10)
	depth := 1
	quoted, skipNext := false, false
	for offset < size {
		n, err := f.ReadAt(buf[:min(int64(len(buf)), size-offset)], offset)
		block := buf[:n]
		i := 0
		if skipNext {
			i++
			skipNext = false
		}
		for ; i < len(block); i++ {
			c := kind[block[i]]
			if c == 0 {
				continue
			}
			if c == quote {
				quoted = !quoted
				continue
			}
			if c == escape {
				if quoted {
					i++
					skipNext = i == n
				}
				continue
			}
			if quoted {
				continue
			}
			depth += int(c)
			if depth == 0 {
				return offset + int64(i) + 1, nil
			}
		}
		offset += int64(n)
		if err != nil && err != io.EOF {
			return 0, err
		}
		if n == 0 {
			break
		}
	}
	return 0, io.ErrUnexpectedEOF
}
