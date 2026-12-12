package packets

import "testing"

func TestFinalLapCountsFormats(t *testing.T) {
	for _, format := range []uint16{2025, 2026} {
		spec, _ := SpecFor(format)
		data := make([]byte, PacketHeaderSize+1+spec.NumCars*46)
		data[PacketHeaderSize] = byte(spec.NumCars)
		offset := PacketHeaderSize + 1 + (spec.NumCars-1)*46
		data[offset+1], data[offset+5] = 4, 7
		header := &PacketHeader{PacketFormat: format}
		got, err := ParseFinalLapCounts(data, header)
		if err != nil || len(got.Completed) != 1 || got.Completed[spec.NumCars-1] != 4 {
			t.Fatalf("format %d: %v / %v", format, got, err)
		}
		if _, err := ParseFinalLapCounts(data[:len(data)-1], header); err == nil {
			t.Fatal("truncated packet accepted")
		}
		data[PacketHeaderSize]++
		if _, err := ParseFinalLapCounts(data, header); err == nil {
			t.Fatal("invalid car count accepted")
		}
	}
}
