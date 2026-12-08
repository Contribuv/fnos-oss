//go:build linux

package main

import (
	"log/slog"
	"net"
	"os"
	"os/user"
	"strconv"
	"syscall"
)

const (
	gatewaySocketMode  = 0o660
	fallbackSocketMode = 0o666
)

// listenGatewaySocket binds the admin console to the fnOS unified gateway
// socket. fnOS validates the NAS session and injects the X-Trim-* headers at
// the gateway, so the socket file is all that separates that gateway from any
// other local process: anything able to open it can forge an admin identity and
// read the S3 secret keys from /api/keys.
//
// The socket is created under a restrictive umask, handed to the web server's
// group, and limited to 0660 instead of the world-writable mode the fnOS
// samples use.
func listenGatewaySocket(opts gatewaySocketOptions) (net.Listener, error) {
	old := syscall.Umask(0o077)
	ln, err := net.Listen("unix", opts.Path)
	syscall.Umask(old)
	if err != nil {
		return nil, err
	}
	secureGatewaySocket(opts)
	if opts.DevMode {
		// Local development talks to the socket directly with curl.
		return ln, nil
	}
	return guardGatewayPeers(ln, opts.Logger), nil
}

// secureGatewaySocket moves the socket into the fnOS web group. If that fails
// the socket falls back to 0666: a socket the gateway cannot open is
// indistinguishable from a dead service, so keeping the console reachable
// wins, but the weakened mode is logged loudly.
func secureGatewaySocket(opts gatewaySocketOptions) {
	group := opts.Group
	if group == "" {
		group = defaultGatewayGroup
	}
	err := os.Chmod(opts.Path, gatewaySocketMode)
	if err == nil {
		var g *user.Group
		if g, err = user.LookupGroup(group); err == nil {
			var gid int
			if gid, err = strconv.Atoi(g.Gid); err == nil {
				err = os.Chown(opts.Path, -1, gid)
			}
		}
	}
	if err == nil {
		opts.Logger.Info("gateway socket secured", "path", opts.Path, "group", group, "mode", "0660")
		return
	}
	if chmodErr := os.Chmod(opts.Path, fallbackSocketMode); chmodErr != nil {
		opts.Logger.Error("cannot set gateway socket permissions", "path", opts.Path, "error", chmodErr)
		return
	}
	opts.Logger.Warn("cannot restrict the gateway socket to the fnOS web group; falling back to a world-accessible socket",
		"path", opts.Path, "group", group, "error", err)
}

// guardGatewayPeers rejects local processes that are not the fnOS web server.
// Group access alone would let any other package that joins www-data (for
// example to read certificates) forge the X-Trim-* headers.
func guardGatewayPeers(ln net.Listener, logger *slog.Logger) net.Listener {
	web, err := user.Lookup(defaultGatewayUser)
	if err != nil {
		logger.Warn("cannot resolve the fnOS web user; accepting any socket group member",
			"user", defaultGatewayUser, "error", err)
		return ln
	}
	uid, err := strconv.ParseUint(web.Uid, 10, 32)
	if err != nil {
		logger.Warn("cannot parse the fnOS web user id; accepting any socket group member",
			"user", defaultGatewayUser, "error", err)
		return ln
	}
	return &peerGuardListener{
		Listener: ln,
		allowed:  map[uint32]bool{0: true, uint32(uid): true},
		logger:   logger,
	}
}

type peerGuardListener struct {
	net.Listener
	allowed map[uint32]bool
	logger  *slog.Logger
}

func (l *peerGuardListener) Accept() (net.Conn, error) {
	for {
		conn, err := l.Listener.Accept()
		if err != nil {
			return nil, err
		}
		uid, ok := peerUID(conn)
		if !ok || l.allowed[uid] {
			return conn, nil
		}
		_ = conn.Close()
		l.logger.Warn("rejected gateway socket client",
			"uid", uid, "reason", "not the fnOS web server")
	}
}

// peerUID returns the uid of the process on the other end of a Unix socket.
func peerUID(conn net.Conn) (uint32, bool) {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return 0, false
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return 0, false
	}
	var (
		uid     uint32
		credErr error
	)
	if err := raw.Control(func(fd uintptr) {
		cred, err := syscall.GetsockoptUcred(int(fd), syscall.SOL_SOCKET, syscall.SO_PEERCRED)
		if err != nil {
			credErr = err
			return
		}
		uid = cred.Uid
	}); err != nil || credErr != nil {
		return 0, false
	}
	return uid, true
}
