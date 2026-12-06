package migration

import (
	"errors"
	"testing"
)

func TestParseSemVerValid(t *testing.T) {
	cases := []struct {
		raw  string
		want SemVer
	}{
		{"0.0.0", SemVer{0, 0, 0}},
		{"0.1.0", SemVer{0, 1, 0}},
		{"0.2.5", SemVer{0, 2, 5}},
		{"1.23.456", SemVer{1, 23, 456}},
		{"  2.0.10  ", SemVer{2, 0, 10}},
	}
	for _, tc := range cases {
		got, err := ParseSemVer(tc.raw)
		if err != nil {
			t.Errorf("ParseSemVer(%q) unexpected error: %v", tc.raw, err)
			continue
		}
		if got != tc.want {
			t.Errorf("ParseSemVer(%q) = %+v, want %+v", tc.raw, got, tc.want)
		}
	}
}

func TestParseSemVerInvalid(t *testing.T) {
	invalid := []string{
		"",
		"0.1",
		"0.1.0.0",
		"v0.1.0",
		"0.1.0-beta.1",
		"-1.0.0",
		"0.+1.0",
		"0..1",
		"a.b.c",
	}
	for _, raw := range invalid {
		if _, err := ParseSemVer(raw); !errors.Is(err, ErrInvalidVersion) {
			t.Errorf("ParseSemVer(%q) err = %v, want ErrInvalidVersion", raw, err)
		}
	}
}

func TestSemVerCompare(t *testing.T) {
	ordered := []string{"0.0.0", "0.1.0", "0.1.1", "0.2.5", "0.2.10", "0.3.0", "0.4.0", "1.0.0"}
	for i := 0; i < len(ordered); i++ {
		a, _ := ParseSemVer(ordered[i])
		if a.Compare(a) != 0 {
			t.Fatalf("%s Compare self != 0", ordered[i])
		}
		for j := i + 1; j < len(ordered); j++ {
			b, _ := ParseSemVer(ordered[j])
			if a.Compare(b) != -1 {
				t.Errorf("expected %s < %s", ordered[i], ordered[j])
			}
			if b.Compare(a) != 1 {
				t.Errorf("expected %s > %s", ordered[j], ordered[i])
			}
		}
	}
}
