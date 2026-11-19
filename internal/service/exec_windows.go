//go:build windows

package service

import (
	"context"
	"os/exec"
	"strings"
	"syscall"
)

func configureHiddenCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow: true,
	}
}

func buildNPMCommand(ctx context.Context, npmPath string, args ...string) *exec.Cmd {
	lower := strings.ToLower(npmPath)
	var cmd *exec.Cmd
	if strings.HasSuffix(lower, ".cmd") || strings.HasSuffix(lower, ".bat") {
		cmdArgs := append([]string{"/c", npmPath}, args...)
		cmd = exec.CommandContext(ctx, "cmd.exe", cmdArgs...)
	} else {
		cmd = exec.CommandContext(ctx, npmPath, args...)
	}
	configureHiddenCommand(cmd)
	return cmd
}
