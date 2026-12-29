package main

import (
	"bytes"
	"crypto/tls"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"fnososs/internal/fnos"
	"fnososs/internal/store"
)

const defaultProxyPort = 9443

// proxyEvent reports one lifecycle change to the admin console. Access logs
// are intentionally not reported here; users only need startup, certificate
// and failure information on the proxy page.
func proxyEvent(onEvent func(level, message, detail string), level, message, detail string) {
	if onEvent != nil {
		onEvent(level, message, detail)
	}
}

// certReloader keeps the HTTPS certificate in sync with fnOS 证书管理. ACME
// renewals rewrite network_cert_all.conf and create a new timestamp directory,
// so a certificate loaded once at startup would go stale after a few months.
type certReloader struct {
	store   *fnos.Store
	domain  string
	logger  *slog.Logger
	onEvent func(level, message, detail string)

	mu      sync.RWMutex
	cert    *tls.Certificate
	lastErr string
	stop    chan struct{}
	once    sync.Once
}

func newCertReloader(store *fnos.Store, domain string, logger *slog.Logger, onEvent func(level, message, detail string)) (*certReloader, error) {
	r := &certReloader{
		store:   store,
		domain:  strings.TrimSpace(domain),
		logger:  logger,
		onEvent: onEvent,
		stop:    make(chan struct{}),
	}
	if err := r.reload(true); err != nil {
		return nil, err
	}
	go r.watch()
	return r, nil
}

func (r *certReloader) reload(initial bool) error {
	cert, err := r.store.Certificate(r.domain)
	if err != nil {
		return err
	}
	r.mu.Lock()
	changed := !sameCertificate(r.cert, &cert)
	r.cert = &cert
	r.lastErr = ""
	r.mu.Unlock()
	if initial {
		proxyEvent(r.onEvent, "ok", "证书已加载", "域名 "+r.domain)
	} else if changed {
		proxyEvent(r.onEvent, "ok", "证书已热重载", "检测到新证书，域名 "+r.domain)
	}
	return nil
}

func (r *certReloader) watch() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.stop:
			return
		case <-ticker.C:
			cert, err := r.store.Certificate(r.domain)
			if err != nil {
				r.logger.Warn("reload builtin proxy certificate failed", "domain", r.domain, "error", err)
				r.mu.Lock()
				// Do not add one event every 30 seconds for the same problem.
				shouldReport := err.Error() != r.lastErr
				r.lastErr = err.Error()
				r.mu.Unlock()
				if shouldReport {
					proxyEvent(r.onEvent, "warn", "证书重载失败，继续使用旧证书", err.Error())
				}
				continue
			}
			r.mu.Lock()
			changed := !sameCertificate(r.cert, &cert)
			r.cert = &cert
			r.lastErr = ""
			r.mu.Unlock()
			if changed {
				proxyEvent(r.onEvent, "ok", "证书已热重载", "检测到新证书，域名 "+r.domain)
			}
		}
	}
}

func sameCertificate(a, b *tls.Certificate) bool {
	if a == nil || b == nil {
		return a == b
	}
	if len(a.Certificate) != len(b.Certificate) {
		return false
	}
	for i := range a.Certificate {
		if !bytes.Equal(a.Certificate[i], b.Certificate[i]) {
			return false
		}
	}
	return true
}

func (r *certReloader) GetCertificate(*tls.ClientHelloInfo) (*tls.Certificate, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.cert == nil {
		return nil, fmt.Errorf("内置反向代理证书尚未加载")
	}
	return r.cert, nil
}

func (r *certReloader) Close() {
	r.once.Do(func() { close(r.stop) })
}

// newBuiltinProxy builds the optional HTTPS entry point described by the admin
// settings. It serves the S3 handler directly, so there is no extra HTTP hop;
// the wrapper only normalises forwarding headers for link generation and adds
// X-Debug-Host so users can verify which Host the server actually received.
func newBuiltinProxy(settings store.Settings, certs *fnos.Store, next http.Handler, logger *slog.Logger, onEvent func(level, message, detail string), listenIPv6 bool) (*http.Server, net.Listener, error) {
	port := settings.ProxyPort
	if port == 0 {
		port = defaultProxyPort
	}
	domain := strings.TrimSpace(settings.ProxyCertDomain)
	if domain == "" {
		return nil, nil, fmt.Errorf("请选择要使用的飞牛证书")
	}

	reloader, err := newCertReloader(certs, domain, logger, onEvent)
	if err != nil {
		return nil, nil, fmt.Errorf("加载飞牛证书失败：%w", err)
	}

	// Follow the same IPv6 policy as the S3 listener. Binding with tcp on a
	// wildcard address opens both IPv4 and IPv6, so IPv4-only must explicitly
	// use tcp4 and the IPv4 wildcard.
	addr := fmt.Sprintf(":%d", port)
	network := "tcp4"
	if listenIPv6 {
		network = "tcp"
	} else {
		addr = fmt.Sprintf("0.0.0.0:%d", port)
	}
	ln, err := net.Listen(network, addr)
	if err != nil {
		reloader.Close()
		return nil, nil, fmt.Errorf("listen %s (%s): %w", addr, network, err)
	}
	tlsLn := tls.NewListener(ln, &tls.Config{
		MinVersion:     tls.VersionTLS12,
		GetCertificate: reloader.GetCertificate,
	})

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// This listener terminates TLS itself, so downstream code must see the
		// real scheme when it builds CompleteMultipartUpload locations.
		r.Header.Set("X-Forwarded-Proto", "https")
		// Deliberately overwrite whatever the client sent: this header is for
		// checking Host propagation behind a proxy, not for trusting input.
		w.Header().Set("X-Debug-Host", r.Host)
		next.ServeHTTP(w, r)
	})

	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 30 * time.Second,
		IdleTimeout:       120 * time.Second,
		TLSConfig:         &tls.Config{MinVersion: tls.VersionTLS12},
	}
	srv.RegisterOnShutdown(reloader.Close)
	logger.Debug("builtin reverse proxy prepared", "addr", addr, "domain", domain)
	return srv, tlsLn, nil
}
