package rtc

import (
	"context"
	"time"

	"github.com/pion/webrtc/v4"
)

// Guarded by PeerManager.mu. A single worker and one pending result per peer
// bound memory regardless of how long an archive transfer occupies the channel.
type resultDelivery struct {
	running bool
	pending []byte
	cancel  context.CancelFunc
}

func (d *resultDelivery) reset() {
	d.pending = nil
	if d.cancel != nil {
		d.cancel()
		d.cancel = nil
	}
}

// ObserveSession runs before the processor emits live frames for a new UID.
// It also rejects a previous session's save that finishes on disk later.
func (b *DataChannelBroadcaster) ObserveSession(uid uint64) {
	pm := b.peerManager
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if uid == 0 || pm.resultSession == uid {
		return
	}
	pm.resultSession, pm.resultFinal = uid, false
	for _, meta := range pm.peerMeta {
		meta.result.reset()
	}
}

func (pm *PeerManager) queueRaceResult(uid uint64, final bool, payload []byte) {
	pm.mu.Lock()
	defer pm.mu.Unlock()
	if pm.resultSession != 0 && uid != pm.resultSession {
		return
	}
	if pm.resultFinal && !final {
		return
	}
	pm.resultFinal = final
	for id, ch := range pm.channels {
		meta := pm.peerMeta[id]
		if meta == nil || ch.ReadyState() != webrtc.DataChannelStateOpen {
			continue
		}
		// A newer checkpoint or SEND supersedes a blocked provisional result.
		d := &meta.result
		d.reset()
		d.pending = payload
		if !d.running {
			d.running = true
			go pm.deliverRaceResults(id, meta, ch)
		}
	}
}

func (pm *PeerManager) deliverRaceResults(id string, meta *peerMeta, ch *webrtc.DataChannel) {
	for {
		pm.mu.Lock()
		d := &meta.result
		if d.pending == nil || pm.peerMeta[id] != meta || pm.channels[id] != ch {
			d.running = false
			d.reset()
			pm.mu.Unlock()
			return
		}
		payload := d.pending
		ctx, cancel := context.WithCancel(context.Background())
		d.pending, d.cancel = nil, cancel
		pm.mu.Unlock()

		err := sendDataChannelWithContext(ctx, ch, &meta.reliableSendMu, len(payload), 5*time.Second, func() error {
			return ch.Send(payload)
		})
		if err != nil && ctx.Err() == nil {
			pm.logger.Warn("race result delivery failed", "peerId", id, "error", err)
		}
		cancel()
	}
}
