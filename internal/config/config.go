// Package config manages runtime configuration for the WeiXue Tiku server and CLI.
package config

import (
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	// DefaultHost is the loopback interface bound by default for safe local preview.
	DefaultHost = "127.0.0.1"
	// DefaultPort is the default TCP port for the HTTP server.
	DefaultPort = 8788
	// DefaultTaxonomyRelPath is the default path to the taxonomy index relative to RootDir.
	DefaultTaxonomyRelPath = "data/taxonomy.json"
	// DefaultDataRelDir is the default MCP question bank data directory relative to RootDir.
	DefaultDataRelDir = "MCP题库数据"

	defaultReadHeaderTimeout = 5 * time.Second
	defaultReadTimeout       = 15 * time.Second
	defaultWriteTimeout      = 30 * time.Second
	defaultIdleTimeout       = 60 * time.Second
	defaultShutdownTimeout   = 10 * time.Second
)

// Config holds immutable runtime settings for the application.
type Config struct {
	RootDir           string
	TaxonomyPath      string
	DataDir           string
	Host              string
	Port              int
	LogLevel          string
	LogFormat         string
	OpenBrowser       bool
	ReadHeaderTimeout time.Duration
	ReadTimeout       time.Duration
	WriteTimeout      time.Duration
	IdleTimeout       time.Duration
	ShutdownTimeout   time.Duration
}

// Default returns a Config populated with safe defaults and environment overrides.
func Default() Config {
	rootDir := detectRootDir()
	host := envString("TIKU_HOST", DefaultHost)
	port := envInt("TIKU_PORT", DefaultPort)
	logLevel := envString("TIKU_LOG_LEVEL", "info")
	logFormat := envString("TIKU_LOG_FORMAT", "text")

	return Config{
		RootDir:           rootDir,
		TaxonomyPath:      filepath.Join(rootDir, filepath.FromSlash(DefaultTaxonomyRelPath)),
		DataDir:           filepath.Join(rootDir, DefaultDataRelDir),
		Host:              host,
		Port:              port,
		LogLevel:          logLevel,
		LogFormat:         logFormat,
		OpenBrowser:       false,
		ReadHeaderTimeout: defaultReadHeaderTimeout,
		ReadTimeout:       defaultReadTimeout,
		WriteTimeout:      defaultWriteTimeout,
		IdleTimeout:       defaultIdleTimeout,
		ShutdownTimeout:   defaultShutdownTimeout,
	}
}

// WithRootDir updates RootDir and recalculates default TaxonomyPath and DataDir
// if they were not explicitly overridden.
func (c Config) WithRootDir(rootDir string) Config {
	absRoot, err := filepath.Abs(rootDir)
	if err == nil {
		rootDir = absRoot
	}
	c.RootDir = rootDir
	c.TaxonomyPath = filepath.Join(rootDir, filepath.FromSlash(DefaultTaxonomyRelPath))
	c.DataDir = filepath.Join(rootDir, DefaultDataRelDir)
	return c
}

// Addr returns the host:port address suitable for net.Listen.
func (c Config) Addr() string {
	return net.JoinHostPort(c.Host, strconv.Itoa(c.Port))
}

// Validate checks that required directories, files, and network settings are valid.
func (c Config) Validate() error {
	if strings.TrimSpace(c.RootDir) == "" {
		return errors.New("root directory must not be empty")
	}
	if c.Port < 0 || c.Port > 65535 {
		return fmt.Errorf("invalid port %d: must be in range 0..65535", c.Port)
	}
	if strings.TrimSpace(c.Host) == "" {
		return errors.New("host must not be empty")
	}

	info, err := os.Stat(c.TaxonomyPath)
	if err != nil {
		return fmt.Errorf("taxonomy file %q: %w", c.TaxonomyPath, err)
	}
	if info.IsDir() {
		return fmt.Errorf("taxonomy path %q is a directory, expected file", c.TaxonomyPath)
	}

	dataInfo, err := os.Stat(c.DataDir)
	if err != nil {
		return fmt.Errorf("data directory %q: %w", c.DataDir, err)
	}
	if !dataInfo.IsDir() {
		return fmt.Errorf("data path %q is not a directory", c.DataDir)
	}
	return nil
}

// detectRootDir locates the project root containing data/taxonomy.json by checking
// TIKU_ROOT, the current working directory, and the executable's directory.
func detectRootDir() string {
	if envRoot := strings.TrimSpace(os.Getenv("TIKU_ROOT")); envRoot != "" {
		if abs, err := filepath.Abs(envRoot); err == nil {
			return abs
		}
		return envRoot
	}

	candidates := make([]string, 0, 4)
	if cwd, err := os.Getwd(); err == nil {
		candidates = append(candidates, cwd)
	}
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		candidates = append(candidates, exeDir, filepath.Dir(exeDir))
	}

	for _, dir := range candidates {
		taxFile := filepath.Join(dir, filepath.FromSlash(DefaultTaxonomyRelPath))
		if st, err := os.Stat(taxFile); err == nil && !st.IsDir() {
			return dir
		}
	}

	if len(candidates) > 0 {
		return candidates[0]
	}
	return "."
}

func envString(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return fallback
	}
	return n
}
