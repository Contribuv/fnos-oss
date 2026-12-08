package main

import "log/slog"

const (
	// defaultGatewayGroup owns the admin console socket. fnOS serves the
	// unified gateway from nginx workers running as www-data, and connecting to
	// a Unix socket needs write permission on the socket file.
	defaultGatewayGroup = "www-data"
	// defaultGatewayUser is the account those workers connect from.
	defaultGatewayUser = "www-data"
)

// gatewaySocketOptions describes how the admin console binds its Unix socket.
type gatewaySocketOptions struct {
	Path    string
	Group   string
	DevMode bool
	Logger  *slog.Logger
}
