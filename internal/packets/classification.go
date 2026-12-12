package packets

import "fmt"

// Only the completed-lap column is needed at save time. Finish positions still
// come from the final SEND snapshot. Never delay or revise a sealed result for
// the classification packets the game may send tens of seconds later.
type FinalLapCounts struct {
	Completed map[int]int
}

func ParseFinalLapCounts(data []byte, h *PacketHeader) (*FinalLapCounts, error) {
	const rowSize = 46
	spec, ok := SpecFor(h.PacketFormat)
	if !ok || len(data) != PacketHeaderSize+1+spec.NumCars*rowSize {
		return nil, fmt.Errorf("invalid final classification length %d", len(data))
	}
	n := int(data[PacketHeaderSize])
	if n > spec.NumCars {
		return nil, fmt.Errorf("invalid final classification size %d", n)
	}
	result := &FinalLapCounts{Completed: make(map[int]int, n)}
	for i := 0; i < n; i++ {
		row := data[PacketHeaderSize+1+i*rowSize:]
		if row[5] >= 3 && row[5] <= 7 {
			result.Completed[i] = int(row[1])
		}
	}
	return result, nil
}
