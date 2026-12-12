package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestUnreadableConfigIsProtectedUntilRestart(t *testing.T) {
	for _, raw := range []string{"", "null", "[1]", "{", `{"udpPort":"wrong"}`} {
		path := filepath.Join(t.TempDir(), "sender-config.json")
		if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		store, cfg := openSenderConfig(path)
		if store.readErr == nil || cfg != nil || store.problem() == "" {
			t.Fatalf("read accepted %q", raw)
		}
		if err := store.save(senderConfig{UDPPort: 20777}); err == nil {
			t.Fatal("write was not prevented")
		}
		if data, err := os.ReadFile(path); err != nil || string(data) != raw {
			t.Fatal("changed broken file")
		}
		h := store.protect(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) }))
		for _, route := range []string{"/api/config", "/api/local-ops", "/api/upload/pair", "/api/radio/settings", "/api/status"} {
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest("POST", route, nil))
			if route == "/api/status" {
				if w.Code != http.StatusNoContent {
					t.Fatal("status must remain available")
				}
			} else if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "sender-config.json") {
				t.Fatal(route, w.Code)
			}
		}
		if err := os.WriteFile(path, []byte(`{"udpPort":55123}`), 0600); err != nil {
			t.Fatal(err)
		}
		if err := store.save(senderConfig{UDPPort: 1}); err == nil {
			t.Fatal("stale instance overwrote repaired config")
		}
		restarted, cfg := openSenderConfig(path)
		if restarted.readErr != nil || cfg == nil || cfg.UDPPort != 55123 {
			t.Fatal("could not load repaired config")
		}
	}
}

func TestFirstRunAndFailedUpdateKeepLastConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data", "sender-config.json")
	store, cfg := openSenderConfig(path)
	if store.readErr != nil || cfg != nil || store.problem() != "" {
		t.Fatal("first run blocked")
	}
	if err := store.save(senderConfig{UDPPort: 54211}); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path+".tmp", 0700); err != nil {
		t.Fatal(err)
	}
	if err := store.save(senderConfig{UDPPort: 54212}); err == nil {
		t.Fatal("write failed silently")
	}
	restarted, cfg := openSenderConfig(path)
	if restarted.readErr != nil || cfg == nil || cfg.UDPPort != 54211 {
		t.Fatal("previous config lost")
	}
	blocked, _ := openSenderConfig(path + ".tmp")
	if blocked.readErr == nil {
		t.Fatal("directory treated as missing file")
	}
}
