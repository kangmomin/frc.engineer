package races

import (
	"context"
	"errors"
	"io"
	"os"

	"golang.org/x/sys/windows"
)

// Windows can reject replacement of an open destination, even with delete
// sharing. Copy locally while the storage lock is held, then stream the copy
// so slow clients cannot block Save's rename. Memory use stays bounded.
func openReplayFile(name string) (io.ReadCloser, error) {
	return openReplayFileContext(context.Background(), name)
}

func openReplayFileContext(ctx context.Context, name string) (io.ReadCloser, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	source, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	file, err := os.CreateTemp("", "frc-replay-*.json")
	if err != nil {
		return nil, errors.Join(err, source.Close())
	}
	snapshot := &replaySnapshot{File: file}
	_, copyErr := io.Copy(file, contextReader{ctx: ctx, reader: source})
	if err := errors.Join(copyErr, source.Close()); err != nil {
		return nil, errors.Join(err, snapshot.Close())
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, errors.Join(err, snapshot.Close())
	}
	return snapshot, nil
}

type replaySnapshot struct {
	*os.File
}

func (s *replaySnapshot) Close() error {
	closeErr := s.File.Close()
	return errors.Join(closeErr, os.Remove(s.File.Name()))
}

// Immutable sidecar names and committed byte ranges let the writer unlink a
// generation while a slow client finishes reading its original file handle.
func openReplayExtent(name string) (*os.File, error) {
	p, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(h), name), nil
}
