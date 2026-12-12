package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"frc.engineer/internal/packets"
	"frc.engineer/internal/races"
)

// Sealed-ID upload lifecycle. The platform ingests each (account, sourceRaceId)
// exactly once (insert-once), so an uploaded ID's content must be immutable:
// BEFORE any upload attempt the ID is durably "sealed" via a sidecar file, and
// every later save of the same session mints a fresh ID instead of overwriting.
// A retry of a sealed ID therefore always sends byte-identical content, making
// the server's Duplicate response equivalent to "this exact content is stored".
//
// Sidecar: data/races/<id>.uploaded — ignored by races.FileStorage.List (it only
// reads *.json). Owner-only entries are mutable checkpoints. Missing or legacy
// owner metadata requires an explicit manual upload, never an automatic sweep.

// uploadSidecar is the durable per-race upload state.
type uploadSidecar struct {
	Owner          uploadOwner `json:"owner"`
	SealedAt       string      `json:"sealedAt"`
	Trigger        string      `json:"trigger,omitempty"`
	UploadedAt     string      `json:"uploadedAt,omitempty"`
	PlatformRaceID string      `json:"platformRaceId,omitempty"`
	RejectedAt     string      `json:"rejectedAt,omitempty"`
	RejectedStatus int         `json:"rejectedStatus,omitempty"`
}

// isFinalClassTrigger reports whether a summary's finalize trigger means the
// session was definitively over at save time. Empty = legacy summary (pre-
// feature saves only happened on race-end events). Checkpoint-class triggers
// (CHQF/RCWN under checkpoint mode, idle-timeout, shutdown) are NOT final: the
// session may have continued, so those summaries are only uploaded by the boot
// sweep once the session is provably gone.
func isFinalClassTrigger(trigger string) bool {
	switch trigger {
	case "", packets.EventSessionEnded, "session-switch":
		return true
	default:
		return false
	}
}

const (
	sweepMaxPerRun      = 20
	sweepLegacyMaxAge   = 7 * 24 * time.Hour
	sweepCheckpointHold = 2 * time.Hour
	sweepGap            = 500 * time.Millisecond
)

var raceIDSessionSuffix = regexp.MustCompile(`_([0-9]{1,20})$`)

var (
	errNoUploadableLaps = errors.New("race summary has no uploadable laps")
	errUploadSnapshot   = errors.New("load upload snapshot")
	errUploadDeferred   = errors.New("upload checkpoint deferred")
)

// uploadState coordinates the sealed-ID lifecycle between the save callback
// (processor goroutine), the boot/pairing sweep, and the manual upload API.
// mu guards ONLY local map/file operations — never network I/O, so a stalled
// upload can never block the processor's save path (session switch, shutdown
// flush stay bounded by local disk I/O).
type uploadState struct {
	mu     sync.Mutex
	dir    string
	logger *slog.Logger
	// bootIDs: sessionUID → newest pre-existing summary ID (from the boot scan);
	// adopting one triggers a merge with its persisted data (sender restart
	// mid-session). thisRun: sessionUID → ID saved during this process lifetime.
	bootIDs  map[uint64]string
	thisRun  map[uint64]string
	sweepMu  sync.Mutex
	bindings uploadBindings
}

// newUploadState scans the races directory once (filenames only — no JSON
// loads, safe at boot) and indexes existing summary IDs by session UID.
func newUploadState(dir string, logger *slog.Logger) *uploadState {
	u := &uploadState{
		dir:     dir,
		logger:  logger,
		bootIDs: make(map[uint64]string),
		thisRun: make(map[uint64]string),
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return u // directory may not exist yet (saving disabled) — fine
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || filepath.Ext(name) != ".json" || strings.HasSuffix(name, ".meta.json") {
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if !races.IsSafeID(id) {
			continue
		}
		m := raceIDSessionSuffix.FindStringSubmatch(id)
		if m == nil {
			continue
		}
		uid, err := strconv.ParseUint(m[1], 10, 64)
		if err != nil || uid == 0 {
			continue
		}
		if id > u.bootIDs[uid] { // lexicographic max = newest (timestamp prefix)
			u.bootIDs[uid] = id
		}
	}
	return u
}

func (u *uploadState) sidecarPath(id string) string {
	return filepath.Join(u.dir, id+".uploaded")
}

// readSidecar returns nil, nil when no sidecar exists.
func (u *uploadState) readSidecar(id string) (*uploadSidecar, error) {
	data, err := os.ReadFile(u.sidecarPath(id))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var sc uploadSidecar
	if err := json.Unmarshal(data, &sc); err != nil {
		return nil, err
	}
	return &sc, nil
}

// writeSidecarDurable persists the sidecar with write+fsync+rename so a seal
// survives a process crash before the upload result lands.
func (u *uploadState) writeSidecarDurable(id string, sc *uploadSidecar) error {
	data, err := json.Marshal(sc)
	if err != nil {
		return err
	}
	return writeSenderJSON(u.sidecarPath(id), data)
}

// The packet processor can advance to the next session before a queued final
// write finishes. Keep one retry with this snapshot for that case and shutdown.
// A nonempty ID means the recording committed, even on a metadata error.
func persistSnapshot(trigger string, write func() (string, error)) (string, error) {
	id, err := write()
	if err != nil && id == "" && (isFinalClassTrigger(trigger) || trigger == "shutdown") {
		return write()
	}
	return id, err
}

// saveWithStableID persists the summary under this session's stable local ID:
// repeat saves of one session overwrite one file, EXCEPT when that ID is sealed
// (uploaded content is immutable) — then a fresh ID is minted. Every reuse
// merges the on-disk file first so pre-restart dynamics/events/capture data
// survive later overwrites. A nonempty ID with an error means the recording
// was saved but ownership was not persisted, so it needs manual review.
func (u *uploadState) saveWithStableID(rs *races.FileStorage, sessionUID uint64, summary *races.RaceSummary) (string, error) {
	return u.saveOwned(rs, sessionUID, summary, u.bindings.sessionOwner(sessionUID))
}

func (u *uploadState) saveOwned(rs *races.FileStorage, sessionUID uint64, summary *races.RaceSummary, owner uploadOwner) (string, error) {
	u.mu.Lock()
	defer u.mu.Unlock()

	var previous uploadOwner
	save := rs.Save
	id, sc := u.reusableID(sessionUID, owner)
	if id != "" {
		summary.ID = id
		save = rs.SaveAdopted
		if sc != nil {
			previous = sc.Owner
			// An offline restart may know only the same device token. Don't
			// discard the account needed for a later re-pair of that user.
			if owner.Account == "" {
				owner.Account = previous.Account
			}
		}
	} else {
		if summary.ID != "" && !races.IsSafeID(summary.ID) {
			return "", races.ErrUnsafeID
		}
		if summary.ID == "" || !u.availableID(summary.ID) {
			// A second-resolution stamp can collide with a sealed file, an
			// unindexed capture, or a sidecar left after deleting a file.
			summary.ID = ""
			t := time.Now()
			for i := 0; i < 60; i++ {
				candidate := races.DefaultSummaryID(summary, t)
				if u.availableID(candidate) {
					summary.ID = candidate
					break
				}
				t = t.Add(time.Second)
			}
			if summary.ID == "" {
				return "", errors.New("no available race ID")
			}
		}
	}
	savedID, err := save(summary)
	if err != nil {
		return "", err
	}
	if owner.Device != "" && owner != previous {
		if err := u.writeSidecarDurable(savedID, &uploadSidecar{Owner: owner}); err != nil {
			return savedID, fmt.Errorf("write recording owner: %w", err)
		}
	}
	if sessionUID != 0 {
		u.thisRun[sessionUID] = savedID
	}
	return savedID, nil
}

// Called only under u.mu. Existing names can be reused only by the same
// session and owner, and only before the first upload attempt.
func (u *uploadState) reusableID(sessionUID uint64, owner uploadOwner) (string, *uploadSidecar) {
	if sessionUID == 0 {
		return "", nil
	}
	id := u.thisRun[sessionUID]
	if id == "" {
		id = u.bootIDs[sessionUID]
	}
	if id == "" {
		return "", nil
	}
	sc, err := u.readSidecar(id)
	if err != nil {
		u.logger.Warn("upload sidecar unreadable — minting fresh race id", "id", id, "error", err)
		return "", nil
	}
	if sc == nil && owner.Device == "" || sc != nil && sc.SealedAt == "" && sc.UploadedAt == "" && sc.Owner.matches(owner) {
		return id, sc
	}
	return "", nil
}

func (u *uploadState) availableID(id string) bool {
	if _, err := os.Lstat(filepath.Join(u.dir, id+".json")); !os.IsNotExist(err) {
		return false
	}
	_, err := os.Lstat(u.sidecarPath(id))
	return os.IsNotExist(err)
}

// uploadSealed loads and seals the same persisted snapshot under the save lock.
// Callers must not supply a previously loaded request: a checkpoint may have
// been overwritten by a final save before this lock is acquired. Network I/O
// remains outside the lock, after the ID's content has become immutable.
func (u *uploadState) uploadSealed(ctx context.Context, baseURL, token, id string, load func(string) (*races.RaceSummary, error)) (*uploadResult, int, error) {
	return u.uploadFor(ctx, baseURL, token, id, load, false)
}

func (u *uploadState) uploadFor(ctx context.Context, baseURL, token, id string, load func(string) (*races.RaceSummary, error), automatic bool) (*uploadResult, int, error) {
	ctx, release, owner, err := u.bindings.request(ctx, baseURL, token)
	if err != nil {
		return nil, 0, err
	}
	defer release()
	u.mu.Lock()
	sc, err := u.readSidecar(id)
	if err != nil {
		u.mu.Unlock()
		return nil, 0, fmt.Errorf("upload sidecar unreadable: %w", err)
	}
	if sc != nil && sc.Owner != (uploadOwner{}) {
		if !sc.Owner.matches(owner) {
			u.mu.Unlock()
			return nil, 0, errUploadOwner
		}
	} else if automatic {
		u.mu.Unlock()
		return nil, 0, errUploadDeferred
	}
	if err := ctx.Err(); err != nil {
		u.mu.Unlock()
		return nil, 0, err
	}
	summary, err := load(id)
	if err != nil {
		u.mu.Unlock()
		return nil, 0, fmt.Errorf("%w: %w", errUploadSnapshot, err)
	}
	if summary == nil || summary.ID != id {
		u.mu.Unlock()
		return nil, 0, fmt.Errorf("%w: snapshot does not match race id %q", errUploadSnapshot, id)
	}
	req, ok := buildUploadRequest(summary, u.logger)
	if !ok {
		u.mu.Unlock()
		return nil, 0, errNoUploadableLaps
	}
	if sc != nil && sc.UploadedAt != "" {
		u.mu.Unlock()
		return &uploadResult{RaceID: sc.PlatformRaceID, Duplicate: true}, 0, nil
	}
	if sc == nil {
		sc = &uploadSidecar{}
	}
	if sc.SealedAt == "" || sc.Owner.Device == "" || (sc.Owner.Account == "" && owner.Account != "") {
		if sc.SealedAt == "" {
			sc.SealedAt = time.Now().Format(time.RFC3339)
			if summary.Detail != nil {
				sc.Trigger = summary.Detail.FinalizeTrigger
			}
		}
		if owner.Account == "" {
			owner.Account = sc.Owner.Account
		}
		sc.Owner = owner
		if err := u.writeSidecarDurable(id, sc); err != nil {
			u.mu.Unlock()
			return nil, 0, fmt.Errorf("seal write failed: %w", err)
		}
	}
	u.mu.Unlock()

	result, status, err := uploadRace(ctx, baseURL, token, req)
	if err != nil {
		if permanentUploadRejection(status) {
			u.mu.Lock()
			// A simultaneous manual retry may already have succeeded. Preserve
			// that result and the immutable seal instead of overwriting it.
			current, readErr := u.readSidecar(id)
			if readErr == nil && current != nil && current.UploadedAt == "" {
				current.RejectedAt = time.Now().Format(time.RFC3339)
				current.RejectedStatus = status
				readErr = u.writeSidecarDurable(id, current)
			}
			u.mu.Unlock()
			if readErr != nil {
				u.logger.Warn("failed to persist upload rejection", "id", id, "error", readErr)
			}
		}
		return nil, status, err
	}

	u.mu.Lock()
	sc.UploadedAt = time.Now().Format(time.RFC3339)
	sc.PlatformRaceID = result.RaceID
	sc.RejectedAt, sc.RejectedStatus = "", 0
	if err := u.writeSidecarDurable(id, sc); err != nil {
		// 다음 sweep이 동일 바이트를 재전송하고 Duplicate로 수렴하므로 로그만.
		u.logger.Warn("failed to record uploadedAt", "id", id, "error", err)
	}
	u.mu.Unlock()
	return result, status, nil
}

func permanentUploadRejection(status int) bool {
	return status >= 400 && status < 500 && status != 401 && status != 403 && status != 408 && status != 409 && status != 429
}

// sweep uploads pending (un-uploaded) summaries: newest first, capped per run,
// with per-request deadlines. Legacy files (no finalizeTrigger) older than 7
// days are skipped (pre-feature history); fresh checkpoint-class files get a 2h
// hold (the session might still be alive right after a sender restart — the
// sealed-ID rule keeps even that safe, this only avoids duplicate-row noise).
// Permanent 4xx rejections are durably skipped by later sweeps so a full batch
// of rejected files cannot starve older captures. Manual uploads can retry
// these sealed IDs after the underlying rejection has been resolved.
func (u *uploadState) sweep(ctx context.Context, baseURL, token string, load func(id string) (*races.RaceSummary, error)) {
	ctx, release, owner, err := u.bindings.request(ctx, baseURL, token)
	if err != nil {
		return
	}
	defer release()
	u.sweepMu.Lock()
	defer u.sweepMu.Unlock()
	if ctx.Err() != nil {
		return
	}

	entries, err := os.ReadDir(u.dir)
	if err != nil {
		return
	}
	var candidates []string
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || filepath.Ext(name) != ".json" || strings.HasSuffix(name, ".meta.json") {
			continue
		}
		id := strings.TrimSuffix(name, ".json")
		if !races.IsSafeID(id) {
			continue
		}
		u.mu.Lock()
		sc, scErr := u.readSidecar(id)
		u.mu.Unlock()
		if scErr != nil || sc == nil || !sc.Owner.matches(owner) || sc.UploadedAt != "" || sc.RejectedAt != "" {
			continue
		}
		candidates = append(candidates, id)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(candidates)))

	// uploadSealed invokes this under the save lock. A checkpoint can have been
	// refreshed since enumeration, so both trigger and age must be checked here.
	loadPending := func(id string) (*races.RaceSummary, error) {
		summary, err := load(id)
		if err != nil {
			return nil, err
		}
		info, err := os.Stat(filepath.Join(u.dir, id+".json"))
		if err != nil {
			return nil, err
		}
		trigger := ""
		if summary != nil && summary.Detail != nil {
			trigger = summary.Detail.FinalizeTrigger
		}
		age := time.Since(info.ModTime())
		if (trigger == "" && age > sweepLegacyMaxAge) || (!isFinalClassTrigger(trigger) && age < sweepCheckpointHold) {
			return nil, errUploadDeferred
		}
		return summary, nil
	}

	attempted, uploaded := 0, 0
	for i, id := range candidates {
		if attempted >= sweepMaxPerRun {
			u.logger.Info("upload sweep cap reached — remainder next run", "pending", len(candidates)-i)
			break
		}
		if ctx.Err() != nil {
			return
		}
		reqCtx, cancel := context.WithTimeout(ctx, uploadHTTPTimeout)
		result, status, err := u.uploadFor(reqCtx, baseURL, token, id, loadPending, true)
		cancel()
		if errors.Is(err, errUploadOwner) || errors.Is(err, errUploadDeferred) || errors.Is(err, errNoUploadableLaps) {
			continue
		}
		if errors.Is(err, errUploadSnapshot) {
			u.logger.Warn("upload sweep: summary unreadable", "id", id, "error", err)
			continue
		}
		attempted++
		if err != nil {
			if !permanentUploadRejection(status) {
				u.logger.Warn("upload sweep aborted", "id", id, "status", status, "error", err)
				return
			}
			u.logger.Warn("upload sweep: race rejected — skipping", "id", id, "status", status, "error", err)
			continue
		}
		uploaded++
		u.logger.Info("upload sweep: race uploaded", "id", id, "duplicate", result.Duplicate)
		select {
		case <-ctx.Done():
			return
		case <-time.After(sweepGap):
		}
	}
	if uploaded > 0 {
		u.logger.Info("upload sweep finished", "uploaded", uploaded, "attempted", attempted)
	}
}
