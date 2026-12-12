package telemetry

import (
	"frc.engineer/internal/dto"
)

// RaceSummarySnapshot runs on the packet processor. It captures everything the
// writer needs, including replay, owner and settings, before the next packet
// can reset those fields. Its returned job owns the snapshot.
type RaceSummarySnapshot func(sessionUID uint64, counts RaceSummaryCounts, timeline []dto.RaceControlNotification, state *dto.PitwallState, detail *dto.RaceDetailInput) func() error

// SetRaceSummaryWriter installs the ordered background writer before Start.
// Direct (non-Start) processor calls still run the job synchronously.
func (p *Processor) SetRaceSummaryWriter(snapshot RaceSummarySnapshot) {
	p.snapshotSummary = snapshot
}

// One active write and at most two queued checkpoints (RCWN, CHQF, SEND).
// Backpressure is preferable to discarding a final result under sustained I/O
// failure. No writer survives Done, including after channel closure.
func (p *Processor) startSummaryWriter() func() {
	if p.snapshotSummary == nil {
		return func() {}
	}
	jobs := make(chan func(), 2)
	p.summaryJobs = jobs
	done := make(chan struct{})
	go func() {
		defer close(done)
		for write := range jobs {
			write()
		}
	}()
	return func() {
		close(jobs)
		<-done
		p.summaryJobs = nil
	}
}

func (p *Processor) writeSummary(sessionUID uint64, trigger string, final bool, job func() error) bool {
	if err := job(); err != nil {
		p.logger.Error("failed to save race summary", "sessionUID", sessionUID, "trigger", trigger, "error", err)
		p.raceSummaryMu.Lock()
		if p.raceSummarySession == sessionUID {
			if final {
				p.raceSummarySaved = false
				p.finalSavePending = trigger
			} else if trigger == "idle-timeout" {
				p.retryIdle = true
			}
		}
		p.raceSummaryMu.Unlock()
		return false
	}
	p.logger.Info("race summary saved", "sessionUID", sessionUID, "trigger", trigger, "final", final)
	return true
}
