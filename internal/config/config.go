package config

import (
	"encoding/json"
	"errors"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

func bytesTrimBOM(b []byte) []byte {
	if len(b) >= 3 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF {
		return b[3:]
	}
	return b
}

type Config struct {
	ListenHost string `json:"listen_host"`
	// ListenIPv6 is opt-in. IPv6 listeners are disabled by default because the
	// S3 port has no fnOS login check and a public IPv6 address would expose it
	// directly to the internet when the router firewall does not block it.
	ListenIPv6     bool   `json:"listen_ipv6"`
	Port           int    `json:"port"`
	SocketPath     string `json:"socket_path"`
	SocketGroup    string `json:"socket_group"`
	GatewayPrefix  string `json:"gateway_prefix"`
	DataDir        string `json:"data_dir"`
	Region         string `json:"region"`
	PublicEndpoint string `json:"public_endpoint"`
	LogLevel       string `json:"log_level"`
	MaxUploadSize  int64  `json:"max_upload_size"`
	DevMode        bool   `json:"dev_mode"`
}

func Default() Config {
	return Config{
		ListenHost:    "0.0.0.0",
		ListenIPv6:    false,
		Port:          9100,
		SocketGroup:   "www-data",
		GatewayPrefix: "/app/fnos-oss",
		DataDir:       "./data",
		Region:        "us-east-1",
		LogLevel:      "info",
	}
}

// ListenNetwork returns the Go network for the S3 listener. When IPv6 is off
// we must use tcp4: Go otherwise expands the wildcard host 0.0.0.0 into a
// dual-stack :: socket, which would make the port reachable over IPv6 even
// though the configuration claims only IPv4.
func (c Config) ListenNetwork() string {
	if c.ListenIPv6 {
		return "tcp"
	}
	return "tcp4"
}

// ListenAddr returns the host:port for the S3 listener after applying the
// IPv6 policy. With IPv6 off, IPv6 literals are ignored instead of opening an
// IPv6 socket; with IPv6 on, a wildcard IPv4 host is widened so both address
// families share the port.
func (c Config) ListenAddr() string {
	host := strings.TrimSpace(c.ListenHost)
	host = strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
	if c.ListenIPv6 {
		if host == "" || host == "0.0.0.0" || host == "::" {
			host = ""
		}
		return net.JoinHostPort(host, strconv.Itoa(c.Port))
	}
	if host == "" || host == "::" {
		host = "0.0.0.0"
	}
	if ip := net.ParseIP(host); ip != nil && ip.To4() == nil {
		host = "0.0.0.0"
	}
	return net.JoinHostPort(host, strconv.Itoa(c.Port))
}

func Load(path string) (Config, error) {
	cfg := Default()
	if path != "" {
		raw, err := os.ReadFile(path)
		if err != nil {
			if !errors.Is(err, fs.ErrNotExist) {
				return cfg, err
			}
		} else if err := json.Unmarshal(bytesTrimBOM(raw), &cfg); err != nil {
			return cfg, err
		}
	}
	applyEnv(&cfg)
	if cfg.DataDir == "" {
		cfg.DataDir = "./data"
	}
	if cfg.Port <= 0 || cfg.Port > 65535 {
		cfg.Port = 9100
	}
	cfg.GatewayPrefix = "/" + strings.Trim(cfg.GatewayPrefix, "/")
	return cfg, nil
}

func applyEnv(cfg *Config) {
	if v := os.Getenv("OSS_PORT"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			cfg.Port = n
		}
	}
	if v := os.Getenv("OSS_SOCKET"); v != "" {
		cfg.SocketPath = v
	}
	if v := os.Getenv("OSS_SOCKET_GROUP"); v != "" {
		cfg.SocketGroup = v
	}
	if v := os.Getenv("OSS_DATA_DIR"); v != "" {
		cfg.DataDir = v
	}
	if v := os.Getenv("OSS_GATEWAY_PREFIX"); v != "" {
		cfg.GatewayPrefix = v
	}
	if v := os.Getenv("OSS_REGION"); v != "" {
		cfg.Region = v
	}
	if v := os.Getenv("OSS_LOG_LEVEL"); v != "" {
		cfg.LogLevel = v
	}
	if v := strings.ToLower(strings.TrimSpace(os.Getenv("OSS_LISTEN_IPV6"))); v != "" {
		switch v {
		case "1", "true", "yes", "on":
			cfg.ListenIPv6 = true
		case "0", "false", "no", "off":
			cfg.ListenIPv6 = false
		}
	}
	if v := os.Getenv("OSS_DEV"); v == "1" || strings.EqualFold(v, "true") {
		cfg.DevMode = true
	}
}

// ConfigPath returns the config file location used by the fnOS package scripts.
func ConfigPath() string {
	if v := os.Getenv("TRIM_PKGETC"); v != "" {
		return filepath.Join(v, "oss.json")
	}
	return "oss.json"
}
