package main

import "testing"

func TestParseStat(t *testing.T) {
	const fields = " S 1 7 7 0 -1 4194304 100 0 0 0 25 5 0 0 20 0 1 0 100 1000000 300 0 0"
	for name, stat := range map[string]string{
		"plain":           "7 (python3)" + fields,
		"hostile name":    "7 (a) S 1 1) (b)" + fields,
		"space in a name": "7 (my program)" + fields,
	} {
		t.Run(name, func(t *testing.T) {
			if cpu, kb := parseStat(stat); cpu != 300 || kb != 300*pageKB {
				t.Fatalf("got %d ms, %d KB", cpu, kb)
			}
		})
	}
	if cpu, kb := parseStat("7 (x) S"); cpu != 0 || kb != 0 {
		t.Fatal("a cut-off line must count as nothing")
	}
}
