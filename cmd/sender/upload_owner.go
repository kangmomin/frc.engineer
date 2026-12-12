package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// A sealed or pending race is never transferable between accounts. Store hashes
// only in local metadata. On old/offline platforms the exact device token is a
// narrower identity until an authenticated /me response supplies the account.
type uploadOwner struct {
	Device  string `json:"device,omitempty"`
	Account string `json:"account,omitempty"`
}

func ownerDigest(base, kind, value string) string {
	if value == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(strings.TrimRight(base, "/") + "\x00" + kind + "\x00" + value))
	return hex.EncodeToString(sum[:])
}

func ownerFor(base, token, account string) uploadOwner {
	if token == "" {
		return uploadOwner{}
	}
	return uploadOwner{Device: ownerDigest(base, "device", token), Account: ownerDigest(base, "account", account)}
}

func (o uploadOwner) matches(other uploadOwner) bool {
	if o.Account != "" && other.Account != "" {
		return o.Account == other.Account
	}
	return o.Device != "" && o.Device == other.Device
}

func fetchUploadOwner(ctx context.Context, base, token string) uploadOwner {
	owner, _ := fetchUploadIdentity(ctx, base, token)
	return owner
}

func fetchUploadIdentity(ctx context.Context, base, token string) (uploadOwner, string) {
	owner := ownerFor(base, token, "")
	if token == "" {
		return owner, ""
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/me", nil)
	if err != nil {
		return owner, ""
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return owner, ""
	}
	defer resp.Body.Close()
	var me struct {
		ID      string `json:"id"`
		Persona string `json:"persona"`
	}
	if resp.StatusCode == http.StatusOK && json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&me) == nil {
		owner.Account = ownerDigest(base, "account", strings.TrimSpace(me.ID))
	}
	return owner, strings.TrimSpace(me.Persona)
}

var errUploadOwner = errors.New("recording belongs to another pairing")

// Independent of the archive lock. A new pairing can cancel a pending request
// even while a checkpoint or a replay is being saved.
type uploadBindings struct {
	mu       sync.Mutex
	active   uploadOwner
	lifetime context.Context
	cancel   context.CancelFunc
	session  uint64
	captured uploadOwner
}

func (b *uploadBindings) bind(parent context.Context, owner uploadOwner) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.cancel != nil {
		b.cancel()
	}
	b.lifetime, b.cancel = context.WithCancel(parent)
	b.active = owner
}

func (b *uploadBindings) beginSession(uid uint64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.session, b.captured = uid, b.active
}

func (b *uploadBindings) sessionOwner(uid uint64) uploadOwner {
	b.mu.Lock()
	defer b.mu.Unlock()
	if uid != 0 && uid == b.session {
		return b.captured
	}
	return b.active
}

func (b *uploadBindings) current() uploadOwner {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.active
}

// A lookup started before re-pairing must not replace the new identity.
func (b *uploadBindings) resolve(owner uploadOwner) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if owner.Device == "" || b.active.Device != owner.Device {
		return false
	}
	if owner.Account != "" {
		b.active = owner
		if b.captured.Device == owner.Device {
			b.captured = owner
		}
	}
	return true
}

func (b *uploadBindings) request(ctx context.Context, base, token string) (context.Context, context.CancelFunc, uploadOwner, error) {
	owner := ownerFor(base, token, "")
	b.mu.Lock()
	defer b.mu.Unlock()
	if owner.Device == "" {
		return nil, nil, uploadOwner{}, errUploadOwner
	}
	if b.lifetime == nil {
		return ctx, func() {}, owner, nil
	}
	if b.active.Device != owner.Device || b.lifetime.Err() != nil {
		return nil, nil, uploadOwner{}, errUploadOwner
	}
	req, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(b.lifetime, cancel)
	return req, func() { stop(); cancel() }, b.active, nil
}
