package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
)

// A missing file is a first run. If the existing configuration is unreadable,
// keep telemetry available but don't persist defaults or consume a pairing
// code until the driver has repaired the file and restarted the process.
type senderConfigStore struct {
	path    string
	readErr error
}

const senderConfigReadError = "기존 설정 파일을 읽지 못했습니다. data/sender-config.json의 내용과 읽기 권한을 확인한 뒤 Sender를 다시 시작하세요. 기존 파일은 변경하지 않았습니다."

func openSenderConfig(path string) (senderConfigStore, *senderConfig) {
	store := senderConfigStore{path: path}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return store, nil
	}
	var saved *senderConfig
	if err == nil {
		err = json.Unmarshal(data, &saved)
		if err == nil && saved == nil {
			err = errors.New("configuration must be an object")
		}
	}
	if err != nil {
		store.readErr = err
		return store, nil
	}
	return store, saved
}

func (s senderConfigStore) problem() string {
	if s.readErr != nil {
		return senderConfigReadError
	}
	return ""
}

func (s senderConfigStore) protect(next http.Handler) http.Handler {
	if s.readErr == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/config", "/api/local-ops", "/api/radio/settings", "/api/upload/pair":
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": senderConfigReadError})
		default:
			next.ServeHTTP(w, r)
		}
	})
}

func (s senderConfigStore) save(cfg senderConfig) error {
	if s.readErr != nil {
		return fmt.Errorf("settings were not loaded: %w", s.readErr)
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	return writeSenderJSON(s.path, data)
}

// Both settings and upload ownership are serialized by their callers.
// Finish and flush the replacement before publishing any in-memory change.
func writeSenderJSON(path string, data []byte) error {
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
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
