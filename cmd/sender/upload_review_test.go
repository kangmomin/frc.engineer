package main

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"frc.engineer/internal/races"
)

func TestReviewAndClaimOneUnassignedRace(t *testing.T) {
	ctx, dir, log := t.Context(), t.TempDir(), testUploadLogger()
	store, err := races.NewFileStorage(dir, log)
	if err != nil {
		t.Fatal(err)
	}
	u := newUploadState(dir, log)
	var requests atomic.Int32
	auth := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/me" {
			json.NewEncoder(w).Encode(map[string]string{"id": "account-id", "persona": "Local Driver"})
			return
		}
		requests.Add(1)
		json.NewEncoder(w).Encode(uploadResult{RaceID: "uploaded"})
	}))
	defer auth.Close()
	const token = "local-device"
	own := ownerFor(auth.URL, token, "account-id")
	other := ownerFor(auth.URL, "different", "other-account")
	u.bindings.bind(ctx, own)
	for i, name := range []string{"legacy", "retry", "other", "done", "busy", "corrupt"} {
		s := newTestSummary(uint64(i+1), 1)
		s.Detail.FinalizeTrigger = "SEND"
		if name == "busy" {
			s.Detail.FinalizeTrigger = "idle-timeout"
		}
		s.ID = name
		if _, err := store.Save(s); err != nil {
			t.Fatal(err)
		}
	}
	for id, sc := range map[string]uploadSidecar{
		"retry": {Owner: own, SealedAt: "sealed"},
		"other": {Owner: other},
		"done":  {UploadedAt: "completed"},
	} {
		if err := u.writeSidecarDurable(id, &sc); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(u.sidecarPath("corrupt"), []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	handler := u.reviewHandler(func() (string, string) { return auth.URL, token }, func() (*races.FileStorage, error) { return store, nil })
	review := func() uploadReview {
		t.Helper()
		w := httptest.NewRecorder()
		handler(w, httptest.NewRequest(http.MethodGet, "/api/upload/pending", nil))
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(w.Code)
		}
		for _, secret := range []string{token, own.Device, own.Account, "account-id", "other-account"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatal("review exposed owner credentials")
			}
		}
		var res uploadReview
		if err := json.Unmarshal(w.Body.Bytes(), &res); err != nil {
			t.Fatal(err)
		}
		return res
	}
	for _, proof := range []string{"", "expired"} {
		load := u.reviewedLoader(auth.URL, token, proof, store.LoadSummary)
		if _, err := load("missing"); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("missing recording should be not found: %v", err)
		}
	}
	reviewed := review()
	if reviewed.AccountName != "Local Driver" || len(reviewed.Items) != 2 ||
		reviewed.Items[0].ID != "retry" || reviewed.Items[0].Unassigned ||
		reviewed.Items[1].ID != "legacy" || !reviewed.Items[1].Unassigned || reviewed.Items[1].Confirmation == "" {
		t.Fatalf("unexpected review: %+v", reviewed)
	}
	send := func(device, proof string) error {
		load := u.reviewedLoader(auth.URL, device, proof, store.LoadSummary)
		_, _, err := u.uploadSealed(ctx, auth.URL, device, "legacy", load)
		return err
	}
	if !errors.Is(send(token, ""), errUploadReview) || !errors.Is(send(token, reviewed.Items[0].Confirmation), errUploadReview) {
		t.Fatal("explicit selection not enforced")
	}
	proof := reviewed.Items[1].Confirmation
	u.bindings.bind(ctx, other)
	if !errors.Is(send("different", proof), errUploadReview) {
		t.Fatal("changed account used stale confirmation")
	}
	u.bindings.bind(ctx, own)
	f, err := os.OpenFile(filepath.Join(dir, "legacy.json"), os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.WriteString(" ")
	f.Close()
	if err != nil {
		t.Fatal(err)
	}
	if !errors.Is(send(token, proof), errUploadReview) {
		t.Fatal("changed file used stale confirmation")
	}
	if requests.Load() != 0 {
		t.Fatal("unconfirmed request reached upload endpoint")
	}
	if err := send(token, review().Items[1].Confirmation); err != nil {
		t.Fatal(err)
	}
	if got := review(); len(got.Items) != 1 || got.Items[0].ID != "retry" || requests.Load() != 1 {
		t.Fatal("claim should remove exactly the selected recording")
	}
	u.bindings.bind(ctx, other)
	if !errors.Is(send("different", ""), errUploadOwner) {
		t.Fatal("claimed record became transferable")
	}
}
