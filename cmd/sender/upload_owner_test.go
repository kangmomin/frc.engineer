package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"frc.engineer/internal/races"
)

func TestPendingUploadsStayWithOriginalAccount(t *testing.T) {
	dir, logger := t.TempDir(), testUploadLogger()
	storage, err := races.NewFileStorage(dir, logger)
	if err != nil {
		t.Fatal(err)
	}
	var wrong, retried atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Authorization")
		if r.URL.Path == "/me" {
			account := "first"
			if key == "Bearer account-b" {
				account = "second"
			}
			json.NewEncoder(w).Encode(map[string]string{"id": account})
			return
		}
		switch key {
		case "Bearer account-a":
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		case "Bearer account-a-refreshed":
			retried.Add(1)
		default:
			wrong.Add(1)
		}
		json.NewEncoder(w).Encode(uploadResult{RaceID: "ingested"})
	}))
	defer server.Close()
	ctx := t.Context()
	owner := fetchUploadOwner(ctx, server.URL, "account-a")
	u := newUploadState(dir, logger)
	u.bindings.bind(ctx, owner)
	u.bindings.beginSession(51)
	s := newTestSummary(51, 1)
	s.Detail.FinalizeTrigger = "SEND"
	id, err := u.saveWithStableID(storage, 51, s)
	if err != nil {
		t.Fatal(err)
	}
	if _, status, err := u.uploadSealed(ctx, server.URL, "account-a", id, storage.Load); status != 503 || err == nil {
		t.Fatal(status, err)
	}
	data, err := os.ReadFile(u.sidecarPath(id))
	if err != nil || strings.Contains(string(data), "account-a") || strings.Contains(string(data), "first") {
		t.Fatal("owner metadata must not include credentials or names")
	}
	u = newUploadState(dir, logger)
	u.bindings.bind(ctx, fetchUploadOwner(ctx, server.URL, "account-b"))
	u.sweep(ctx, server.URL, "account-b", storage.Load)
	if _, _, err := u.uploadSealed(ctx, server.URL, "account-b", id, storage.Load); !errors.Is(err, errUploadOwner) {
		t.Fatalf("manual upload crossed owners: %v", err)
	}
	if wrong.Load() != 0 {
		t.Fatal("uploaded to a second account")
	}
	u.bindings.bind(ctx, fetchUploadOwner(ctx, server.URL, "account-a-refreshed"))
	u.sweep(ctx, server.URL, "account-a-refreshed", storage.Load)
	u.sweep(ctx, server.URL, "account-a-refreshed", storage.Load)
	if retried.Load() != 1 {
		t.Fatalf("expected one delivery after token refresh, got %d", retried.Load())
	}
}

func TestPairingSwitchCancelsActiveRequestAndKeepsCaptureWithFirstDriver(t *testing.T) {
	b := &uploadBindings{}
	ctx := t.Context()
	a := ownerFor("service", "t1", "a")
	b.bind(ctx, a)
	b.beginSession(32)
	pending, release, _, err := b.request(ctx, "service", "t1")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	b.bind(ctx, ownerFor("service", "t2", "b"))
	select {
	case <-pending.Done():
	case <-time.After(2 * time.Second):
		t.Fatal("old request did not stop")
	}
	if b.resolve(a) || b.sessionOwner(32) != a {
		t.Fatal("late response changed session owner")
	}
	if _, _, _, err := b.request(ctx, "service", "t1"); !errors.Is(err, errUploadOwner) {
		t.Fatal(err)
	}
	b.beginSession(33)
	if b.sessionOwner(33).matches(a) || ownerFor("other", "t1", "a").matches(a) {
		t.Fatal("unrelated identity accepted")
	}
}

func TestUnownedRecordingsRequireManualUpload(t *testing.T) {
	d, l := t.TempDir(), testUploadLogger()
	rs, err := races.NewFileStorage(d, l)
	if err != nil {
		t.Fatal(err)
	}
	u := newUploadState(d, l)
	var count atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		json.NewEncoder(w).Encode(uploadResult{RaceID: "legacy"})
	}))
	defer srv.Close()
	for _, uid := range []uint64{5, 6} {
		s := newTestSummary(uid, 1)
		s.Detail.FinalizeTrigger = "SEND"
		id, err := rs.Save(s)
		if err != nil {
			t.Fatal(err)
		}
		if uid == 5 {
			if err := u.writeSidecarDurable(id, &uploadSidecar{SealedAt: "before-owner-tracking"}); err != nil {
				t.Fatal(err)
			}
		}
		u.sweep(context.Background(), srv.URL, "paired", rs.Load)
		if count.Load() != int32(uid-5) {
			t.Fatal("unowned record uploaded automatically")
		}
		if _, _, err := u.uploadSealed(t.Context(), srv.URL, "paired", id, rs.Load); err != nil {
			t.Fatal(err)
		}
	}
	if count.Load() != 2 {
		t.Fatal(count.Load())
	}
}

func TestOfflineCheckpointKeepsKnownOwner(t *testing.T) {
	dir, logger := t.TempDir(), testUploadLogger()
	storage, err := races.NewFileStorage(dir, logger)
	if err != nil {
		t.Fatal(err)
	}
	owner := ownerFor("service", "device", "driver")
	u := newUploadState(dir, logger)
	id, err := u.saveOwned(storage, 61, newTestSummary(61, 1), owner)
	if err != nil {
		t.Fatal(err)
	}
	u = newUploadState(dir, logger)
	next, err := u.saveOwned(storage, 61, newTestSummary(61, 1, 2), ownerFor("service", "device", ""))
	if err != nil || next != id {
		t.Fatalf("same device lost its checkpoint: %q, %v", next, err)
	}
	sc, err := u.readSidecar(next)
	if err != nil || sc == nil || sc.Owner != owner || !sc.Owner.matches(ownerFor("service", "new-device", "driver")) {
		t.Fatalf("lost verified account after offline restart: %v", err)
	}
}

func TestFreshSaveDoesNotClobberUnindexedRecordingOrOrphanedSeal(t *testing.T) {
	dir, logger := t.TempDir(), testUploadLogger()
	store, err := races.NewFileStorage(dir, logger)
	if err != nil {
		t.Fatal(err)
	}
	u := newUploadState(dir, logger)
	original := newTestSummary(73, 1)
	original.ID = "old_73"
	if _, err := store.Save(original); err != nil {
		t.Fatal(err)
	}
	if err := u.writeSidecarDurable("orphan_74", &uploadSidecar{SealedAt: "earlier"}); err != nil {
		t.Fatal(err)
	}
	for uid, reserved := range map[uint64]string{73: "old_73", 74: "orphan_74"} {
		fresh := newTestSummary(uid, 2)
		fresh.ID = reserved
		id, err := u.saveOwned(store, uid, fresh, ownerFor("service", "token", "driver"))
		if err != nil || id == "" || id == reserved {
			t.Fatalf("name collision %q: id %q, %v", reserved, id, err)
		}
	}
	if sc, err := u.readSidecar("old_73"); err != nil || sc != nil {
		t.Fatal("fresh save claimed a pre-existing file")
	}
	if sc, err := u.readSidecar("orphan_74"); err != nil || sc == nil || sc.SealedAt != "earlier" {
		t.Fatal("fresh save overwrote a seal")
	}
}

func TestRecordingSurvivesOwnerWriteFailureAndNeedsReview(t *testing.T) {
	dir, logger := t.TempDir(), testUploadLogger()
	store, err := races.NewFileStorage(dir, logger)
	if err != nil {
		t.Fatal(err)
	}
	u := newUploadState(dir, logger)
	summary := newTestSummary(75, 1)
	summary.ID = "blocked_75"
	if err := os.Mkdir(u.sidecarPath(summary.ID)+".tmp", 0700); err != nil {
		t.Fatal(err)
	}
	owner := ownerFor("service", "token", "driver")
	id, err := u.saveOwned(store, 75, summary, owner)
	if err == nil || id != "blocked_75" {
		t.Fatalf("expected a saved recording and failed metadata, id=%q, err=%v", id, err)
	}
	if _, err := store.LoadSummary(id); err != nil {
		t.Fatal(err)
	}
	u.bindings.bind(t.Context(), owner)
	if _, _, err := u.uploadFor(t.Context(), "service", "token", id, store.LoadSummary, true); !errors.Is(err, errUploadDeferred) {
		t.Fatalf("unowned file eligible for automatic upload: %v", err)
	}
}
