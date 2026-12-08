//go:build !linux

package main

import (
	"net"
	"os"
)

const (
	gatewaySocketMode  = 0o660
	fallbackSocketMode = 0o666
)

// listenGatewaySocket is only used on non-Linux Unix hosts during development.
// fnOS always runs the gateway on Linux, where socket_linux.go also pins the
// connecting uid to the web server.
func listenGatewaySocket(opts gatewaySocketOptions) (net.Listener, error) {
	ln, err := net.Listen("unix", opts.Path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(opts.Path, gatewaySocketMode); err != nil {
		if fallbackErr := os.Chmod(opts.Path, fallbackSocketMode); fallbackErr != nil {
			opts.Logger.Error("cannot set gateway socket permissions", "path", opts.Path, "error", fallbackErr)
		} else {
			opts.Logger.Warn("cannot restrict the gateway socket", "path", opts.Path, "error", err)
		}
	}
	return ln, nil
}
