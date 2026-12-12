package main

import (
	"context"
	"fmt"

	"frc.engineer/internal/dto"
	"frc.engineer/internal/races"
)

// Leave room for live data even at the 128 KiB buffered-amount threshold.
// Apply this budget to the complete MessagePack response, including request ID.
const replayChunkBytes = 48 * 1024

// A legacy file can contain an entire unsampled lap. Keep both endpoints and
// the original coordinate bounds. Never change the source file or shared map.
func replayMapSample(src *dto.TrackMapDTO, limit int) *dto.TrackMapDTO {
	if src == nil || len(src.Points) <= limit {
		return src
	}
	if limit < 2 {
		return nil
	}
	out := *src
	out.Points = make([]dto.TrackPointDTO, limit)
	for i := range out.Points {
		out.Points[i] = src.Points[i*(len(src.Points)-1)/(limit-1)]
	}
	return &out
}

// fitReplayMap also handles older frames carrying an inline track map.
// Check encoded lengths, not an assumed number of bytes per point.
func fitReplayMap(track **dto.TrackMapDTO, value func() any, budget int) (int, error) {
	src := *track
	for limit := 1600; ; limit /= 2 {
		*track = replayMapSample(src, limit)
		data, err := dto.MsgpackMarshal(value())
		if err != nil {
			return 0, err
		}
		if len(data) <= budget {
			return len(data), nil
		}
		if *track == nil {
			return 0, fmt.Errorf("replay payload exceeds %d bytes without a track map", budget)
		}
		limit = min(limit, len((*track).Points))
		if limit == 0 {
			src = nil
		}
	}
}

func streamRaceReplay(ctx context.Context, storage *races.FileStorage, requestID, raceID string, send func(dto.WSResponse) error) error {
	// MessagePack uses a one-byte fixarray header through 15 items, so adding
	// the individual sizes is exact. Encode each frame once for sizing instead
	// of re-encoding the whole growing batch on every iteration.
	const maxBatchFrames = 15
	batch := make([]races.ReplayFrame, 0, maxBatchFrames)
	frameCount := 0
	chunk := func(frames []races.ReplayFrame) dto.WSResponse {
		return dto.WSResponse{Type: dto.MessageTypeRaceReplayChunk, RequestID: requestID, Data: map[string]any{"frames": frames}}
	}
	header, err := dto.MsgpackMarshal(chunk(batch))
	if err != nil {
		return err
	}
	budget := replayChunkBytes - len(header)
	size := 0
	flush := func() error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if len(batch) == 0 {
			return nil
		}
		if err := send(chunk(batch)); err != nil {
			return err
		}
		batch = make([]races.ReplayFrame, 0, maxBatchFrames)
		size = 0
		return nil
	}
	err = storage.WalkReplayContext(ctx, raceID, func(meta races.ReplayStreamMeta) error {
		msg := func() dto.WSResponse {
			return dto.WSResponse{Type: dto.MessageTypeRaceReplayMeta, RequestID: requestID, Data: meta}
		}
		if _, err := fitReplayMap(&meta.TrackMap, func() any { return msg() }, replayChunkBytes); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return send(msg())
	}, func(frame races.ReplayFrame) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		var track *dto.TrackMapDTO
		if frame.Pitwall != nil {
			track = frame.Pitwall.TrackMap
		}
		n, err := fitReplayMap(&track, func() any {
			if frame.Pitwall != nil {
				frame.Pitwall.TrackMap = track
			}
			return frame
		}, budget)
		if err != nil {
			return fmt.Errorf("replay frame %d: %w", frameCount, err)
		}
		if len(batch) == maxBatchFrames || size+n > budget {
			if err := flush(); err != nil {
				return err
			}
		}
		batch = append(batch, frame)
		size += n
		frameCount++
		return nil
	})
	if err != nil {
		return err
	}
	if err := flush(); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return send(dto.WSResponse{Type: dto.MessageTypeRaceReplayDone, RequestID: requestID, Data: map[string]any{"frameCount": frameCount}})
}
