package migration

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// ErrInvalidVersion is returned when a version string is not a valid 3-part MAJOR.MINOR.PATCH semver.
var ErrInvalidVersion = errors.New("invalid semver version")

// SemVer represents a strict 3-part numeric semantic version (MAJOR.MINOR.PATCH).
type SemVer struct {
	Major int
	Minor int
	Patch int
}

// ParseSemVer parses a strict "MAJOR.MINOR.PATCH" version string containing three non-negative integers.
func ParseSemVer(raw string) (SemVer, error) {
	trimmed := strings.TrimSpace(raw)
	parts := strings.Split(trimmed, ".")
	if len(parts) != 3 {
		return SemVer{}, fmt.Errorf("%w %q: expected MAJOR.MINOR.PATCH", ErrInvalidVersion, raw)
	}

	nums := make([]int, 3)
	for i, part := range parts {
		if part == "" {
			return SemVer{}, fmt.Errorf("%w %q: empty version component", ErrInvalidVersion, raw)
		}
		for j := 0; j < len(part); j++ {
			if part[j] < '0' || part[j] > '9' {
				return SemVer{}, fmt.Errorf("%w %q: non-numeric version component %q", ErrInvalidVersion, raw, part)
			}
		}
		n, err := strconv.Atoi(part)
		if err != nil || n < 0 {
			return SemVer{}, fmt.Errorf("%w %q: invalid integer component %q", ErrInvalidVersion, raw, part)
		}
		nums[i] = n
	}

	return SemVer{
		Major: nums[0],
		Minor: nums[1],
		Patch: nums[2],
	}, nil
}

// String formats the version as "MAJOR.MINOR.PATCH".
func (v SemVer) String() string {
	return fmt.Sprintf("%d.%d.%d", v.Major, v.Minor, v.Patch)
}

// Compare returns -1 if v < other, 0 if v == other, or +1 if v > other.
func (v SemVer) Compare(other SemVer) int {
	if v.Major != other.Major {
		if v.Major < other.Major {
			return -1
		}
		return 1
	}
	if v.Minor != other.Minor {
		if v.Minor < other.Minor {
			return -1
		}
		return 1
	}
	if v.Patch != other.Patch {
		if v.Patch < other.Patch {
			return -1
		}
		return 1
	}
	return 0
}
