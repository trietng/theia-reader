//go:build !windows

package service

import (
	"context"
	"os/exec"
)

func configureHiddenCommand(_ *exec.Cmd) {}

func buildNPMCommand(ctx context.Context, npmPath string, args ...string) *exec.Cmd {
	return exec.CommandContext(ctx, npmPath, args...)
}
