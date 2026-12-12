package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"frc.engineer/internal/races"
)

var errUploadReview = errors.New("upload selection changed or needs confirmation")

// Local settings only. The DataChannel archive never receives pairing data.
// A missing sidecar is not evidence that a file belongs to the current driver.
type uploadReviewItem struct {
	ID           string `json:"id"`
	SavedAtLocal string `json:"savedAtLocal"`
	TrackName    string `json:"trackName"`
	SessionType  string `json:"sessionType"`
	PlayerName   string `json:"playerName"`
	Unassigned   bool   `json:"unassigned"`
	Confirmation string `json:"confirmation"`
}

type uploadReview struct {
	AccountName string             `json:"accountName"`
	Items       []uploadReviewItem `json:"items"`
}

// Tie an explicit choice to this device pairing and file revision. A re-pair
// or late checkpoint must not turn a stale selection into a different
// upload. No raw platform token or durable identifier goes to the UI.
func uploadConfirmation(device, id string, info os.FileInfo) string {
	mac := hmac.New(sha256.New, []byte(device))
	fmt.Fprintf(mac, "%s\x00%d\x00%d", id, info.Size(), info.ModTime().UnixNano())
	return hex.EncodeToString(mac.Sum(nil))
}

func (u *uploadState) pendingUploads(list []races.RaceListItem, owner uploadOwner) []uploadReviewItem {
	items := make([]uploadReviewItem, 0)
	for _, item := range list {
		id := item.ID
		if !races.IsSafeID(id) {
			continue
		}
		// Enumeration is advisory. uploadFor checks the owner again and the
		// reviewed loader rechecks the file while holding the save lock.
		sc, err := u.readSidecar(id)
		if err != nil || (sc != nil && sc.UploadedAt != "") {
			continue
		}
		unassigned := sc == nil || sc.Owner == (uploadOwner{})
		if !unassigned && !sc.Owner.matches(owner) {
			continue
		}
		info, err := os.Lstat(filepath.Join(u.dir, id+".json"))
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		if item.FinalizeTrigger != "" && !isFinalClassTrigger(item.FinalizeTrigger) && time.Since(info.ModTime()) < sweepCheckpointHold {
			continue
		}
		items = append(items, uploadReviewItem{
			ID: id, TrackName: item.TrackName, SessionType: item.SessionType, PlayerName: item.PlayerName,
			SavedAtLocal: item.SavedAtLocal, Unassigned: unassigned,
			Confirmation: uploadConfirmation(owner.Device, id, info),
		})
	}
	return items
}

func (u *uploadState) reviewHandler(
	settings func() (base, token string),
	storage func() (*races.FileStorage, error),
) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		base, token := settings()
		ctx, release, active, err := u.bindings.request(r.Context(), base, token)
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			json.NewEncoder(w).Encode(map[string]string{"error": "먼저 기기를 페어링하세요."})
			return
		}
		defer release()
		owner, name := fetchUploadIdentity(ctx, base, token)
		if owner.Account == "" || !owner.matches(active) || !u.bindings.resolve(owner) {
			w.WriteHeader(http.StatusBadGateway)
			json.NewEncoder(w).Encode(map[string]string{"error": "연결된 계정을 확인할 수 없습니다. 네트워크와 페어링을 확인하세요."})
			return
		}
		if name == "" {
			name = "현재 페어링된 계정"
		}
		rs, err := storage()
		var list []races.RaceListItem
		if err == nil {
			list, err = rs.List()
		}
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			json.NewEncoder(w).Encode(map[string]string{"error": "저장된 경기 목록을 불러오지 못했습니다."})
			return
		}
		items := u.pendingUploads(list, owner)
		if ctx.Err() != nil {
			w.WriteHeader(http.StatusConflict)
			json.NewEncoder(w).Encode(map[string]string{"error": "페어링이 변경됐습니다. 목록을 다시 확인하세요."})
			return
		}
		json.NewEncoder(w).Encode(uploadReview{AccountName: name, Items: items})
	}
}

// This loader is called under uploadState.mu, just before sealing. Existing
// clients can still retry their own files without a review token.
func (u *uploadState) reviewedLoader(base, token, confirmation string, load func(string) (*races.RaceSummary, error)) func(string) (*races.RaceSummary, error) {
	return func(id string) (*races.RaceSummary, error) {
		info, err := os.Lstat(filepath.Join(u.dir, id+".json"))
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, errUploadReview
		}
		if confirmation == "" {
			sc, err := u.readSidecar(id)
			if err != nil {
				return nil, err
			}
			if sc == nil || sc.Owner.Device == "" {
				return nil, errUploadReview
			}
		} else {
			expected := uploadConfirmation(ownerFor(base, token, "").Device, id, info)
			if !hmac.Equal([]byte(confirmation), []byte(expected)) {
				return nil, errUploadReview
			}
		}
		return load(id)
	}
}
